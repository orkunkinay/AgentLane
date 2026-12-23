// Diagnose transient child-frame safety failures in a disposable profile only.
import assert from 'node:assert/strict';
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
const overlap = process.argv.includes('--overlap');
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
    globalThis.childStarts = 0;
    globalThis.removalCount = 0;
    const confirm = benchLane.safety.confirmRemoval.bind(benchLane.safety);
    benchLane.safety.confirmRemoval = (...args) => {
      const confirmed = confirm(...args);
      if (confirmed) removalCount++;
      return confirmed;
    };
    const original = benchLane.attachFrame.bind(benchLane);
    benchLane.attachFrame = (...args) => {
      const p = original(...args);
      if (p) childStarts++;
      p?.catch((e) => childErrors.push(e.message));
      return p;
    };
  });
  await rig.call('open', { url: origin + '/agent' });
  await new Promise((r) => setTimeout(r, 700));
  const page = await rig.page();
  await page.evaluate(
    ({ other, overlap }) => {
      for (let i = 0; i < (overlap ? 18 : 30); i++) {
        let f = document.createElement('iframe');
        f.src = other + '/frame';
        document.body.append(f);
        setTimeout(() => f.remove(), overlap ? 40 + i * 3 : i * 7);
      }
    },
    { other, overlap },
  );
  await new Promise((r) => setTimeout(r, 800));
  const report = await rig.worker.evaluate(() => {
    const [s] = benchLane.sessions.values();
    return {
      failed: s.failed || null,
      pending: s.preparations?.size ?? 0,
      childStarts,
      confirmedRemovals: removalCount,
      childFailures: childErrors.length,
      causes: [...new Set(childErrors)],
    };
  });
  console.log(JSON.stringify(report));
  const observed = await rig.call('screenshot');
  assert.ok(observed.frame);
  assert.equal(report.failed, null);
  assert.equal(report.childFailures, 0);
  assert.equal(report.pending, 0);
  assert.equal(await page.locator('iframe').count(), 0);
  console.log('screenshot succeeded');
} finally {
  await rig?.close();
  server.closeAllConnections();
  server.close();
}
