#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile, appendFile, mkdtemp, rm, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir, cpus, totalmem, platform, release, arch, homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { prepare, root } from './runner/prepare.mjs';
import { plan, exclusion, validateRow, scenarios } from './runner/plan.mjs';
import { boundedWorker, safeEnv } from './runner/processes.mjs';
import { report } from './runner/report.mjs';
import { chromium } from 'playwright';
import { capabilities } from './adapters/index.mjs';
const { values: v } = parseArgs({
  options: {
    suite: { type: 'string', default: 'all' },
    competitors: { type: 'string' },
    clients: { type: 'string' },
    trials: { type: 'string' },
    seed: { type: 'string', default: '42' },
    out: { type: 'string' },
    offline: { type: 'boolean' },
    headed: { type: 'boolean' },
    observer: { type: 'string' },
    timeout: { type: 'string', default: '90000' },
    rounds: { type: 'string', default: '10' },
    scenarios: { type: 'string' },
    specialists: { type: 'boolean' },
    resume: { type: 'boolean' },
    help: { type: 'boolean' },
  },
});
if (v.help) {
  console.log(
    'npm run benchmark:all -- --competitors agentlane,playwright-mcp --clients 1,2,5,10,20 --trials 10 --seed 42\nOptions: --suite all|smoke|performance|concurrency|recovery|security|report --scenarios comma,list --offline --headed --observer /path/to/finite-observer --out DIR --resume --timeout 90000 --rounds 10 --specialists\nFirst run installs locked npm/Python competitors into ignored artifacts/benchmark-cache and Playwright Chromium. No personal Chrome connections. Full defaults: all competitors, 10 independent trials, clients 1,2,5,10,20. Smoke: 1 trial, clients 1,2, performance/authentication/concurrency. Unsupported/incomplete capabilities remain explicit rows.',
  );
  process.exit();
}
const lock = JSON.parse(await readFile(join(root, 'benchmarks/competitors.lock.json'), 'utf8'));
const csv = (s) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
const ids = v.competitors ? csv(v.competitors) : lock.competitors.map((x) => x.id);
for (const id of ids)
  if (!lock.competitors.some((c) => c.id === id)) throw Error('Unknown competitor: ' + id);
const num = (s, name, min, max) => {
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < min || n > max) throw Error(`Invalid ${name}`);
  return n;
};
const subsets = {
  all: scenarios,
  smoke: ['performance', 'authentication', 'concurrency'],
  performance: ['performance', 'screenshots'],
  concurrency: ['concurrency'],
  recovery: ['recovery', 'mutations', 'renderer-crash', 'browser-crash', 'tab-close'],
  security: ['security'],
};
const config = {
  suite: v.suite,
  competitors: ids,
  clients: csv(v.clients || (v.suite === 'smoke' ? '1,2' : '1,2,5,10,20')).map((n) =>
    num(n, 'clients', 1, 64),
  ),
  trials: num(v.trials || (v.suite === 'smoke' ? '1' : '10'), 'trials', 1, 1000),
  seed: num(v.seed, 'seed', 0, 4294967295),
  timeout: num(v.timeout, 'timeout', 1000, 600000),
  rounds: num(v.rounds, 'rounds', 1, 1000),
  headed: Boolean(v.headed),
  observer: v.observer ? resolve(v.observer) : null,
  selected: v.scenarios ? csv(v.scenarios) : subsets[v.suite],
};
if (
  v.suite !== 'report' &&
  (!config.selected || config.selected.some((s) => !scenarios.includes(s)))
)
  throw Error('Unknown suite/scenario');
