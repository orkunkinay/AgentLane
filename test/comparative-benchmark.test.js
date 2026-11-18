import { pageIdForUrl } from '../benchmarks/adapters/index.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { plan, exclusion, validateRow } from '../benchmarks/runner/plan.mjs';
import { summarize, report } from '../benchmarks/runner/report.mjs';
import { color } from '../benchmarks/fixtures/site.mjs';
import { site } from '../benchmarks/fixtures/site.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { boundedWorker } from '../benchmarks/runner/processes.mjs';
import { pixelCheck } from '../benchmarks/runner/png.mjs';
const config = {
  competitors: ['agentlane', 'playwright-mcp'],
  clients: [1, 2],
  trials: 10,
  seed: 42,
  selected: ['performance', 'concurrency'],
};
test('independent trial plan is seeded, counter-orders competitors and has all strata', () => {
  const a = plan(config);
  assert.deepEqual(a, plan(config));
  assert.notDeepEqual(a, plan({ ...config, seed: 43 }));
  assert.equal(a.length, 60);
  assert.equal(new Set(a.map((r) => r.id)).size, 60);
  assert(a.findIndex((x) => x.competitor === 'agentlane') !== 0 || a[1].competitor !== 'agentlane');
});
test('exclusions distinguish absent policy, untested recovery, physical work and blockers', () => {
  assert.equal(
    exclusion({ competitor: 'playwright-mcp', scenario: 'security' }, {}, {}).status,
    'UNSUPPORTED',
  );
  assert.equal(
    exclusion({ competitor: 'stagehand', scenario: 'recovery' }, {}, {}).status,
    'NOT_TESTED',
  );
  assert.equal(
    exclusion({ competitor: 'agentlane', scenario: 'focus' }, { headed: false }, {}).status,
    'NOT_TESTED',
  );
  assert.equal(
    exclusion(
      { competitor: 'agent-lanes', scenario: 'performance' },
      {},
      { blocker: 'native install requires global changes' },
    ).status,
    'NOT_TESTED',
  );
});
test('aggregation uses independent medians, retains failures and separates native boundaries', () => {
  const base = {
    kind: 'trial',
    id: '1',
    competitor: 'a',
    scenario: 'screenshots',
    clients: 2,
    trial: 1,
    status: 'PASS',
    metrics: { screenshotTrialMedianMs: 10 },
    measurements: Array.from({ length: 100 }, () => ({ durationMs: 1 })),
  };
  const rows = Array.from({ length: 10 }, (_, i) => ({
    ...base,
    id: String(i),
    trial: i + 1,
    metrics: { screenshotTrialMedianMs: 10 + i },
  }));
  rows.push({ ...base, id: 'fail', status: 'FAIL' }, { ...base, id: 'skip', status: 'NOT_TESTED' });
  const s = summarize(rows)[0];
  assert.equal(s.screenshot.n, 10);
  assert.equal(s.attempted, 11);
  assert.equal(s.states.NOT_TESTED, 1);
  assert(s.screenshot.ci95);
  assert.equal(s.screenshot.p99, null);
  assert.equal(summarize([base])[0].screenshot.ci95, null);
  assert.equal(
    summarize([base, { ...base, id: 'native', measurementBoundary: 'native-sdk' }]).length,
    2,
  );
});
test('schema rejects invalid states and screenshot parser refuses malformed data', () => {
  assert.throws(() => validateRow({ kind: 'trial', id: '1', trial: 1, clients: 1, status: 'OK' }));
  assert.throws(() => pixelCheck(Buffer.from('fake'), [1, 2, 3]));
});
test('fixture commits are authenticated independently and barriers control commit timing', async () => {
  const f = await site();
  try {
    let r = await fetch(f.origin + '/commit?client=1', { method: 'POST', body: 'x' });
    assert.equal(r.status, 401);
    const arrived = f.arm('before-commit');
    const req = fetch(f.origin + '/commit?client=1', {
      method: 'POST',
      body: 'synthetic',
      headers: { cookie: 'suite_session=synthetic' },
    });
    await arrived;
    assert.equal(f.commits.length, 0);
    f.release();
    await req;
    assert.equal(f.commits.length, 1);
    assert.equal(f.commits[0].value, 'synthetic');
  } finally {
    await f.close();
  }
});
test('a crashed or timed-out worker retains errors without targeting unrelated processes', async () => {
  const crashed = await boundedWorker(process.execPath, ['-e', 'process.exit(7)'], {
    timeout: 3000,
    env: { PATH: process.env.PATH },
  });
  assert.equal(crashed.code, 7);
  const timeout = await boundedWorker(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
    timeout: 100,
    env: { PATH: process.env.PATH },
  });
  assert(timeout.timedOut);
  assert.notEqual(timeout.code, 0);
});
test('partial report regeneration is deterministic, escapes content and preserves omissions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'al-bench-report-'));
  try {
    await writeFile(
      join(dir, 'metadata.json'),
      JSON.stringify({
        node: 'test',
        config: { seed: 1 },
        os: { platform: 'test', release: '1' },
        hardware: { cpu: 'fixture' },
        competitors: [{ id: '</pre><script>evil()</script>' }],
      }),
    );
    await writeFile(
      join(dir, 'raw-results.jsonl'),
      JSON.stringify({
        kind: 'trial',
        id: '1',
        competitor: 'x',
        scenario: 'security',
        clients: 1,
        trial: 1,
        status: 'NOT_TESTED',
        reason: '<script>evil()</script>',
      }) + '\n',
    );
    await report(dir);
    const first = await readFile(join(dir, 'comparison.html'), 'utf8');
    await report(dir);
    assert.equal(first, await readFile(join(dir, 'comparison.html'), 'utf8'));
    assert(!first.includes('<script>evil()'));
    assert(first.includes('Unavailable: 1'));
    assert(first.includes('Underpowered / unavailable'));
    const summary = JSON.parse(await readFile(join(dir, 'summary.json')))[0];
    assert.equal(summary.states.NOT_TESTED, 1);
    assert.equal(summary.resources.peakSampledBrowserRssKiB, null);
    assert(first.includes('Fault-probe PASS records an observed response, not recovery'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('page routing matches exact URL tokens, never client 1 to client 10', () => {
  const t =
    '9: http://127.0.0.1:1234/agent?client=10 [selected]\n4: http://127.0.0.1:1234/agent?client=1\n7: http://127.0.0.1:1234/agent?client=2';
  assert.equal(pageIdForUrl(t, 'http://127.0.0.1:1234/agent?client=1'), 4);
  assert.throws(() => pageIdForUrl(t, 'http://127.0.0.1:1234/agent?client='));
});

test('page routing handles the pinned server title-and-parenthesized-URL format', () => {
  const t =
    '9: Suite client 10 (http://127.0.0.1:1234/agent?client=10) [selected]\n4: Suite client 1 (http://127.0.0.1:1234/agent?client=1)';
  assert.equal(pageIdForUrl(t, 'http://127.0.0.1:1234/agent?client=1'), 4);
  assert.equal(pageIdForUrl(t, 'http://127.0.0.1:1234/agent?client=10'), 9);
});

test('pixel identity tolerance cannot confuse any supported target/phase color', () => {
  const palette = Array.from({ length: 65 }, (_, i) => [color(i), color(i, 1)]).flat();
  let minimum = Infinity;
  for (let i = 0; i < palette.length; i++)
    for (let j = i + 1; j < palette.length; j++)
      minimum = Math.min(
        minimum,
        Math.max(...palette[i].map((v, k) => Math.abs(v - palette[j][k]))),
      );
  assert.equal(minimum, 13);
  assert(6 * 2 < minimum);
});

test('CLI refuses arbitrary Chrome endpoints and unknown competitors before browser startup', async () => {
  for (const args of [
    ['--browser-url', 'http://127.0.0.1:9222'],
    ['--competitors', 'not-a-framework'],
  ]) {
    await assert.rejects(
      promisify(execFile)(process.execPath, ['benchmarks/bootstrap.mjs', '--offline', ...args], {
        timeout: 10000,
      }),
      (error) => /Unknown|unknown|argument|option/i.test(error.stderr),
    );
  }
});
