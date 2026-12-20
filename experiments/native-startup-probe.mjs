// Fixed-message native-host probe. It grants no browser or account authority.
import { chromium } from 'playwright';
import { mkdtemp, mkdir, writeFile, readFile, rm, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixtureBrowserEnvironment } from './native-host-fixture.mjs';
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const frame = Buffer.from(JSON.stringify({ event: 'probeReady' }));
const header = Buffer.alloc(4);
header.writeUInt32LE(frame.length);
const bytes = Buffer.concat([header, frame]);
const choices = [
  ['shell', null, null],
  ['current-node', process.execPath, null],
  ...(process.env.AGENTLANE_PROBE_OTHER_NODE
    ? [['other-node', process.env.AGENTLANE_PROBE_OTHER_NODE, null]]
    : []),
  ...(process.env.AGENTLANE_PROBE_PRELOAD
    ? [['preloaded-node', process.execPath, process.env.AGENTLANE_PROBE_PRELOAD]]
    : []),
].filter(
  ([name]) => !process.env.AGENTLANE_PROBE_CASE || name === process.env.AGENTLANE_PROBE_CASE,
);
const trials = [];
for (const [name, node, preload] of choices) {
  const profile = await mkdtemp(join(tmpdir(), 'al-probe-'));
  let context;
  let stage = 'profile';
  try {
    const extension = join(profile, 'extension');
    await mkdir(extension);
    await writeFile(
      join(extension, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'Disposable fixed native startup probe',
        version: '1.0.0',
        permissions: ['nativeMessaging'],
        background: { service_worker: 'worker.js', type: 'module' },
      }),
    );
    await writeFile(
      join(extension, 'worker.js'),
      `globalThis.probe=()=>new Promise(resolve=>{const start=performance.now();const port=chrome.runtime.connectNative('org.agentlane.fixture');let settled=false;const finish=result=>{if(settled)return;settled=true;clearTimeout(timer);try{port.disconnect()}catch{}resolve({...result,elapsedMs:performance.now()-start});};const timer=setTimeout(()=>finish({status:'deadline'}),30000);port.onMessage.addListener(message=>{if(message&&message.event==='probeReady'&&Object.keys(message).length===1)finish({status:'ready'});else finish({status:'unexpected-frame'});});port.onDisconnect.addListener(()=>{const message=chrome.runtime.lastError?.message||'';finish({status:'disconnected',reason:/not found/i.test(message)?'not-found':/failed to start/i.test(message)?'start-failed':/exited/i.test(message)?'host-exited':'other'});});});`,
    );
    stage = 'browser-launch';
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      chromiumSandbox: true,
      headless: true,
      env: await fixtureBrowserEnvironment(profile),
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
    const hosts = join(profile, 'NativeMessagingHosts');
    stage = 'host-registration';
    await mkdir(hosts, { recursive: true });
    const launcher = join(profile, 'probe-host'),
      pidFile = join(profile, 'native.pid'),
      stderr = join(profile, 'native.stderr');
    const command = node
      ? `exec ${quote(node)} ${preload ? '--import ' + quote(preload) : ''} --eval ${quote('process.stderr.write("probe-js-start\\n");process.stdout.write(Buffer.from(' + JSON.stringify(bytes.toString('base64')) + ',"base64"));setTimeout(()=>{},1000);')} -- "$@"`
      : `printf ${quote([...bytes].map((byte) => '\\' + byte.toString(8).padStart(3, '0')).join(''))}; /bin/sleep 1`;
    await writeFile(
      launcher,
      `#!/bin/sh\necho $$ > ${quote(pidFile)}\ncd ${quote(profile)}\n${command} 2>${quote(stderr)}\n`,
      { mode: 0o700 },
    );
    await writeFile(
      join(hosts, 'org.agentlane.fixture.json'),
      JSON.stringify({
        name: 'org.agentlane.fixture',
        description: 'Fixed message only',
        path: launcher,
        type: 'stdio',
        allowed_origins: [`chrome-extension://${new URL(worker.url()).host}/`],
      }),
    );
    stage = 'probe-connection';
    const start = Date.now();
    const result = await worker.evaluate(() => globalThis.probe());
    const launch = await lstat(pidFile).catch(() => null);
    const log = await readFile(stderr, 'utf8').catch(() => '');
    stage = 'record-result';
    trials.push({
      name,
      nodePathBytes: node?.length,
      preloadPathBytes: preload?.length,
      preloadOnDesktop: !!preload?.includes('/Desktop/'),
      nodeOnDesktop: !!node?.includes('/Desktop/'),
      browser: context.browser().version(),
      ...result,
      productFiveSecondWouldExpire: result.status !== 'ready' || result.elapsedMs > 5000,
      launcherInvoked: !!launch,
      launcherDelayMs: launch ? launch.mtimeMs - start : null,
      nodeJsEntered: log.includes('probe-js-start'),
      preloadEntered: log.includes('probe-preload-entered'),
    });
  } catch (error) {
    trials.push({
      name,
      status: 'fixture-failed',
      stage,
      errorType: error.name,
      errorCode: error.code,
      line: /native-startup-probe.mjs:(\d+)/.exec(error.stack)?.[1],
      errorClass: /browser has been closed|Target page|context.*closed/i.test(error.message)
        ? 'browser-closed'
        : /Timeout/i.test(error.message)
          ? 'timeout'
          : /SyntaxError|Unexpected token/i.test(error.message)
            ? 'syntax'
            : 'other',
    });
    process.exitCode = 1;
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
  console.log(JSON.stringify(trials.at(-1)));
  if (process.env.AGENTLANE_PROBE_REPORT)
    await writeFile(
      process.env.AGENTLANE_PROBE_REPORT,
      JSON.stringify(
        { synthetic: true, fixedMessageOnly: true, maxWaitMs: 30000, trials },
        null,
        2,
      ),
    );
}
