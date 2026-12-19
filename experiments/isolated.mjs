import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { launchFixture } from '../src/platform/isolated.js';
const server = createServer((_req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(
    '<h1>Fixture</h1><input aria-label="Name"><button onclick="this.textContent=\'Saved\'">Save</button>',
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
let worker;
try {
  const origin = 'http://127.0.0.1:' + server.address().port;
  worker = await launchFixture({ origin });
  await worker.open(origin);
  const read = await worker.read();
  const target = read.items.find((x) => x.name === 'Save');
  assert(target);
  const shot = await worker.capture();
  assert.deepEqual(
    await worker.perform({ mode: 'click', target, frame: shot.frame, revision: shot.revision }),
    { performed: true },
  );
  assert.deepEqual(
    await worker.perform({ mode: 'click', target, frame: shot.frame, revision: shot.revision }),
    { performed: false },
  );
  assert((await worker.read()).items.some((x) => x.name === 'Saved'));
  await assert.rejects(worker.navigate('http://127.0.0.1:1'));
  console.log(
    JSON.stringify({ passed: true, stats: worker.stats(), physicalIsolation: 'not measured' }),
  );
} finally {
  await worker?.close();
  await new Promise((r) => server.close(r));
}
