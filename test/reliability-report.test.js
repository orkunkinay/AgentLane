import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

test('an unavailable extension leaves a private report with unattempted scenarios', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'al-early-report-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const report = join(root, 'result.json');
  const run = () =>
    promisify(execFile)(process.execPath, ['experiments/reliability.mjs'], {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        AGENTLANE_COUNTS: '1,2',
        AGENTLANE_TRACE_ADMISSION: '1',
        AGENTLANE_TEST_EXTENSION: join(root, 'PRIVATE-missing'),
        AGENTLANE_RELIABILITY_REPORT: report,
      },
      timeout: 30000,
    });
  await assert.rejects(run(), { code: 1 });
  const text = await readFile(report, 'utf8');
  assert(!text.includes('PRIVATE-missing'));
  assert(!text.includes(root));
  const result = JSON.parse(text);
  assert.equal(result.status, 'failed');
  assert.deepEqual(result.failure, { phase: 'setup', code: 'ENOENT' });
  assert.equal(result.testedExtension, null);
  assert.equal(result.extensionVersion, null);
  assert.equal(result.browser, null);
  assert.equal(result.authenticatedCommits, 0);
  assert.deepEqual(result.results, []);
  assert.deepEqual(
    result.unattempted.map((s) => s.agents),
    [1, 1, 2, 2],
  );
  assert.equal((await stat(report)).mode & 0o077, 0);
  await assert.rejects(run(), { code: 1 });
  assert.equal(await readFile(report, 'utf8'), text);
});
