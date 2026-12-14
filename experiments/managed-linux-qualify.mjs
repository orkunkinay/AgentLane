import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { cgroupPath, executeControl } from '../src/managed-resources.js';
import { ExecutionQueue } from '../src/execution-queue.js';

assert.equal(process.platform, 'linux');
const [file, out] = process.argv.slice(2);
if (!file || !out) throw Error('Supply a disposable Linux limits JSON file and a new report path.');
const linux = JSON.parse(readFileSync(file, 'utf8'));
assert.ok(
  linux.attemptMemoryMax <= 384 * 1024 ** 2 &&
    linux.attemptTasksMax <= 48 &&
    linux.attemptCpuPercent <= 50,
  'Use the small qualification envelope.',
);
const root = mkdtempSync(join(tmpdir(), 'agentlane-linux-qualify-'));
const queuePath = join(root, 'queue');
const configuration = join(root, 'config.json');
const tasksFile = join(root, 'tasks.json');
const ledger = join(root, 'ledger');
const cli = (...args) =>
  executeControl(process.execPath, ['scripts/managed.mjs', ...args], {
    timeout: 10000,
    maxBuffer: 65536,
  });
const profile = { command: process.execPath, cwd: root };
const config = {
  profiles: { node: profile },
  admission: { max: 1, windowMs: 250, launchIntervalMs: 50, reserveBytes: 64 * 1024 ** 2 },
  linux,
};
writeFileSync(configuration, JSON.stringify(config), { mode: 0o600 });
await cli('init', queuePath, configuration);
const queue = ExecutionQueue.openForOperator(queuePath);
const start = () => {
  const child = spawn(process.execPath, ['scripts/managed.mjs', 'run', queuePath], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  return { child, exit: once(child, 'exit') };
};
const stop = async (worker, signal) => {
  if (worker?.child.exitCode === null && worker.child.signalCode === null)
    worker.child.kill(signal);
  if (worker) await worker.exit;
};
async function wait(fn) {
  for (let i = 0; i < 300; i++) {
    const value = fn();
    if (value) return value;
    await delay(50);
  }
  throw Error('Qualification fixture timed out.');
}
const digest = (s) => createHash('sha256').update(s).digest('hex');
let worker;
try {
  const dir = await executeControl('/usr/bin/systemctl', [
    '--user',
    'show',
    '-p',
    'ControlGroup',
    '--value',
    linux.slice,
  ]);
  const group = cgroupPath(dir.stdout.trim());
  const read = (name) => readFileSync(join(group, name), 'utf8').trim();
  const before = {
    memory: read('memory.events'),
    cpu: read('cpu.stat'),
    pids: read('pids.events'),
  };
  const jobs = [
    {
      source: `require('node:fs').appendFileSync(${JSON.stringify(ledger)},'once\\n');setTimeout(()=>process.stdout.write('adopted'),2400)`,
      expected: 'adopted',
    },
    { source: `let buffers=[];setInterval(()=>buffers.push(Buffer.alloc(16*1024**2,0x41)),10)` },
    {
      source: `const {spawn}=require('node:child_process');const fs=require('node:fs');const path=fs.readFileSync('/proc/self/cgroup','utf8').trim().split('::')[1];let denied=0;for(let i=0;i<60;i++){const p=spawn('/bin/sleep',['0.25'],{stdio:'ignore'});p.on('error',(e)=>{if(e.code==='EAGAIN')denied++;});}setTimeout(()=>{const stat=fs.readFileSync('/sys/fs/cgroup'+path+'/pids.events','utf8');process.stdout.write(denied&&Number(/max (\\d+)/.exec(stat)?.[1])>0?'pids':'unenforced');},400)`,
      expected: 'pids',
    },
    {
      source: `const fs=require('node:fs');const path=fs.readFileSync('/proc/self/cgroup','utf8').trim().split('::')[1];const until=performance.now()+650;while(performance.now()<until){};const stat=fs.readFileSync('/sys/fs/cgroup'+path+'/cpu.stat','utf8');process.stdout.write(Number(/nr_throttled (\\d+)/.exec(stat)?.[1])>0?'cpu':'unthrottled')`,
      expected: 'cpu',
    },
  ].map(({ source, expected }) => ({
    id: randomUUID(),
    profile: 'node',
    input: ['-e', source],
    ...(expected ? { stdoutSha256: digest(expected) } : {}),
  }));
  writeFileSync(tasksFile, JSON.stringify(jobs), { mode: 0o600 });
  await cli('submit', queuePath, tasksFile);
  worker = start();
  await wait(() => {
    try {
      return readFileSync(ledger, 'utf8').includes('once');
    } catch {
      return false;
    }
  });
  await stop(worker, 'SIGKILL');
  worker = start();
  await wait(
    () =>
      queue.counts().queued === undefined &&
      queue.counts().running === undefined &&
      queue.counts().cancelling === undefined,
  );
  await stop(worker, 'SIGTERM');
  assert.equal(readFileSync(ledger, 'utf8'), 'once\n');
  const results = jobs.map(({ id }) => queue.status(id));
  assert.deepEqual(
    results.map(({ state }) => state),
    ['completed', 'outcome_unknown', 'completed', 'completed'],
  );
  assert.ok(results.filter((r) => r.state === 'completed').every((r) => r.result.verified));
  const after = {
    memory: read('memory.events'),
    cpu: read('cpu.stat'),
    pids: read('pids.events'),
    psi: read('memory.pressure'),
  };
  const counter = (text, key) => Number(new RegExp('^' + key + ' (\\d+)$', 'm').exec(text)?.[1]);
  assert.ok(counter(after.memory, 'oom_kill') > counter(before.memory, 'oom_kill'));
  // pids.events hierarchy depends on the kernel. The child verifies its own
  // counter and observes EAGAIN before producing the digest-checked result.
  assert.ok(counter(after.cpu, 'nr_periods') > counter(before.cpu, 'nr_periods'));
  const { stdout: systemd } = await executeControl('/usr/bin/systemctl', ['--version']);
  writeFileSync(
    out,
    JSON.stringify(
      {
        systemd: systemd.split('\n')[0],
        kernel: release(),
        linux,
        before,
        after,
        recoveredExecutionCount: 1,
        results: results.map(({ state, result }) => ({
          state,
          verified: result.verified,
          reason: result.reason,
          code: result.code,
        })),
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
  console.log(
    'Linux OOM, PID limits, CPU accounting, output verification and coordinator restart passed.',
  );
} finally {
  await stop(worker, 'SIGTERM');
  queue.close();
  // Preserve receipts on timeout for inspection. Never delete live execution state.
  if (!queue.db.isOpen) {
    try {
      readFileSync(out);
      rmSync(root, { recursive: true, force: true });
    } catch {
      console.error('Disposable qualification state retained at', root);
    }
  }
}
