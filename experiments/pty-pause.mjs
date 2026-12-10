import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [socket, image] = process.argv.slice(2);
const root = await mkdtemp(join(tmpdir(), 'agentlane-pty-pause-'));
process.env.AGENTLANE_STATE_DIR = root;
const { attentionControl } = await import('../src/attention-control.js');
const { ContainerPty } = await import('../src/container-pty.js');
const { openEngine } = await import('../src/isolated-shell.js');
const { createPtyLease, destroyPtyLease, recoverPtyLease } = await import('../src/pty-lease.js');
const engine = await openEngine(socket, image);
const counts = { start: 0, supply: 0, remove: 0 };
function hold() {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  return {
    entered: entered.promise,
    release: release.resolve,
    stop: async () => {
      entered.resolve();
      await release.promise;
    },
  };
}
function pause() {
  assert.equal(attentionControl('pause'), true);
  assert.equal(attentionControl('resume'), false);
}
function instrument(after) {
  const gated = {
    control: async (args) => {
      if (args[0] === 'start') counts.start++;
      const result = await engine.control(args);
      if (args[0] === 'rm') counts.remove++;
      await after(args[0]);
      return result;
    },
    supply: async (...args) => {
      counts.supply++;
      await engine.supply(...args);
      await after('supply');
    },
  };
  return new ContainerPty(gated, socket, image);
}
async function observe(pty, pattern) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const shot = pty.read();
    if (pattern.test(shot.text)) return shot;
    await delay(25);
  }
  throw Error('Expected output from the disposable PTY.');
}

const failures = [];
try {
  for (const boundary of ['create', 'attach', 'start', 'supply']) {
    const before = { ...counts };
    const gate = hold();
    const pty = instrument((operation) => operation === boundary && gate.stop());
    if (boundary === 'attach') {
      const connect = pty.connect.bind(pty);
      pty.connect = async (session) => {
        await connect(session);
        await gate.stop();
      };
    }
    try {
      const staged = boundary === 'start' || boundary === 'supply';
      const bundle = staged
        ? { files: [{ name: 'entry.js', body: '1;' }], entry: 'entry.js' }
        : null;
      const opening = pty.open({}, undefined, bundle).catch((error) => error);
      await Promise.race([
        gate.entered,
        opening.then((early) => {
          throw Error('PTY ended before boundary: ' + early);
        }),
      ]);
      const startedAt = performance.now();
      pause();
      gate.release();
      const result = await opening;
      const observed = {
        boundary,
        refused: result instanceof Error,
        mayHaveExecuted: result.details?.mayHaveExecuted ?? null,
        started: counts.start - before.start,
        debugPayloads: counts.supply - before.supply,
        removed: counts.remove - before.remove,
        responseMs: performance.now() - startedAt,
      };
      console.log(JSON.stringify(observed));
      if (
        !observed.refused ||
        observed.removed !== 1 ||
        observed.debugPayloads !== Number(boundary === 'supply') ||
        observed.started !== Number(staged) ||
        observed.mayHaveExecuted !== (boundary === 'supply')
      )
        failures.push(boundary);
    } finally {
      gate.release();
      await pty.close();
    }
  }
  const live = instrument(() => {});
  try {
    await live.open();
    const frame = await observe(live, /[$#] /);
    pause();
    const result = await live
      .input(frame.frame, frame.revision, "printf 'STALE%s\\n' 'EFFECT'\n")
      .catch((error) => error);
    if (!(result instanceof Error)) await observe(live, /STALEEFFECT/);
    const fresh = live.read();
    await live.input(fresh.frame, fresh.revision, "printf 'FRESH%s\\n' 'EFFECT'\n");
    const output = await observe(live, /FRESHEFFECT/);
    const oldInputRan = /STALEEFFECT/.test(output.text);
    console.log(JSON.stringify({ oldInputRan, freshInputRan: true }));
    if (oldInputRan || result.details?.code !== 'OBSERVATION_REQUIRED') failures.push('input');
  } finally {
    await live.close();
  }
  const lease = join(root, 'grant');
  const creator = instrument(() => {});
  await createPtyLease(lease, creator);
  const leaseGate = hold();
  const attached = instrument((op) => op === 'inspect' && leaseGate.stop());
  let lock;
  try {
    const recovery = recoverPtyLease(lease, attached).catch((error) => error);
    await Promise.race([
      leaseGate.entered,
      recovery.then((early) => {
        throw Error('Lease recovery ended before boundary: ' + early);
      }),
    ]);
    pause();
    leaseGate.release();
    const result = await recovery;
    const oldRecoveryRefused = result instanceof Error;
    if (oldRecoveryRefused) lock = await recoverPtyLease(lease, attached);
    else lock = result;
    const frame = attached.read();
    assert.equal(frame.priorOutputUnavailable, true);
    await attached.input(frame.frame, frame.revision, "printf 'LEASE%s\\n' 'EFFECT'\n");
    await observe(attached, /LEASEEFFECT/);
    console.log(JSON.stringify({ oldRecoveryRefused, leaseReused: true }));
    if (!oldRecoveryRefused) failures.push('lease');
  } finally {
    leaseGate.release();
    try {
      if (!lock) lock = await recoverPtyLease(lease, attached);
      await attached.close();
    } finally {
      lock?.close();
    }
  }
  const removalLease = join(root, 'destroy');
  const preflightLease = join(root, 'paused-create');
  await createPtyLease(removalLease, creator);
  let removed;
  attentionControl('pause');
  try {
    await assert.rejects(
      createPtyLease(preflightLease, creator),
      (error) => error.details?.code === 'OPERATION_CANCELLED',
    );
    await assert.rejects(stat(preflightLease), { code: 'ENOENT' });
    const removal = instrument(() => {});
    removal.connect = () => assert.fail('Operator cleanup should not attach.');
    await destroyPtyLease(removalLease, removal);
    removed = true;
    console.log(JSON.stringify({ operatorRemovedWhilePaused: true }));
  } finally {
    attentionControl('resume');
    if (!removed) await destroyPtyLease(removalLease, creator);
  }
  const retryPath = join(root, 'retry');
  const publicationGate = hold();
  const granted = instrument(() => {});
  const open = granted.open.bind(granted);
  granted.open = async (...args) => {
    await open(...args);
    await publicationGate.stop();
  };
  let retryPublished;
  try {
    const beforeRemoval = counts.remove;
    const startedAt = performance.now();
    const creation = createPtyLease(retryPath, granted).catch((error) => error);
    await Promise.race([
      publicationGate.entered,
      creation.then((early) => {
        throw Error('PTY grant ended before publication: ' + early);
      }),
    ]);
    pause();
    publicationGate.release();
    const refusal = await creation;
    assert.equal(refusal.details?.code, 'OPERATION_CANCELLED');
    assert.equal(counts.remove, beforeRemoval + 1);
    await assert.rejects(stat(retryPath), { code: 'ENOENT' });
    const cleanupMs = performance.now() - startedAt;
    await createPtyLease(retryPath, granted);
    retryPublished = true;
    console.log(
      JSON.stringify({
        grantPublicationRefused: true,
        exactPathReused: true,
        cleanupMs,
        totalMs: performance.now() - startedAt,
      }),
    );
  } finally {
    publicationGate.release();
    if (retryPublished) await destroyPtyLease(retryPath, granted);
    else await granted.close();
  }
  assert.deepEqual(failures, []);
} finally {
  await rm(root, { recursive: true, force: true });
}
