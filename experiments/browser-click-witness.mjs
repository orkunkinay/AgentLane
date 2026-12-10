import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const guarded = process.argv.includes('--guarded');
const faults = process.argv.includes('--faults');
const earlyTakeover = process.argv.includes('--early-takeover');
const visualLimits = process.argv.includes('--visual-limits');
assert(!visualLimits || guarded, '--visual-limits requires --guarded');
assert(!earlyTakeover || faults, '--early-takeover requires --faults');
assert(!faults || guarded, '--faults requires --guarded');
const effects = [];
let writes = 0;
const fixture = createServer((request, response) => {
  if (request.method !== 'GET') writes++;
  if (request.url.startsWith('/read/')) {
    effects.push(request.url.slice(6));
    fixture.emit('effect');
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(
    request.url === '/agent'
      ? `<!doctype html><style>
    button {position:absolute;top:120px;left:120px;width:200px;height:72px;
      background:#123d79;color:white;border:0;font:24px Arial}
    button:hover {outline:2px solid #a9b2c2}
    output {position:absolute;left:650px;top:200px;font:25px Arial}
    i {position:absolute;left:247px;top:134px;width:7px;height:7px;
      background:#ffdb55;pointer-events:none}
  </style><button>Read ALPHA</button><output>Live count 0</output><i hidden></i>
  <script>
    globalThis.fixturePresses = 0;
    document.addEventListener('pointerdown', () => globalThis.fixturePresses++);
    const button = document.querySelector('button');
    button.onclick = () => fetch('/read/' + (button.dataset.record || 'ALPHA'));
  </script>`
      : '<input aria-label="Note">',
  );
});
await new Promise((done) => fixture.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + fixture.address().port;
const point = { x: 222, y: 157 };
const results = [];
const faultResults = {};
let rig;

// Benchmark only: hold one command in the disposable worker at a known phase.
async function holdClick(phase) {
  await rig.worker.evaluate((phase) => {
    const lane = globalThis.benchLane;
    const command = lane.command;
    const entered = Promise.withResolvers();
    const released = Promise.withResolvers();
    globalThis.clickWitnessFault = {
      entered: entered.promise,
      release: released.resolve,
    };
    lane.command = async function (session, method, ...args) {
      const hold = async () => {
        lane.command = command;
        entered.resolve();
        await released.promise;
      };
      if (
        phase === 'before-press' &&
        method === 'Input.dispatchMouseEvent' &&
        args[0]?.type === 'mousePressed'
      )
        await hold();
      const result = await command.call(this, session, method, ...args);
      if (phase === 'after-capture' && method === 'Page.captureScreenshot') await hold();
      return result;
    };
  }, phase);
}

function waitForHeldClick() {
  return rig.worker.evaluate(async () => {
    const deadline = AbortSignal.timeout(5000);
    await Promise.race([
      globalThis.clickWitnessFault.entered,
      new Promise((_, reject) =>
        deadline.addEventListener('abort', () => reject(deadline.reason), { once: true }),
      ),
    ]);
  });
}

async function runVisualLimits(page) {
  const motion = { trials: 5, refusals: 0, pointerDowns: 0, fixtureReads: 0 };
  await page.locator('i').evaluate((mark) => (mark.hidden = false));
  const before = effects.length;
  const presses = await page.evaluate(() => globalThis.fixturePresses);
  for (let trial = 0; trial < motion.trials; trial++) {
    const shot = await rig.call('screenshot', { guardPoint: point });
    await page
      .locator('i')
      .evaluate((mark, offset) => (mark.style.top = offset), trial % 2 === 0 ? '141px' : '134px');
    await assert.rejects(rig.call('click', { frame: shot.frame, ...point }), {
      name: 'OBSERVATION_REQUIRED',
    });
    motion.refusals++;
  }
  motion.fixtureReads = effects.length - before;
  motion.pointerDowns = (await page.evaluate(() => globalThis.fixturePresses)) - presses;
  assert.equal(motion.fixtureReads, 0);
  assert.equal(motion.pointerDowns, 0);
  const stable = await rig.call('screenshot', { guardPoint: point });
  const stableRead = once(fixture, 'effect', { signal: AbortSignal.timeout(5000) });
  await rig.call('click', { frame: stable.frame, ...point });
  await stableRead;
  assert.equal(effects.at(-1), 'ALPHA');
  motion.stableReobservationEffect = effects.at(-1);

  const shot = await rig.call('screenshot', { guardPoint: point });
  await holdClick('before-press');
  const observed = once(fixture, 'effect', { signal: AbortSignal.timeout(10000) });
  const latePresses = await page.evaluate(() => globalThis.fixturePresses);
  const lateReads = effects.length;
  const click = rig.call('click', { frame: shot.frame, ...point });
  try {
    await waitForHeldClick();
    await page.locator('button').evaluate((button) => {
      button.textContent = 'Read BETA';
      button.style.background = '#821f39';
      button.dataset.record = 'BETA';
    });
  } finally {
    await rig.worker.evaluate(() => globalThis.clickWitnessFault.release());
  }
  await Promise.all([click, observed]);
  const afterComparison = {
    pointerDowns: (await page.evaluate(() => globalThis.fixturePresses)) - latePresses,
    fixtureReads: effects.length - lateReads,
    effect: effects[lateReads],
  };
  assert.deepEqual(afterComparison, { pointerDowns: 1, fixtureReads: 1, effect: 'BETA' });
  await page.locator('button').evaluate((button) => {
    button.textContent = 'Read ALPHA';
    button.style.removeProperty('background');
    delete button.dataset.record;
  });
  return { motion, afterComparison };
}

async function runFault(page, fault) {
  const shot = await rig.call('screenshot', { guardPoint: point });
  await holdClick('after-capture');
  const before = effects.length;
  const pressesBefore = await page.evaluate(() => globalThis.fixturePresses);
  const click = rig.call('click', { frame: shot.frame, ...point }).then(
    () => ({ accepted: true }),
    (error) => ({ accepted: false, code: error.name }),
  );
  const observation = await rig.worker.evaluate(
    async ({ fault, earlyTakeover }) => {
      const lane = globalThis.benchLane;
      const gate = globalThis.clickWitnessFault;
      const [owner] = lane.sessions.values();
      try {
        const deadline = AbortSignal.timeout(5000);
        await Promise.race([
          gate.entered,
          new Promise((_, reject) =>
            deadline.addEventListener('abort', () => reject(deadline.reason), { once: true }),
          ),
        ]);
        if (fault === 'navigation') lane.invalidate(owner.tabId, 'test document transition');
        if (fault === 'takeover') {
          const started = performance.now();
          gate.takeover = lane.pause(owner.session).then((result) => {
            gate.takeoverAcknowledgedMs = performance.now() - started;
            return result;
          });
          let timeout;
          await Promise.race([
            gate.takeover,
            new Promise((resolve) => (timeout = setTimeout(resolve, 120))),
          ]);
          clearTimeout(timeout);
          if (earlyTakeover && gate.takeoverAcknowledgedMs !== undefined) {
            await lane.resume(owner.session);
            gate.handedBack = true;
          }
        }
        if (fault === 'ownership-loss') lane.tabDetached(owner.tabId);
        return {
          releaseWasPending: owner.releasePending === true,
          ...(fault === 'takeover'
            ? {
                takeoverAcknowledgedBeforeReadback: gate.takeoverAcknowledgedMs !== undefined,
                handedBackBeforeReadback: gate.handedBack === true,
              }
            : {}),
        };
      } finally {
        gate.release();
      }
    },
    { fault, earlyTakeover },
  );
  const reply = await click;
  assert.equal(reply.accepted, false, fault);
  assert.equal(effects.length, before, fault);
  assert.equal(await page.evaluate(() => globalThis.fixturePresses), pressesBefore, fault);
  assert.equal(observation.releaseWasPending, false, fault);
  const recovered = await rig.worker.evaluate(async () => {
    const lane = globalThis.benchLane;
    const gate = globalThis.clickWitnessFault;
    const takeover = gate.takeover ? await gate.takeover : null;
    if (takeover && !gate.handedBack) await lane.resume(lane.sessions.keys().next().value);
    const [owner] = lane.sessions.values();
    return {
      takeover,
      takeoverAcknowledgedMs: gate.takeoverAcknowledgedMs,
      releaseStillPending: owner?.releasePending === true,
    };
  });
  if (fault === 'navigation') assert.equal(reply.code, 'OBSERVATION_REQUIRED');
  if (fault === 'takeover') {
    assert.equal(reply.code, 'HUMAN_CONTROL');
    assert.equal(recovered.takeover?.mayHaveExecuted, false);
    if (earlyTakeover) {
      assert.equal(observation.takeoverAcknowledgedBeforeReadback, true);
      assert.equal(observation.handedBackBeforeReadback, true);
      const fresh = await rig.call('screenshot', { guardPoint: point });
      const observed = once(fixture, 'effect', { signal: AbortSignal.timeout(5000) });
      await rig.call('click', { frame: fresh.frame, ...point });
      await observed;
      assert.equal(effects.length, before + 1);
      assert.equal(effects[before], 'ALPHA');
    }
  }
  assert.equal(recovered.releaseStillPending, false, fault);
  return { code: reply.code, pointerDowns: 0, fixtureReads: 0, ...observation, ...recovered };
}

try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    sourceRoot: process.env.AGENTLANE_TEST_SOURCE,
    skipOpen: true,
    timeout: 20000,
  });
  await rig.human.locator('input').fill('synthetic human field');
  await rig.call('open', { url: origin + '/agent' });
  const page = await rig.ready();
  for (const [index, kind] of [
    'swap',
    'outside',
    'outside',
    'outside',
    'outside',
    'outside',
  ].entries()) {
    const screenshotStart = performance.now();
    const shot = await rig.call('screenshot', guarded ? { guardPoint: point } : {});
    const screenshotMs = performance.now() - screenshotStart;
    if (guarded) assert.deepEqual(shot.guardedPoint, point);
    await page.evaluate(
      ({ kind, index }) => {
        if (kind === 'swap') {
          const button = document.querySelector('button');
          button.textContent = 'Read BETA';
          button.style.background = '#821f39';
          button.dataset.record = 'BETA';
        } else {
          document.querySelector('output').textContent = 'Live count ' + (index + 1);
        }
      },
      { kind, index },
    );
    const before = effects.length;
    const begunAt = performance.now();
    if (guarded && kind === 'swap') {
      await assert.rejects(rig.call('click', { frame: shot.frame, ...point }), {
        name: 'OBSERVATION_REQUIRED',
      });
      await assert.rejects(rig.call('click', { frame: shot.frame, ...point }), {
        name: 'OBSERVATION_REQUIRED',
      });
      assert.equal(effects.length, before);
    } else {
      const observed = once(fixture, 'effect', { signal: AbortSignal.timeout(5000) });
      await rig.call('click', { frame: shot.frame, ...point });
      await observed;
      assert.equal(effects.length, before + 1);
      assert.equal(effects.at(-1), kind === 'swap' ? 'BETA' : 'ALPHA');
    }
    results.push({
      kind,
      screenshotMs,
      actionMs: performance.now() - begunAt,
      effect: effects[before] ?? null,
    });
    if (kind === 'swap')
      await page.evaluate(() => {
        const button = document.querySelector('button');
        button.textContent = 'Read ALPHA';
        button.style.removeProperty('background');
        delete button.dataset.record;
      });
  }
  if (guarded) {
    const shot = await rig.call('screenshot', { guardPoint: point });
    const before = effects.length;
    await assert.rejects(rig.call('click', { frame: shot.frame, x: point.x + 1, y: point.y }), {
      name: 'OBSERVATION_REQUIRED',
    });
    await assert.rejects(rig.call('click', { frame: shot.frame, ...point }), {
      name: 'OBSERVATION_REQUIRED',
    });
    assert.equal(effects.length, before);
  }
  const limits = visualLimits ? await runVisualLimits(page) : null;
  if (faults)
    for (const fault of ['navigation', 'takeover', 'ownership-loss'])
      faultResults[fault] = await runFault(page, fault);
  assert.equal(page.isClosed(), false);
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human field');
  assert.equal(writes, 0);
  console.log(
    JSON.stringify({
      guarded,
      results,
      writes,
      ...(limits ? { visualLimits: limits } : {}),
      ...(faults ? { faults: faultResults } : {}),
      wrongPointRejected: guarded,
      humanFieldPreserved: true,
    }),
  );
} finally {
  await rig?.close();
  await new Promise((done) => fixture.close(done));
}
