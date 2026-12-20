import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { launchFixture } from '../src/platform/isolated.js';
let forbiddenHits = 0;
let privateHits = 0;
const forbidden = createServer((_req, res) => {
  forbiddenHits++;
  res.end('denied');
});
await new Promise((r) => forbidden.listen(0, '127.0.0.1', r));
const denied = 'http://127.0.0.1:' + forbidden.address().port;
const server = createServer((_req, res) => {
  if (_req.url === '/dynamic') {
    res.setHeader('content-type', 'text/html');
    res.end(
      "<h1>Before</h1><button onclick=\"this.textContent='Clicked'\">Save</button><script>setTimeout(()=>document.querySelector('h1').textContent='Changed',800)</script>",
    );
    return;
  }
  if (_req.url === '/allowed-redirect') {
    res.writeHead(302, { location: '/' });
    res.end();
    return;
  }
  if (_req.url === '/private') {
    privateHits++;
    res.end('private');
    return;
  }
  if (_req.url === '/path-redirect') {
    res.writeHead(302, { location: '/private' });
    res.end();
    return;
  }
  if (_req.url === '/redirect') {
    res.writeHead(302, { location: denied });
    res.end();
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(
    `<img src="/redirect"><iframe src="${denied}"></iframe><script>window.open('${denied}');new WebSocket('${denied.replace('http:', 'ws:')}');</script><h1>Fixture</h1><input aria-label="Name"><button onclick="this.textContent=\'Saved\'">Save</button>`,
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
let worker;
try {
  const origin = 'http://127.0.0.1:' + server.address().port;
  worker = await launchFixture({ origin });
  const ctx = { check() {}, readRoles: ['heading', 'button', 'textbox'] };
  await worker.open(origin, ctx);
  const read = await worker.read(ctx);
  const target = read.items.find((x) => x.name === 'Save');
  assert(target);
  const shot = await worker.capture(ctx);
  assert.deepEqual(
    await worker.perform(
      { mode: 'click', target, frame: shot.frame, revision: shot.revision },
      ctx,
    ),
    { performed: true },
  );
  assert.deepEqual(
    await worker.perform(
      { mode: 'click', target, frame: shot.frame, revision: shot.revision },
      ctx,
    ),
    { performed: false },
  );
  assert((await worker.read(ctx)).items.some((x) => x.name === 'Saved'));
  await worker.navigate(origin + '/dynamic', ctx);
  const dynamic = await worker.read(ctx);
  const dynamicShot = await worker.capture(ctx);
  await new Promise((r) => setTimeout(r, 1000));
  assert.deepEqual(
    await worker.perform(
      {
        mode: 'click',
        target: dynamic.items.find((x) => x.name === 'Save'),
        frame: dynamicShot.frame,
        revision: dynamicShot.revision,
      },
      ctx,
    ),
    { performed: false },
  );
  await assert.rejects(worker.navigate('http://127.0.0.1:1', ctx));
  await assert.rejects(worker.navigate(origin + '/redirect', ctx));
  assert.equal(forbiddenHits, 0);
  await assert.rejects(worker.read());
  await worker.close();
  worker = await launchFixture({
    origin,
    allowedPaths: ['/', '/path-redirect', '/allowed-redirect'],
  });
  await worker.open(origin + '/allowed-redirect', ctx);
  assert((await worker.read(ctx)).items.some((x) => x.name === 'Fixture'));
  await assert.rejects(worker.navigate(origin + '/path-redirect', ctx));
  assert.equal(privateHits, 0);
  console.log(
    JSON.stringify({ passed: true, stats: worker.stats(), physicalIsolation: 'not measured' }),
  );
} finally {
  await worker?.close();
  await new Promise((r) => server.close(r));
  await new Promise((r) => forbidden.close(r));
}
