import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  compareCommits,
  createCommitWitness,
  writerAssignment,
} from '../experiments/benchmark/commit-witness.mjs';

async function witnessFixture(t, delayMs) {
  const witness = createCommitWitness('fixture', delayMs);
  const { server } = witness;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.listening && witness.close());
  return { ...witness, url: 'http://127.0.0.1:' + server.address().port + '/commit' };
}

test('only a complete POST with the exact fixture cookie counts as a save', async (t) => {
  const { server, commits, url, close } = await witnessFixture(t);
  const cookie = 'fixture=synthetic';
  assert.equal((await fetch(url, { headers: { cookie } })).status, 405);
  for (const invalid of ['no_fixture=synthetic', 'fixture=synthetic-other', 'missing=1']) {
    const response = await fetch(url, { method: 'POST', headers: { cookie: invalid } });
    assert.equal(response.status, 401);
  }
  const seen = once(server, 'request');
  const partial = request(url, { method: 'POST', headers: { cookie, 'Content-Length': 10 } });
  partial.on('error', () => {});
  partial.write('x');
  const [incoming] = await seen;
  const aborted = once(incoming, 'aborted');
  partial.destroy();
  await aborted;
  const saved = await fetch(url, {
    method: 'POST',
    headers: { cookie: 'other=1; ' + cookie },
    body: 'intended',
  });
  assert.equal(await saved.text(), 'ok');
  assert.deepEqual(await close(), {
    authenticatedRequests: 2,
    rejectedRequests: 4,
    authenticatedCommits: 1,
  });
  assert.deepEqual(commits, ['intended']);
});

test('a complete upload can commit after disconnection and is included at shutdown', async (t) => {
  const { server, commits, url, close } = await witnessFixture(t, 100);
  const accepted = new Promise((done) => server.once('request', (req) => req.once('end', done)));
  const client = request(url, { method: 'POST', headers: { cookie: 'fixture=synthetic' } });
  client.on('error', () => {});
  client.end('late');
  await accepted;
  client.destroy();
  assert.equal(commits.length, 0);
  assert.deepEqual(await close(), {
    authenticatedRequests: 1,
    rejectedRequests: 0,
    authenticatedCommits: 1,
  });
  assert.deepEqual(commits, ['late']);
});

test('the effect check identifies missing and duplicate saves without reporting bodies', () => {
  assert.deepEqual(compareCommits(['first', 'second', 'third'], ['first', 'first', 'other']), {
    missing: 2,
    duplicate: 1,
    unexpected: 1,
  });
});

test('swapped inputs and late repeats cannot satisfy a different document assignment', async (t) => {
  const { url, commits, close } = await witnessFixture(t, 0);
  const a = writerAssignment(0, 0, 0);
  const b = writerAssignment(0, 1, 0);
  const next = writerAssignment(1, 0, 0);
  const later = writerAssignment(0, 0, 1);
  const post = (page, text) =>
    fetch(url, {
      method: 'POST',
      headers: { cookie: 'fixture=synthetic' },
      body: JSON.stringify([page.path, text]),
    }).then((response) => response.text());
  const expected = [a.receipt, b.receipt];
  await Promise.all([post(a, b.text), post(b, a.text)]);
  assert.deepEqual(compareCommits(expected, commits), { missing: 2, duplicate: 0, unexpected: 2 });
  await Promise.all([post(b, b.text), post(a, a.text)]);
  assert.deepEqual(compareCommits(expected, commits.slice(2)), {
    missing: 0,
    duplicate: 0,
    unexpected: 0,
  });
  await post(a, a.text);
  const totals = await close();
  assert.equal(totals.authenticatedCommits, 5);
  for (const other of [next, later]) {
    assert.notEqual(other.path, a.path);
    assert.notEqual(other.text, a.text);
    assert.deepEqual(compareCommits([other.receipt], commits.slice(-1)), {
      missing: 1,
      duplicate: 0,
      unexpected: 1,
    });
  }
});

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
  assert.equal(result.clientStart, 'serial');
  assert.equal(result.authenticatedCommits, 0);
  assert.equal(result.authenticatedRequests, 0);
  assert.equal(result.rejectedRequests, 0);
  assert.deepEqual(result.results, []);
  assert.deepEqual(
    result.unattempted.map((s) => s.agents),
    [1, 1, 2, 2],
  );
  assert.equal((await stat(report)).mode & 0o077, 0);
  await assert.rejects(run(), { code: 1 });
  assert.equal(await readFile(report, 'utf8'), text);
});

test('concurrent startup must be explicitly requested for a synthetic workload', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'al-start-mode-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const report = join(root, 'result.json');
  const run = (mode, extra = {}) =>
    promisify(execFile)(process.execPath, ['experiments/reliability.mjs'], {
      env: {
        PATH: process.env.PATH,
        HOME: root,
        AGENTLANE_CLIENT_START: mode,
        AGENTLANE_TEST_EXTENSION: join(root, 'absent'),
        AGENTLANE_RELIABILITY_REPORT: report,
        ...extra,
      },
      timeout: 30000,
    });
  await assert.rejects(run('auto'), /Client start must be serial or parallel/);
  for (const invalid of ['-1', '0.25', '10001', 'NaN'])
    await assert.rejects(run('serial', { AGENTLANE_SCENARIO_GAP_MS: invalid }), /Scenario gap/);
  await assert.rejects(
    run('serial', {
      AGENTLANE_HEADED: '1',
      AGENTLANE_PHYSICAL_ACCEPTANCE: '1',
      AGENTLANE_SCENARIO_GAP_MS: '4500',
    }),
    /Scenario gap/,
  );
  await assert.rejects(
    run('serial', { AGENTLANE_ACTIVITIES: 'idle,unexpected' }),
    /Choose one or two synthetic activities/,
  );
  await assert.rejects(
    run('serial', {
      AGENTLANE_ACTIVITIES: 'idle',
      AGENTLANE_HEADED: '1',
      AGENTLANE_PHYSICAL_ACCEPTANCE: '1',
    }),
    /Activity selection is only available for synthetic workloads/,
  );
  await assert.rejects(
    run('parallel', { AGENTLANE_HEADED: '1', AGENTLANE_PHYSICAL_ACCEPTANCE: '1' }),
    /Parallel client startup is a separate synthetic treatment/,
  );
  await assert.rejects(stat(report), { code: 'ENOENT' });
  await assert.rejects(
    run('parallel', {
      AGENTLANE_ACTIVITIES: 'renderer-active,idle',
      AGENTLANE_SCENARIO_GAP_MS: '4500',
    }),
    {
      code: 1,
    },
  );
  const result = JSON.parse(await readFile(report, 'utf8'));
  assert.equal(result.clientStart, 'parallel');
  assert.equal(result.scenarioGapMs, 4500);
  assert.equal(result.failure.phase, 'setup');
  assert.equal(result.unattempted.length, 10);
  assert.deepEqual(result.unattempted.slice(0, 2), [
    { agents: 1, activity: 'renderer-active' },
    { agents: 1, activity: 'idle' },
  ]);
});
