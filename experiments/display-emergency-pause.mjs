import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [socket, image] = process.argv.slice(2);
const root = await mkdtemp(join(tmpdir(), 'al-display-pause-'));
process.env.AGENTLANE_STATE_DIR = root;
const { VirtualDisplay } = await import('../src/virtual-display.js');
const { attentionControl } = await import('../src/attention-control.js');
const { openEngine } = await import('../src/isolated-shell.js');
const engine = await openEngine(socket, image);
const findings = {};

function pauseCycle() {
  assert.equal(attentionControl('pause'), true);
  assert.equal(attentionControl('resume'), false);
}

async function during(create, operation, boundary) {
  const reached = Promise.withResolvers();
  const release = Promise.withResolvers();
  const intercept = async (result) => {
    reached.resolve();
    await release.promise;
    return result;
  };
  const display = create({
    control: async (args) => {
      const result = await engine.control(args);
      return args[0] === boundary ? intercept(result) : result;
    },
    capture: async (args) => {
      const result = await engine.capture(args);
      return boundary === 'capture' ? intercept(result) : result;
    },
  });
  try {
    if (boundary !== 'run') await display.open();
    if (boundary === 'unpause') await display.pause();
    const result = operation(display).catch((error) => error);
    await Promise.race([
      reached.promise,
      result.then((early) => {
        throw Error('Operation ended before the fixture boundary: ' + early);
      }),
    ]);
    pauseCycle();
    const began = performance.now();
    release.resolve();
    const finished = await result;
    return {
      accepted: !(finished instanceof Error),
      code: finished.details?.code,
      mayHaveExecuted: finished.details?.mayHaveExecuted,
      responseMs: performance.now() - began,
      containerOpen: Boolean(display.name),
      paused: Boolean(display.paused),
    };
  } finally {
    release.resolve();
    await display.close();
  }
}

const create = (fixture) => new VirtualDisplay(fixture, image);
let live;
try {
  findings.startup = await during(create, (display) => display.open(), 'run');
  findings.resume = await during(create, (display) => display.resume(), 'unpause');
  findings.observe = await during(create, (display) => display.observe(), 'capture');
  live = create(engine);
  await live.open();
  const { frame } = await live.observe();
  pauseCycle();
  const stale = await live
    .input({ frame, action: 'type', text: 'printf old > /tmp/attention-proof' })
    .catch((error) => error);
  const submit = async () =>
    live.input({ frame: (await live.observe()).frame, action: 'key', key: 'Return' });
  if (!(stale instanceof Error)) await submit();
  const evidence = () => engine.control(['exec', live.name, 'cat', '/tmp/attention-proof']);
  const old = await evidence().then(
    ({ stdout }) => stdout.trim(),
    () => null,
  );
  await live.input({
    frame: (await live.observe()).frame,
    action: 'type',
    text: 'printf fresh > /tmp/attention-proof',
  });
  await submit();
  findings.input = {
    accepted: !(stale instanceof Error),
    code: stale.details?.code,
    old,
    fresh: (await evidence()).stdout.trim(),
  };
  console.log(JSON.stringify(findings));
  for (const phase of ['startup', 'resume', 'observe']) {
    assert.equal(findings[phase].accepted, false, phase);
    assert.equal(findings[phase].code, 'OPERATION_CANCELLED');
  }
  assert.equal(findings.startup.containerOpen, false);
  assert.equal(findings.startup.mayHaveExecuted, true);
  assert.equal(findings.resume.mayHaveExecuted, true);
  assert.equal(findings.resume.paused, false);
  assert.equal(findings.input.code, 'OBSERVATION_REQUIRED');
  assert.equal(findings.input.old, null);
  assert.equal(findings.input.fresh, 'fresh');
} finally {
  await live?.close();
  await rm(root, { recursive: true, force: true });
}
