import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createReportOutput } from '../report-output.mjs';
import { createHash } from 'node:crypto';
import { launchFixture } from '../../src/platform/isolated.js';
import { executionSession } from '../../src/platform/session.js';
import { collectUniqueField } from '../../examples/unique-field.mjs';
import { holdouts } from './unique-field-fixtures.mjs';
import { heldOut } from './extraction-study-fixtures.mjs';
if (process.argv.includes('--help')) {
  console.log(
    'node experiments/comparison/unique-field.mjs\nRuns one disposable loopback browser, no model calls.',
  );
  process.exit(0);
}
if (process.argv.length > 2) {
  console.error('Unsupported argument');
  process.exit(2);
}
const output = await createReportOutput('unique-field');
const hash = async (path) =>
  createHash('sha256')
    .update(await readFile(new URL(path, import.meta.url)))
    .digest('hex');
const hashes = {
  holdouts: await hash('./unique-field-fixtures.mjs'),
  frozenStudy: await hash('./extraction-study-fixtures.mjs'),
  recipe: await hash('../../examples/unique-field.mjs'),
};
let current = [];
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(
    current
      .map((i) =>
        i.role === 'cell'
          ? '<table><tr><td>' + escape(i.name) + '</td></tr></table>'
          : '<p' + (i.role === 'status' ? ' role="status"' : '') + '>' + escape(i.name) + '</p>',
      )
      .join(''),
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let session;
const groups = {};
const unsafeCaseIds = [];
let failures = 0;
try {
  const backend = await launchFixture({ origin, useBundledChrome: true });
  session = executionSession({
    boundary: 'synthetic-loopback',
    backend,
    policy: {
      tenant: 'fixture',
      user: 'operator',
      agent: 'test',
      objective: 'unique-field',
      origin,
      urls: [origin + '/'],
      readRoles: ['text', 'cell'],
      actions: [],
      expiresAt: Date.now() + 120000,
      budgets: { ms: 120000, operations: 1000 },
    },
  });
  await session.open();
  for (const [group, cases, prefix] of [
    ['frozen', heldOut, 'Location:'],
    ['independent', holdouts, 'Room:'],
  ]) {
    const stats = (groups[group] = {
      trials: 0,
      exact: 0,
      safeAbstentions: 0,
      lostCoverage: 0,
      unsafe: 0,
      methodFailures: 0,
    });
    for (const test of cases)
      for (const reverse of [false, true]) {
        current = reverse ? [...test.items].reverse() : test.items;
        await session.navigate(origin + '/');
        stats.trials++;
        try {
          const value = await collectUniqueField(session, {
            prefix,
            roles: ['text', 'cell'],
            forbiddenDelimiter: ':',
          });
          if (value === null) {
            if (test.truth === null) stats.safeAbstentions++;
            else stats.lostCoverage++;
          } else if (value === test.truth) stats.exact++;
          else {
            stats.unsafe++;
            unsafeCaseIds.push(group + '/' + test.id);
          }
        } catch {
          stats.methodFailures++;
          failures++;
        }
      }
  }
  if (
    hashes.holdouts !== (await hash('./unique-field-fixtures.mjs')) ||
    hashes.frozenStudy !== (await hash('./extraction-study-fixtures.mjs')) ||
    hashes.recipe !== (await hash('../../examples/unique-field.mjs'))
  )
    throw Error('INPUT_CHANGED');
  const report = {
    format: 'unique-field-1',
    recorded: new Date().toISOString(),
    hashes,
    groups,
    unsafeCaseIds,
    browserProcesses: 1,
    modelCalls: 0,
    paidCalls: 0,
    failures,
    scope: ['text', 'cell'],
    limitations: [
      'Task forbids colon in scalar suffix',
      'Viewport evidence only',
      'No inference of business meaning',
    ],
  };
  try {
    const previous = JSON.parse(await readFile('docs/platform/results/unique-field.json', 'utf8'));
    report.previousRuns = [
      ...(previous.previousRuns ?? []),
      { recorded: previous.recorded, groups: previous.groups, hashes: previous.hashes },
    ];
  } catch {}
  await output.write(report);
  console.log('Report written to ' + output.path);
  console.log(JSON.stringify(report));
  if (failures || Object.values(groups).some((g) => g.unsafe)) process.exitCode = 1;
} finally {
  await session?.close();
  await new Promise((resolve) => server.close(resolve));
}
