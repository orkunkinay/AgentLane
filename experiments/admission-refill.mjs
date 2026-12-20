import { createReportOutput, gitText } from './report-output.mjs';
// Small controlled admission experiment. No browser, model or desktop activity.
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { attentionControl } from '../src/attention-control.js';
const output = createReportOutput('admission-refill');
const prepareOnly = process.argv.includes('--prepare-only');
const baseline = '473c8ac2e3b6df23bf2c408b5e3a1b320a1a47d8';
const source = resolve('src/attention-firewall.js');
const temporary = await mkdtemp(join(tmpdir(), 'al-admission-refill-'));
const result = {
  schema: 1,
  baseline,
  at: new Date().toISOString(),
  node: process.version,
  candidateSourceSha256: null,
  repetitions: 5,
  trials: [],
  limits: [
    'Injected resource supply isolates pre-dispatch scheduling, not website or physical human responsiveness.',
    'Shared host scheduling affects timer jitter. No control-latency improvement is claimed.',
    'Historical class uses current unchanged imported dependencies; the admission loop is the compared mechanism.',
  ],
};
try {
  const historical = gitText(['show', baseline + ':src/attention-firewall.js']);
  result.baselineAvailable = historical !== null;
  if (!result.baselineAvailable)
    result.limits.push(
      'Historical baseline unavailable. Candidate-only trials establish no comparative improvement.',
    );
  const sources = {
    ...(historical === null ? {} : { baseline: historical }),
    candidate: await readFile(source, 'utf8'),
  };
  const { createHash } = await import('node:crypto');
  result.candidateSourceSha256 = createHash('sha256').update(sources.candidate).digest('hex');
  const classes = {};
  for (const [label, text] of Object.entries(sources)) {
    const path = join(temporary, label + '.mjs');
    await writeFile(
      path,
      text.replace(/from '([^']+)'/g, (all, s) =>
        s.startsWith('.') ? `from '${new URL(s, pathToFileURL(source)).href}'` : all,
      ),
    );
    classes[label] = (await import(pathToFileURL(path).href)).AttentionFirewall;
  }
  result.prepared = prepareOnly;
  for (let rep = 0; rep < (prepareOnly ? 0 : 5); rep++)
    for (const label of historical === null
      ? ['candidate']
      : rep % 2
        ? ['candidate', 'baseline']
        : ['baseline', 'candidate'])
      for (const scenario of ['rate40', 'rate12', 'memory300', 'pause', 'cancel'])
        for (const callers of [1, 4]) {
          const directory = await mkdtemp(join(temporary, 'trial-'));
          const rate = scenario === 'rate12' ? 12 : 40;
          const start = performance.now();
          let controls = 0,
            maxControlGap = 0,
            lastControl = start;
          const gate = new classes[label]('workspace', {
            directory,
            free: () => (scenario === 'memory300' && performance.now() - start < 300 ? 0 : 1e9),
            policy: () => ({
              allowExpensive: true,
              unitsPerSecond: rate,
              mode: rate === 12 ? 'conserve' : 'balanced',
            }),
          });
          gate.budget = 0;
          gate.last = performance.now();
          const completed = [],
            abort = new AbortController();
          const timer = setInterval(() => {
            const now = performance.now();
            maxControlGap = Math.max(maxControlGap, now - lastControl);
            lastControl = now;
            gate.require('workspace_read');
            controls++;
          }, 5);
          const change =
            scenario === 'pause'
              ? setTimeout(() => {
                  attentionControl('pause', directory);
                  attentionControl('resume', directory);
                }, 25)
              : scenario === 'cancel'
                ? setTimeout(() => abort.abort(), 25)
                : null;
          const trials = await Promise.allSettled(
            Array.from({ length: callers }, async () => {
              await gate.admitObservation('workspace_diff', abort.signal);
              completed.push(performance.now() - start);
            }),
          );
          clearInterval(timer);
          if (change) clearTimeout(change);
          const failures = trials
            .filter((t) => t.status === 'rejected')
            .map((t) => ({
              code: t.reason.details?.code ?? t.reason.name,
              pauseReason: t.reason.details?.pauseReason ?? null,
            }));
          const expectedRefusal = ['pause', 'cancel'].includes(scenario);
          result.trials.push({
            rep,
            label,
            scenario,
            callers,
            elapsedMs: performance.now() - start,
            completed,
            failures,
            controls,
            maxControlGap,
            passed: expectedRefusal
              ? completed.length === 0 && failures.length === callers
              : completed.length === callers && failures.length === 0,
          });
          await rm(directory, { recursive: true, force: true });
        }
  output.write(result);
  console.log(
    JSON.stringify(
      { trials: result.trials.length, failed: result.trials.filter((t) => !t.passed) },
      null,
      2,
    ),
  );
  if (result.trials.some((t) => !t.passed)) process.exitCode = 1;
} finally {
  await rm(temporary, { recursive: true, force: true });
}
