import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { waitForSignIn } from '../integrations/browser/sign-in.js';
test('site sign-in requires an explicit same-origin success and bounds waits', async (t) => {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/redirect') res.setHeader('Location', '/unexpected');
    res.writeHead({ '/pending': 202, '/confirmed': 204, '/redirect': 302 }[req.url] ?? 403).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const origin = 'http://127.0.0.1:' + server.address().port;
  Object.defineProperty(globalThis, 'location', { value: new URL(origin), configurable: true });
  t.after(() => delete globalThis.location);
  for (const path of [
    'https://foreign.invalid/status',
    '/status?secret=value',
    'blob:' + origin + '/id',
  ])
    await assert.rejects(waitForSignIn(path), /same-origin status path/);
  assert.deepEqual(hits, []);
  await waitForSignIn('/confirmed');
  await assert.rejects(waitForSignIn('/redirect'));
  await assert.rejects(waitForSignIn('/denied'), /refused/);
  await assert.rejects(waitForSignIn('/pending', { timeoutMs: 80 }), { name: 'TimeoutError' });
  assert.deepEqual(hits, ['/confirmed', '/redirect', '/denied', '/pending']);
});