const out = resolve(
  v.out || join(root, 'benchmark-results', new Date().toISOString().replace(/[:.]/g, '-')),
);
if (v.suite === 'report') {
  await report(out);
  console.log(join(out, 'comparison.html'));
  process.exit();
}
await mkdir(out, { recursive: true });
await mkdir(join(out, 'logs'), { recursive: true });
const raw = join(out, 'raw-results.jsonl');
let completed = new Set();
let resumeMetadata;
let uncertain = [];
const configIdentity = createHash('sha256').update(JSON.stringify(config)).digest('hex');
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (v.resume) {
  const saved = JSON.parse(await readFile(join(out, 'metadata.json'), 'utf8'));
  resumeMetadata = saved;
  if (
    saved.node !== process.version ||
    saved.agentlaneCommit !== sha ||
    saved.configIdentity !== configIdentity
  )
    throw Error(
      'Resume requires identical source revision/configuration; unresolved running operations are not replayed',
    );
  const previous = (await readFile(raw, 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((x) => validateRow(JSON.parse(x)));
  completed = new Set(previous.map((r) => r.id));
  const started = (await readFile(join(out, 'started.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(JSON.parse);
  uncertain = started.filter((job) => !completed.has(job.id));
} else {
  await writeFile(raw, '', { flag: 'wx' });
  await writeFile(join(out, 'started.jsonl'), '', { flag: 'wx' });
}
const sanitize = (s) =>
  String(s)
    .replaceAll(root, '<workspace>')
    .replaceAll(homedir(), '<home>')
    .replace(/\/private\/var\/folders\/[^\s"']+/g, '<temporary-path>');
const fingerprint = {};
for (const dir of ['src', 'extension', 'benchmarks', 'experiments']) {
  const walk = async (p) => {
    for (const d of await readdir(join(root, p), { withFileTypes: true })) {
      const path = join(p, d.name);
      if (d.isDirectory() && d.name !== 'node_modules') await walk(path);
      else if (d.isFile() && /\.(js|mjs|py|swift|json|txt|in)$/.test(d.name))
        fingerprint[path] = createHash('sha256')
          .update(await readFile(join(root, path)))
          .digest('hex');
    }
  };
  await walk(dir);
}
for (const name of ['package.json', 'package-lock.json'])
  fingerprint[name] = createHash('sha256')
    .update(await readFile(join(root, name)))
    .digest('hex');
if (resumeMetadata && JSON.stringify(resumeMetadata.sourceHashes) !== JSON.stringify(fingerprint))
  throw Error('Resume refused: source/dependency fingerprints changed');
for (const job of uncertain) {
  await appendFile(
    raw,
    JSON.stringify({
      ...job,
      status: 'ERROR',
      reason: 'Previous trial interrupted; outcome unknown, never automatically replayed',
    }) + '\n',
  );
  completed.add(job.id);
}
const executable = chromium.executablePath();
const browserCache = executable.slice(0, executable.lastIndexOf('/chromium-'));
if (!browserCache) throw Error('Cannot identify pinned Playwright browser cache');
let preparation;
try {
  preparation = await prepare(ids, Boolean(v.offline));
} catch (error) {
  preparation = {
    browser: {
      status: 'ERROR',
      reason: 'Shared browser prerequisite: ' + sanitize(error.message).slice(0, 800),
    },
  };
}
const metadata = {
  schema: 1,
  startedAt: new Date().toISOString(),
  agentlaneCommit: sha,
  benchmarkCommit: sha,
  sourceDirty: Boolean(
    execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8', cwd: root }).trim(),
  ),
  sourceHashes: fingerprint,
  config,
  configIdentity,
  node: process.version,
  os: { platform: platform(), release: release(), arch: arch() },
  hardware: { cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem() },
  competitors: lock.competitors
    .filter((c) => ids.includes(c.id))
    .map((c) => ({
      ...c,
      ...(c.id.startsWith('agentlane') ? { commit: sha } : {}),
      capabilities: capabilities(c.id),
    })),
  preparation,
  privacy:
    'Synthetic loopback data only; no inherited API/provider credentials, personal profiles, cookies or screenshots. Telemetry disabled for tested external runtimes.',
  runtimeEnvironmentAllowlist: [
    'PATH',
    'HOME (temporary)',
    'TMPDIR (temporary)',
    'CI=1',
    'ANONYMIZED_TELEMETRY=false',
    'BH_TELEMETRY=0',
    'CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS=1',
  ],
  methodology: {
    independentUnit: 'new browser/profile/framework processes per randomized job',
    bootstrapResamples: 1000,
    ciMinimumSuccessfulTrials: 10,
    p99MinimumTrials: 100,
    internalStageTiming: 'not observable unless explicitly provided; null',
    model: 'none',
    order: 'seeded Fisher-Yates across all implementation/scenario/count/trial jobs',
  },
};
if (!v.resume)
  await writeFile(join(out, 'metadata.json'), sanitize(JSON.stringify(metadata, null, 2)) + '\n');
const jobs = plan(config);
if (!v.resume) await writeFile(join(out, 'plan.json'), JSON.stringify(jobs, null, 2) + '\n');
let interrupted = false;
process.once('SIGINT', () => {
  interrupted = true;
});
process.once('SIGTERM', () => {
  interrupted = true;
});
try {
  for (const job of jobs) {
    if (completed.has(job.id)) continue;
    if (interrupted) break;
    await appendFile(join(out, 'started.jsonl'), JSON.stringify(job) + '\n');
    const entry = lock.competitors.find((c) => c.id === job.competitor);
    let row = exclusion(job, config, entry);
    const dependency = preparation[job.competitor] || preparation.browser;
    if (!row && dependency?.status === 'ERROR')
      row = { status: 'ERROR', reason: dependency.reason };
    if (row) row = { ...job, ...row };
    else {
      const box = await mkdtemp(join(platform() === 'darwin' ? '/tmp' : tmpdir(), 'alb3-'));
      const output = join(box, 'result.json');
      const input = join(box, 'job.json');
      try {
        await writeFile(
          input,
          JSON.stringify({ ...config, job, box, output, timeout: Math.min(config.timeout, 30000) }),
        );
        const env = safeEnv(
          box,
          config.headed
            ? {
                AGENTLANE_HEADED: '1',
                ...(config.observer ? { AGENTLANE_ACCEPTANCE_OBSERVER: config.observer } : {}),
              }
            : {},
        );
        env.PLAYWRIGHT_BROWSERS_PATH = browserCache;
        const child = await boundedWorker(
          process.execPath,
          [join(root, 'benchmarks/runner/trial.mjs'), input],
          { timeout: config.timeout, env, cwd: root },
        );
        await writeFile(
          join(out, 'logs', job.id + '.log'),
          sanitize(child.stdout + '\n' + child.stderr),
        );
        try {
          row = JSON.parse(await readFile(output, 'utf8'));
        } catch {
          const partial = await readFile(output + '.progress', 'utf8')
            .then(JSON.parse)
            .catch(() => ({}));
          row = {
            ...job,
            ...partial,
            status: 'ERROR',
            reason: child.timedOut
              ? 'Infrastructure deadline terminated only benchmark-owned processes; outcome unknown; no replay'
              : 'Trial process exited without a result',
            exitCode: child.code,
          };
        }
      } catch (e) {
        row = { ...job, status: 'ERROR', reason: e.message };
      } finally {
        await rm(box, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(
          (e) => {
            row.cleanupError = e.message;
            row.status = 'ERROR';
          },
        );
      }
    }
    row = JSON.parse(sanitize(JSON.stringify(row)));
    validateRow(row);
    await appendFile(raw, JSON.stringify(row) + '\n');
    completed.add(job.id);
    console.log(
      `${completed.size}/${jobs.length} ${job.competitor} ${job.scenario} n=${job.clients} trial=${job.trial}: ${row.status}`,
    );
  }
} finally {
  if (interrupted) {
    for (const job of jobs)
      if (!completed.has(job.id))
        await appendFile(
          raw,
          JSON.stringify({
            ...job,
            status: 'NOT_TESTED',
            reason: 'Run interrupted before trial; not executed',
          }) + '\n',
        );
  }
  await report(out);
  console.log('Reports: ' + join(out, 'comparison.html'));
}
// Reuse the existing actual-fault harnesses rather than simulating competitor internals.
if (
  (v.specialists || v.suite === 'all') &&
  !interrupted &&
  ids.some((id) => id.startsWith('agentlane'))
) {
  const specialist = [];
  const specialistBox = await mkdtemp(join(platform() === 'darwin' ? '/tmp' : tmpdir(), 'albs-'));
  for (const script of [
    'experiments/recovery.mjs',
    'experiments/lifecycle.mjs',
    'experiments/browser-boundaries.mjs',
  ]) {
    const result = await boundedWorker(process.execPath, [join(root, script)], {
      timeout: 180000,
      env: safeEnv(specialistBox, { PLAYWRIGHT_BROWSERS_PATH: browserCache }),
      cwd: root,
    });
    specialist.push({
      script,
      status: result.code === 0 ? 'PASS' : 'ERROR',
      exitCode: result.code,
      timedOut: result.timedOut,
      comparison: 'AgentLane-specific actual-fault validation, not cross-product timing',
    });
    await writeFile(
      join(out, 'logs', 'specialist-' + script.split('/').at(-1) + '.log'),
      sanitize(result.stdout + '\n' + result.stderr),
    );
  }
  await writeFile(join(out, 'specialists.json'), JSON.stringify(specialist, null, 2));
  if (specialist.some((r) => r.status === 'ERROR')) process.exitCode = 1;
  await rm(specialistBox, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
if (interrupted) process.exitCode = 130;
else {
  const rows = (await readFile(raw, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  if (rows.some((r) => ['FAIL', 'ERROR'].includes(r.status))) process.exitCode = 1;
}
