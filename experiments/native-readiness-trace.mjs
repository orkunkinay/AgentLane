// Opt-in synthetic-fixture diagnostics. Never retain message arguments or page data.
import { writeFile, readFile, lstat } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
export async function prepareReadinessTrace(profile) {
  const path = join(profile, 'native-readiness.jsonl'),
    preload = join(profile, 'native-readiness-preload.mjs');
  await writeFile(path, '', { mode: 0o600 });
  await writeFile(
    preload,
    `
import { appendFileSync } from 'node:fs';
const path=${JSON.stringify(path)};
const known=new Set(['ready','disclosure','disclosureAccepted','startupFailed']);
let recordCount=0;
const record=(stage,event)=>recordCount++<100&&appendFileSync(path,JSON.stringify({at:Date.now(),stage,...(known.has(event)?{event}:{})})+'\\n');
record('native-preload');
const write=process.stdout.write;
process.stdout.write=function(chunk,...args){
 try{if(Buffer.isBuffer(chunk)&&chunk.length>=4&&chunk.readUInt32LE(0)===chunk.length-4){const message=JSON.parse(chunk.subarray(4));record('native-output',message.event);}}catch{}
 return write.call(this,chunk,...args);
};
const emit=process.stdin.emit;
process.stdin.emit=function(type,...args){
 if(type==='data'){record('native-input-bytes');try{const chunk=args[0];if(Buffer.isBuffer(chunk)&&chunk.length>=4&&chunk.readUInt32LE(0)===chunk.length-4)record('native-input',JSON.parse(chunk.subarray(4)).event);}catch{}}
 return emit.call(this,type,...args);
};
`,
    { mode: 0o600 },
  );
  const workerSource = `
globalThis.benchReadinessTrace=[];
const traceReadiness=(stage,event)=>{if(globalThis.benchReadinessTrace.length<100)globalThis.benchReadinessTrace.push({at:Date.now(),stage,...(['ready','disclosure','disclosureAccepted','startupFailed'].includes(event)?{event}:{})});};
runtimeReady.then(()=>traceReadiness('runtime-ready'),()=>traceReadiness('runtime-rejected'));
const realConnectNative=chrome.runtime.connectNative.bind(chrome.runtime);
chrome.runtime.connectNative=(name)=>{
 traceReadiness('connect-native');const port=realConnectNative(name);
 const post=port.postMessage.bind(port);port.postMessage=(message)=>{traceReadiness('extension-output',message.event);return post(message);};
 const add=port.onMessage.addListener.bind(port.onMessage);
 port.onMessage.addListener=(listener)=>add((message)=>{
  traceReadiness('extension-input',message.event);const result=listener(message);
  Promise.resolve(result).then(()=>traceReadiness('extension-handler-settled',message.event),()=>traceReadiness('extension-handler-rejected',message.event));return result;
 });
 port.onDisconnect.addListener(()=>traceReadiness('native-disconnected'));
 return port;
};
`;
  const samples = [];
  let timer;
  let sampling;
  const sample = async (pidFile) => {
    try {
      const pid = (await readFile(pidFile, 'utf8')).trim();
      if (!/^\d+$/.test(pid)) return;
      const { stdout } = await promisify(execFile)(
        '/bin/ps',
        ['-p', pid, '-o', 'stat=,pcpu=,rss=,comm='],
        { encoding: 'utf8', timeout: 500, maxBuffer: 2048 },
      );
      const match = /^\s*(\S+)\s+([.\d]+)\s+(\d+)\s+(.+)$/.exec(stdout.trim());
      if (match && samples.length < 20)
        samples.push({
          at: Date.now(),
          state: match[1],
          cpu: Number(match[2]),
          rssKiB: Number(match[3]),
          commandClass: ['node', 'sh', 'bash'].includes(basename(match[4]))
            ? basename(match[4])
            : 'other',
        });
    } catch {}
  };
  return {
    startSampling(pidFile) {
      timer = setInterval(() => {
        if (!sampling) sampling = sample(pidFile).finally(() => (sampling = undefined));
      }, 400);
    },
    preload,
    workerSource,
    async collect(worker, pidFile, stateDir, nativeLog) {
      clearInterval(timer);
      await sampling;
      const native = (await readFile(path, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .slice(0, 100)
        .map((line) => JSON.parse(line));
      const extension = await worker.evaluate(() => globalThis.benchReadinessTrace).catch(() => []);
      const pid = await lstat(pidFile).catch(() => null);
      const stderr = await readFile(nativeLog, 'utf8').catch(() => '');
      return {
        native,
        extension,
        samples,
        launcherInvoked: !!pid,
        launcherAt: pid?.mtimeMs,
        socketPathBytes: Buffer.byteLength(join(stateDir, 'browser.sock')),
        nativeStderrBytes: Buffer.byteLength(stderr),
        nativeErrorCodes: [
          ...new Set(
            stderr.match(
              /\b(?:EACCES|EPERM|ENOENT|EADDRINUSE|ENAMETOOLONG|EAGAIN|ENOSPC|ERR_[A-Z_]+)\b/g,
            ) || [],
          ),
        ],
      };
    },
  };
}
