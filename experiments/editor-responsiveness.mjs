import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { createRig } from './benchmark/rig.mjs';
import { runEditor } from './benchmark/editor.mjs';
import { observe } from './acceptance-observer.mjs';

if (!process.env.AGENTLANE_HEADED || !process.env.AGENTLANE_ACCEPTANCE_OBSERVER)
  throw Error('A headed display and compiled macOS acceptance observer are required.');
const root = await mkdtemp(join(tmpdir(), 'agentlane-editor-load-'));
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<input style="position:absolute;left:10px;top:10px;width:300px;height:55px">');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let rig, editor;
const shutdown = new AbortController();
try {
  const origin = 'http://127.0.0.1:' + server.address().port;
  rig = await createRig(origin, { backend: 'agentlane', headed: true, timeout: 30000 });
  const page = await rig.ready();
  const exists = async (path) => {
    try {
      await stat(path);
      return true;
    } catch (e) {
      if (e.code === 'ENOENT') return false;
      throw e;
    }
  };
  editor = runEditor(root, 'experiments/editor-load.cjs', shutdown.signal);
  editor.catch(() => {});
  const phases = [];
  let expected = '';
  for (let i = 0; i < 4; i++) {
    const file = (suffix) => join(root, i + '-' + suffix);
    await Promise.race([
      editor.then(() => {
        throw Error('Editor exited early.');
      }),
      (async () => {
        const deadline = performance.now() + 30000;
        while (!(await exists(file('ready')))) {
          if (performance.now() > deadline) throw Error('Editor timed out.');
          await delay(30);
        }
      })(),
    ]);
    const loaded = i === 1 || i === 2;
    let operations = 0;
    const stop = await observe();
    let observation;
    try {
      await writeFile(file('start'), '');
      const deadline = performance.now() + 20000;
      while (!(await exists(file('done')))) {
        if (performance.now() > deadline) throw Error('Edit trial timed out.');
        if (!loaded) {
          await delay(30);
          continue;
        }
        const shot = await rig.call('screenshot');
        if (operations === 0) await rig.call('click', { x: 40, y: 30, frame: shot.frame });
        else {
          await rig.call('type', { text: 'z', frame: shot.frame });
          expected += 'z';
        }
        operations++;
      }
      assert.equal(await page.locator('input').inputValue(), expected);
    } finally {
      observation = await stop();
    }
    phases.push({ loaded, operations, observation });
  }
  const report = { ...(await editor), phases, browser: rig.metadata.browserVersion.product };
  console.log(JSON.stringify(report));
  for (const { observation } of phases)
    for (const key of [
      'foregroundAppChanges',
      'foregroundWindowChanges',
      'pointerChanges',
      'spaceNotifications',
      'clipboardRevisionChanges',
    ])
      assert.equal(observation[key], 0, key);
} finally {
  shutdown.abort();
  await editor?.catch(() => {});
  await rig?.close();
  server.close();
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
