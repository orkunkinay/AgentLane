import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { attentionControl } from '../src/attention-control.js';
import { renderer } from '../src/document-preview.js';
import { Workspace } from '../src/workspace.js';

assert(
  process.platform === 'darwin' && existsSync(renderer),
  'Build the offscreen document renderer first.',
);
const root = await mkdtemp(join(tmpdir(), 'al-preview-freshness-'));
const directory = join(root, 'work');
const preload = join(root, 'hold-preview.mjs');
const arm = join(root, 'arm');
const reached = join(root, 'rendered');
const release = join(root, 'release');
const workspace = new Workspace(directory, [{ name: 'note', body: 'previous saved draft' }]);
const client = new Client({ name: 'preview-freshness-fixture', version: '1' });
const preview = () => client.callTool({ name: 'workspace_preview', arguments: { name: 'note' } });

async function duringRender(interrupt, measureRead = false) {
  await Promise.all([rm(release, { force: true }), rm(reached, { force: true })]);
  await writeFile(arm, '');
  const pending = preview();
  try {
    const deadline = performance.now() + 3500;
    while (!existsSync(reached) && performance.now() < deadline) await delay(10);
    assert(existsSync(reached), 'Native preview did not reach the controlled boundary.');
    let readMeasurement;
    if (measureRead) {
      const readStarted = performance.now();
      let released = false;
      const releaseResult = delay(350).then(async () => {
        interrupt();
        released = true;
        await writeFile(release, '');
      });
      const read = await client.callTool({ name: 'workspace_read', arguments: { name: 'note' } });
      readMeasurement = { readDuringHelper: !released, readMs: performance.now() - readStarted };
      assert.equal(JSON.parse(read.content[0].text).version, 1);
      await releaseResult;
    } else {
      interrupt();
    }
    const start = performance.now();
    await writeFile(release, '');
    const result = await pending;
    return {
      ...describe(result),
      ...readMeasurement,
      responseMs: performance.now() - start,
    };
  } finally {
    await writeFile(release, '');
  }
}

function describe(result) {
  if (result.isError)
    return {
      accepted: false,
      code: result.structuredContent?.code,
      mayHaveExecuted: result.structuredContent?.mayHaveExecuted,
      publishedPixels: result.content.some((item) => item.type === 'image'),
    };
  const [image, metadata] = result.content;
  assert.equal(image.type, 'image');
  assert.equal(image.mimeType, 'image/png');
  return {
    accepted: true,
    ...JSON.parse(metadata.text),
    digest: createHash('sha256').update(Buffer.from(image.data, 'base64')).digest('hex'),
  };
}

try {
  await writeFile(
    preload,
    `
import child from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
const original = child.execFile;
const run = promisify(original);
child.execFile = Object.assign(original.bind(child), {
  [promisify.custom](command, args, options) {
    const result = run(command, args, options);
    if (command !== ${JSON.stringify(renderer)} || !existsSync(${JSON.stringify(arm)}) ||
        existsSync(${JSON.stringify(release)})) return result;
    const pending = result.then(async (value) => {
      writeFileSync(${JSON.stringify(reached)}, '');
      const deadline = performance.now() + 4000;
      while (!existsSync(${JSON.stringify(release)})) {
        if (performance.now() >= deadline) throw Error('Preview fixture did not release.');
        await delay(5);
      }
      return value;
    });
    return Object.assign(pending, { child: result.child });
  },
});
syncBuiltinESMExports();
`,
    { mode: 0o600 },
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', preload, 'src/workspace-mcp.js', directory],
      env: { AGENTLANE_STATE_DIR: root },
    }),
  );
  const initial = describe(await preview());
  const stale = await duringRender(() => workspace.edit('note', 1, 'updated saved draft'), true);
  const fresh = describe(await preview());
  const paused = await duringRender(() => {
    attentionControl('pause', root);
    attentionControl('resume', root);
  });
  const held = await duringRender(() => workspace.hold(true));
  workspace.hold(false);
  const final = describe(await preview());
  console.log(
    JSON.stringify({
      stale,
      paused,
      held,
      initialVersion: initial.version,
      freshVersion: fresh.version,
      pixelsChanged: initial.digest !== fresh.digest,
      finalVersion: final.version,
    }),
  );
  assert.equal(stale.code, 'OBSERVATION_REQUIRED');
  assert.equal(stale.publishedPixels, false);
  assert.equal(stale.readDuringHelper, true);
  assert.equal(paused.code, 'OPERATION_CANCELLED');
  assert.equal(paused.publishedPixels, false);
  assert.equal(held.version, 2);
  assert.equal(held.digest, fresh.digest);
  assert.equal(initial.version, 1);
  assert.equal(fresh.version, 2);
  assert.notEqual(initial.digest, fresh.digest);
  assert.equal(final.version, 2);
} finally {
  await writeFile(release, '');
  await client.close();
  workspace.close();
  await rm(root, { recursive: true, force: true });
}
