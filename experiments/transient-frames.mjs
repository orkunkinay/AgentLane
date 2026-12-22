// Diagnose transient child-frame safety failures in a disposable profile only.
import { createServer } from 'node:http';
import { createRig } from './benchmark/rig.mjs';
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<h1>Local child frame fixture</h1>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port,
  origin = 'http://127.0.0.1:' + port,
  other = 'http://localhost:' + port;
let rig;
try {
  rig = await createRig(origin, { backend: 'agentlane', timeout: 15000 });
  await rig.call('close');
  await rig.worker.evaluate(
    ([origin, other, id]) => {
      benchLane.configure(id, [origin, other]);
    },
    [origin, other, rig.metadata.windowId],
  );
  await rig.worker.evaluate(() => {
    globalThis.childErrors = [];
    const original = benchLane.attachFrame.bind(benchLane);
    benchLane.attachFrame = (...args) => {
      const p = original(...args);
      p?.catch((e) => childErrors.push(e.message));
      return p;
    };
  });
  await rig.call('open', { url: origin + '/agent' });
  await new Promise((r) => setTimeout(r, 700));
  const page = await rig.page();
  await page.evaluate((other) => {
    for (let i = 0; i < 30; i++) {
      let f = document.createElement('iframe');
      f.src = other + '/frame';
      document.body.append(f);
      setTimeout(() => f.remove(), i * 7);
    }
  }, other);
  await new Promise((r) => setTimeout(r, 800));
  console.log(
    JSON.stringify(
      await rig.worker.evaluate(() =>
        [...benchLane.sessions.values()].map((s) => ({
          failed: s.failed,
          frames: s.preparations?.size,
        })),
      ),
    ),
  );
  console.log(
    JSON.stringify(
      await rig.worker.evaluate(() => ({
        childFailures: childErrors.length,
        causes: [...new Set(childErrors)],
      })),
    ),
  );
  try {
    await rig.call('screenshot');
    console.log('screenshot succeeded');
  } catch (e) {
    console.log('screenshot error', e.message);
  }
} finally {
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
