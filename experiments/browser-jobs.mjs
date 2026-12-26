import { workerProgram } from './worker-program.mjs';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID, createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';
import { ExecutionQueue } from '../src/execution-queue.js';
import { attentionControl } from '../src/attention-control.js';
const root = await mkdtemp(join(tmpdir(), 'al-flow-')),
  dir = join(root, 'queue'),
  cfg = join(root, 'cfg.json');
const commits = [];
let heldResponse;
const navigationStarted = Promise.withResolvers();
const fixture = createServer((req, res) => {
  if (req.url === '/held-navigation') {
    heldResponse = res;
    navigationStarted.resolve();
    return;
  }
  if (req.url === '/commit') {
    const body = [];
    req.on('data', (b) => body.push(b));
    req.on('end', () => {
      commits.push(Buffer.concat(body).toString());
      res.end('ok');
    });
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(
    "<style>body{margin:0}input,button{position:absolute;left:20px;width:200px;height:40px}input{top:20px}button{top:100px}</style><input><button onclick=\"fetch('/commit',{method:'POST',keepalive:true,body:document.querySelector('input').value})\">Submit</button>",
  );
});
await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + fixture.address().port,
  url = origin + '/agent';
let worker, client, rig, queue, launchService;
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 30000 });
  await rig.worker.evaluate(() => {
    globalThis.benchLane.documentConsent = true;
  });
  const digest = async () =>
    createHash('sha256')
      .update(Buffer.from((await rig.call('screenshot')).data, 'base64'))
      .digest('hex');
  const before = await digest();
  await (await rig.ready()).locator('input').evaluate((el) => {
    el.value = 'approved fixture';
  });
  const after = await digest();
  const env = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    AGENTLANE_STATE_DIR: rig.bridgeState,
  };
  const args = (mode) => ['scripts/browser-worker.mjs', mode, dir];
  await promisify(execFile)(process.execPath, args('init'), { env });
  queue = ExecutionQueue.openForOperator(dir);
  await writeFile(cfg, JSON.stringify({ browser: { queue: dir } }));
  async function connect() {
    client = new Client({ name: 'browser-job-fixture', version: '1' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['src/runtime-mcp.js', cfg],
        env,
      }),
    );
  }
  async function submit(id, steps, options = {}) {
    const r = await client.callTool({
      name: 'runtime_browser_submit',
      arguments: { id, workflow: { url, steps, ...options } },
    });
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  const steps = [
    { action: 'fill', sha256: before, x: 100, y: 38, origin, text: 'approved fixture' },
    { action: 'click', sha256: after, x: 90, y: 113, origin },
    { action: 'verify', sha256: after },
  ];
  await connect();
  const id = randomUUID();
  await submit(id, steps);
  await client.close();
  const service = await workerProgram(root, dir, env, args('run'));
  const [executable, ...parameters] = service.ProgramArguments;
  if (process.env.AGENTLANE_TEST_LAUNCHD === '1' && process.platform === 'darwin') {
    const domain = 'gui/' + process.getuid();
    await promisify(execFile)('/bin/launchctl', ['bootstrap', domain, join(root, 'worker.plist')]);
    launchService = domain + '/' + service.Label;
  } else {
    worker = spawn(executable, parameters, {
      env: { ...env, ...service.EnvironmentVariables },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }
  async function terminal(id) {
    const end = performance.now() + 35000;
    while (performance.now() < end) {
      const s = queue.status(id);
      if (!['queued', 'running', 'cancelling'].includes(s.state)) return s;
      await delay(50);
    }
    throw Error('Worker timed out: ' + queue.status(id).state);
  }
  const done = await terminal(id);
  assert.equal(done.state, 'completed', JSON.stringify(done));
  assert.equal(done.progress, 3);
  assert.equal(done.result.verification.verified, true);
  assert.deepEqual(commits, ['approved fixture']);
  await connect();
  assert.equal((await submit(id, steps)).state, 'completed');
  const finalCheck = randomUUID();
  await submit(finalCheck, [{ action: 'observe' }], { finalSha256: before });
  assert.equal((await terminal(finalCheck)).result.verification.verified, true);
  const finalMismatch = randomUUID();
  await submit(finalMismatch, [{ action: 'observe' }], { finalSha256: '0'.repeat(64) });
  const finalMismatchStatus = await terminal(finalMismatch);
  assert.equal(
    finalMismatchStatus.result.reason,
    'POSTCONDITION_FAILED',
    JSON.stringify(finalMismatchStatus),
  );
  const rejected = randomUUID();
  await submit(rejected, [{ ...steps[1], sha256: '0'.repeat(64) }]);
  const mismatch = await terminal(rejected);
  assert.equal(mismatch.state, 'needs_review');
  assert.deepEqual(commits, ['approved fixture']);
  const interrupted = randomUUID();
  const interruptedSteps = [
    ...steps.slice(0, 2),
    { action: 'navigate', url: origin + '/held-navigation' },
  ];
  await submit(interrupted, interruptedSteps);
  const watchdog = setTimeout(
    () => navigationStarted.reject(Error('Navigation did not start')),
    30000,
  );
  try {
    await navigationStarted.promise;
  } finally {
    clearTimeout(watchdog);
  }
  attentionControl('pause', rig.bridgeState);
  const cancel = await client.callTool({
    name: 'runtime_browser_control',
    arguments: { id: interrupted, action: 'cancel' },
  });
  assert.ok(!cancel.isError, cancel.content[0].text);
  assert.equal(JSON.parse(cancel.content[0].text).state, 'cancelling');
  const uncertain = await terminal(interrupted);
  attentionControl('resume', rig.bridgeState);
  assert.equal(uncertain.state, 'outcome_unknown');
  assert.equal(uncertain.progress, 2);
  assert.equal(uncertain.result.verification.verified, false);
  assert.equal((await submit(interrupted, interruptedSteps)).state, 'outcome_unknown');
  assert.deepEqual(commits, ['approved fixture', 'approved fixture']);
  queue.reconcileBrowser(interrupted, uncertain.run, '0'.repeat(64), 'completed');
  assert.equal(queue.status(interrupted).reconciliation.resolution, 'completed');
  assert.deepEqual(commits, ['approved fixture', 'approved fixture']);
  console.log(
    JSON.stringify({
      disconnectedWorkflow: done.state,
      steps: done.progress,
      mismatch: mismatch.state,
      interruptedWorkflow: uncertain.state,
      interruptedProgress: uncertain.progress,
      submissions: commits.length,
      finalAssertion: queue.status(finalCheck).result.verification.verified,
      finalMismatch: queue.status(finalMismatch).result.reason,
      reconciliation: queue.status(interrupted).reconciliation.resolution,
    }),
  );
} finally {
  heldResponse?.destroy();
  if (launchService) await promisify(execFile)('/bin/launchctl', ['bootout', launchService]);
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    const end = once(worker, 'exit');
    worker.kill('SIGTERM');
    await end;
  }
  await client?.close();
  queue?.close();
  await rig?.close();
  fixture.close();
  await rm(root, { recursive: true, force: true });
}
