import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const guarded = process.argv.includes('--guarded');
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
  </style><button>Read ALPHA</button><output>Live count 0</output>
  <script>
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
let rig;
try {
  rig = await createRig(origin, { backend: 'agentlane', skipOpen: true, timeout: 20000 });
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
  assert.equal(await rig.human.locator('input').inputValue(), 'synthetic human field');
  assert.equal(writes, 0);
  console.log(
    JSON.stringify({
      guarded,
      results,
      writes,
      wrongPointRejected: guarded,
      humanFieldPreserved: true,
    }),
  );
} finally {
  await rig?.close();
  await new Promise((done) => fixture.close(done));
}
