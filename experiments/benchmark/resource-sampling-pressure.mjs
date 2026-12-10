import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const module = process.env.AGENTLANE_RESOURCE_BASELINE;
const source = module
  ? pathToFileURL(resolve(module))
  : new URL('./resources.mjs', import.meta.url);
const { sampleResources } = await import(source);
const root = await mkdtemp(join(tmpdir(), 'al-sample-'));
const starts = join(root, 'starts');
const intervalMs = 25;
const mode = process.argv.includes('--hang') ? 'hang' : 'slow';
const path = process.env.PATH;
try {
  await writeFile(
    join(root, 'ps'),
    `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
appendFileSync(${JSON.stringify(starts)}, 'started\\n');
setTimeout(() => console.log('100 1 2.0 4096'), ${mode === 'hang' ? 15000 : 140});
`,
    { mode: 0o700 },
  );
  process.env.PATH = root + delimiter + (path ?? '');
  const rows = [];
  const started = performance.now();
  const stop = sampleResources({ browserPid: 100 }, (row) => rows.push(row), intervalMs);
  await delay(mode === 'hang' ? 50 : 185);
  const stopping = performance.now();
  const summary = await stop();
  const drainMs = performance.now() - stopping;
  const invocations = (await readFile(starts, 'utf8')).trim().split('\n').length;
  assert.equal(invocations, rows.length);
  if (!module) {
    assert(summary);
    assert.equal(summary.samples, invocations);
    assert(summary.skippedTicks > 0);
    if (mode === 'hang') {
      assert.equal(invocations, 1);
      assert.equal(summary.failedSamples, 1);
      assert.equal(rows[0].browserTree, null);
    } else {
      assert(invocations <= 2);
      assert.equal(summary.failedSamples, 0);
      assert(rows.every((row) => row.browserTree?.rssKiB === 4096));
    }
  }
  console.log(
    JSON.stringify({
      mode,
      intervalMs,
      workloadMs: stopping - started,
      drainMs,
      invocations,
      summary,
    }),
  );
} finally {
  if (path === undefined) delete process.env.PATH;
  else process.env.PATH = path;
  await rm(root, { recursive: true, force: true });
}
