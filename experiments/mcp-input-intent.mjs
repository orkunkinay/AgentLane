// Malformed optional arguments must not silently fall back to a different input.
// Only a loopback fixture, disposable profile and fixed synthetic values are used.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';

const ledger = [];
const server = createServer((request, response) => {
  if (request.method === 'POST') {
    ledger.push(request.url);
    response.end('ok');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  if (request.url !== '/agent') return response.end('<input>');
  response.end(`<!doctype html>
    <input style="position:absolute;left:20px;top:140px;width:200px;height:60px">
    <button style="position:absolute;left:20px;top:20px;width:200px;height:80px">Save</button>
    <script>
      const pending = [];
      const record = path => pending.push(fetch(path, {method:'POST'}));
      document.querySelector('button').onclick = () => record('/save');
      document.querySelector('input').oninput = () => record('/typed');
      window.drain = () => Promise.all(pending).then(() => pending.length);
    </script>`);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;
let rig;
try {
  rig = await createRig(origin, {
    backend: 'agentlane',
    timeout: 30000,
    sourceRoot: process.env.AGENTLANE_BENCH_SOURCE,
  });
  const page = await rig.ready();
  const draft = rig.human2.locator('input');
  await draft.fill('human fixture');
  const selected = () =>
    rig.worker.evaluate(
      async (windowId) => (await chrome.tabs.query({ active: true, windowId })).map(({ id }) => id),
      rig.metadata.humanWindow,
    );
  const selection = await selected();
  const target = { x: 100, y: 60 };
  const input = async (op, args) => {
    const { frame } = await rig.call('screenshot');
    assert.ok(frame);
    return rig.call(op, { ...args, frame });
  };
  const verdicts = [];
  const probe = async (op, args) => {
    const { frame } = await rig.call('screenshot');
    assert.ok(frame);
    const before = ledger.length;
    const outcome = await rig.call(op, { ...args, frame }).then(
      () => 'accepted',
      (e) => e.name,
    );
    const observed = await page.evaluate(() => window.drain());
    assert.equal(observed, ledger.length);
    verdicts.push({ op, outcome, effects: ledger.length - before });
  };
  await probe('click', { ...target, action: 'hover' });
  await probe('click', { ...target, gestuer: 'hover' });
  await probe('click', { ...target, origin, endX: 100, endY: 180 });
  await input('click', { x: 100, y: 165 });
  await probe('type', {
    text: 'synthetic content',
    upload: { name: 'fixture.txt', origin, x: 100, y: 165 },
  });
  const prior = [...ledger];
  const typed = await page.locator('input').inputValue();
  // Positive controls distinguish malformed input rejection from a broken session.
  await input('click', { ...target, gesture: 'hover' });
  await input('click', target);
  await page.evaluate(() => window.drain());
  console.log(
    JSON.stringify({ verdicts, unintended: prior.length, controls: ledger.slice(prior.length) }),
  );
  assert.deepEqual(ledger.slice(prior.length), ['/save']);
  assert.deepEqual(await selected(), selection);
  assert.equal(await draft.inputValue(), 'human fixture');
  await rig.call('close');
  assert.deepEqual(prior, []);
  assert.equal(typed, '');
  assert.deepEqual(
    verdicts.map(({ outcome }) => outcome),
    ['MCP_INVALID_PARAMS', 'MCP_INVALID_PARAMS', 'INVALID_REQUEST', 'MCP_INVALID_PARAMS'],
  );
} finally {
  await rig?.close();
  server.close();
}
