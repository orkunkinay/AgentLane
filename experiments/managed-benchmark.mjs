import { parseArgs } from 'node:util';
import { cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ExecutionQueue } from '../src/execution-queue.js';
import { managedBackend } from '../src/managed-backend.js';
import { configSchema, execution } from '../src/managed-config.js';
import { superviseManaged } from '../src/managed-supervision.js';
import { AttentionFirewall } from '../src/attention-firewall.js';
import { sampleResources } from './benchmark/resources.mjs';

const { values: v } = parseArgs({
  options: {
    out: { type: 'string' },
    trials: { type: 'string', default: '2' },
    size: { type: 'string', default: '16' },
    parallel: { type: 'string' },
    linux: { type: 'string' },
    browser: { type: 'boolean' },
    headed: { type: 'boolean' },
    modes: { type: 'string' },
    timeout: { type: 'string', default: '60000' },
    seed: { type: 'string', default: '1223' },
    mix: { type: 'string' },
    settle: { type: 'boolean' },
  },
});
if (!v.out) throw Error('Supply --out NEW-REPORT.json.');
const trials = Number(v.trials),
  size = Number(v.size),
  deadline = Number(v.timeout);
if (
  !Number.isInteger(size) ||
  size < 2 ||
  size > 500 ||
  !Number.isInteger(trials) ||
  trials < 1 ||
  trials > 30 ||
  !Number.isFinite(deadline) ||
  deadline <= 0
)
  throw Error('Invalid trial size or deadline.');
const startSeed = Number(v.seed);
const mixes = v.browser ? ['shared-browser'] : (v.mix?.split(',') ?? ['mixed', 'wave']);
if (
  !Number.isSafeInteger(startSeed) ||
  mixes.some((mix) => !['shared-browser', 'mixed', 'wave'].includes(mix))
)
  throw Error('Invalid workload mix or seed.');
const linux = v.linux && JSON.parse(readFileSync(v.linux, 'utf8'));
const modes =
  v.modes?.split(',') ??
  (v.browser
    ? ['sequential', 'guarded-4', 'adaptive']
    : [
        'sequential',
        'fixed-2',
        'fixed-4',
        'fixed-8',
        'guarded-4',
        'adaptive',
        'adaptive-additive',
        'warm',
        ...(v.parallel ? ['gnu-4'] : []),
      ]);
if (
  modes.some(
    (m) =>
      !['sequential', 'adaptive', 'adaptive-additive', 'warm'].includes(m) &&
      !/^(fixed|guarded|gnu)-[1-8]$/.test(m),
  )
)
  throw Error('Unknown benchmark mode.');
const digest = (s) => createHash('sha256').update(s).digest('hex');
const worker = resolve('experiments/managed-benchmark-task.mjs');
const observations = [];
const metadata = {
  platform: platform(),
  release: release(),
  node: process.version,
  cores: cpus().length,
  memory: totalmem(),
  trials,
  size,
  linux,
  modes,
  mixes,
  startSeed,
  settle: v.settle ?? false,
  browser: v.browser ?? false,
  headed: v.headed ?? false,
};
const root = mkdtempSync(join(tmpdir(), 'al-managed-bench-'));
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
writeFileSync(v.out, JSON.stringify({ metadata, observations }) + '\n', {
  flag: 'wx',
  mode: 0o600,
});
let rig,
  server,
  ledger = new Map(),
  resultBroken = false;

function seeded(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
function tasks(mix, seed, directory) {
  const random = seeded(seed);
  return Array.from({ length: size }, (_, i) => {
    const token = 'case-' + i;
    const long = i % 7 === 0;
    const input = v.browser
      ? [worker, 'browser', rig.bridgeState, new URL('/task/' + token, rig.origin).href]
      : [
          worker,
          'synthetic',
          directory,
          token,
          String(20 + Math.floor(random() * 160)),
          String((long ? 430 : 90) + Math.floor(random() * 320)),
          String(mix === 'wave' && i >= size / 3 && i < size * 0.8 ? 84 : 8),
          String(mix === 'wave' && i < size / 3 ? 110 : 30 + Math.floor(random() * 70)),
        ];
    return {
      id: randomUUID(),
      profile: 'node',
      input,
      stdoutSha256: digest(v.browser ? 'observed' : token),
    };
  });
}
async function browserFixture() {
  const { createRig } = await import('./benchmark/rig.mjs');
  server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/seed')
      res.setHeader('Set-Cookie', 'test_session=ok; HttpOnly; SameSite=Lax; Path=/');
    if (
      path.startsWith('/seen/') &&
      req.method === 'POST' &&
      req.headers.cookie?.includes('test_session=ok')
    ) {
      const token = path.slice(6);
      ledger.set(token, (ledger.get(token) ?? 0) + 1);
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(
      `<!doctype html><title>Managed browser fixture</title><button style="position:absolute;left:50px;top:60px;width:100px;height:40px" onclick="fetch('/seen/'+location.pathname.split('/').at(-1),{method:'POST'})">Verify</button>`,
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return createRig('http://127.0.0.1:' + server.address().port, {
    backend: 'agentlane',
    headed: v.headed,
    timeout: 15000,
  });
}
async function trial(mode, mix, seed, index) {
  const queuePath = join(root, 'queue-' + index);
  const config = configSchema.parse({
    profiles: {
      node: {
        command: process.execPath,
        cwd: root,
        cancelGraceMs: 1500,
        ...(v.browser ? { resources: ['chrome'] } : {}),
      },
    },
    resources: v.browser ? { chrome: 3 } : {},
    linux,
    admission: {
      max: mode === 'sequential' ? 1 : Number(/-(\d+)$/.exec(mode)?.[1] ?? 8),
      mode: /^(adaptive|warm)/.test(mode) ? 'adaptive' : 'fixed',
      decrease: mode === 'adaptive-additive' ? 'additive' : 'multiplicative',
      warmStart: mode === 'warm',
      windowMs: 400,
      launchIntervalMs: 60,
      reserveBytes: 64 * 1024 ** 2,
    },
  });
  const queue = new ExecutionQueue(queuePath, 'benchmark', 'fixture', true, 'managed');
  const backend = mode.startsWith('gnu-') ? null : await managedBackend(queue, config);
  const actual = backend?.observe;
  let latest;
  if (backend)
    backend.observe = () => {
      latest = actual();
      // A deliberately unguarded synthetic control. Linux OS limits remain active.
      return mode.startsWith('fixed-') || mode === 'sequential'
        ? { ...latest, high: false, critical: false, available: Infinity, oom: undefined }
        : latest;
    };
  const run = async (tasks, training = false) => {
    if (v.settle && actual) {
      const until = performance.now() + 90000;
      let healthy = 0;
      while (healthy < 4 && performance.now() < until) {
        const sample = actual();
        healthy =
          sample.high || sample.critical || sample.available <= config.admission.reserveBytes
            ? 0
            : healthy + 1;
        await delay(500);
      }
      if (healthy < 4) throw Error('Resource pressure did not settle before this trial.');
    }
    ledger = new Map();
    const samples = [],
      resources = [],
      summary = new Map();
    const drain = sampleResources(
      { browserPid: rig?.browserPid, mcpPid: process.pid },
      (row) => resources.push(row),
      500,
    );
    let stop = false,
      done;
    const start = performance.now();
    try {
      if (backend) {
        queue.submitBatch(
          tasks.map(({ id, ...task }) => ({
            id,
            script: JSON.stringify(task),
            resources: v.browser ? ['chrome'] : [],
          })),
        );
        done = superviseManaged(
          queue,
          new AttentionFirewall('terminal', { directory: root }),
          { backend, config, execute: (job) => execution(JSON.parse(job.script), config) },
          () => stop,
        );
        let error;
        done.catch((e) => {
          error = e;
        });
        while (performance.now() - start < deadline) {
          if (error) throw error;
          const sample = queue.admission().sample;
          const counts = queue.counts();
          samples.push({
            t: Math.round(performance.now() - start),
            active: queue.activeAttempts().length,
            target: sample?.target,
            pressure: sample?.pressure,
            actual: latest,
          });
          if (!counts.queued && !counts.running && !counts.cancelling) break;
          await delay(100);
        }
        for (const { id } of tasks) summary.set(id, queue.status(id));
      } else {
        const out = join(root, 'gnu-' + index + '.jobs');
        const args = tasks
          .map((task) => [process.execPath, ...task.input].map(quote).join(' '))
          .join('\n');
        writeFileSync(out, args, { mode: 0o600 });
        const child = spawn(
          v.parallel,
          ['--will-cite', '--jobs', String(config.admission.max), '::::', out],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        let output = '';
        child.stdout.on('data', (b) => {
          output += b;
        });
        child.stderr.resume();
        const timeout = setTimeout(() => child.kill('SIGTERM'), deadline);
        try {
          const [code] = await once(child, 'close');
          for (const task of tasks) {
            const token = task.input[3];
            summary.set(task.id, {
              state:
                code === 0 &&
                (output.match(/case-\d+/g) ?? []).filter((word) => word === token).length === 1
                  ? 'completed'
                  : 'failed',
              result: { verified: code === 0 && digest(token) === task.stdoutSha256 },
            });
          }
        } finally {
          clearTimeout(timeout);
        }
      }
      const elapsedMs = Math.round(performance.now() - start);
      if (v.browser) await delay(250);
      const results = tasks.map(({ id }, i) => {
        const { state, result } = summary.get(id);
        return {
          state,
          verified:
            state === 'completed' &&
            result?.verified === true &&
            (!v.browser || ledger.get('case-' + i) === 1),
          code: result?.code,
          elapsedMs: result?.elapsedMs,
          usage: result?.usage,
          reason: result?.reason,
          fixtureEffects: v.browser ? (ledger.get('case-' + i) ?? 0) : undefined,
        };
      });
      if (queue.activeAttempts().length) {
        queue.pauseAdmissions(true);
        for (const attempt of queue.activeAttempts()) {
          try {
            queue.control(attempt.id, 'cancel');
          } catch (error) {
            if (['running', 'cancelling'].includes(queue.status(attempt.id).state)) throw error;
          }
        }
        const stopDeadline = performance.now() + 12000;
        while (queue.activeAttempts().length && performance.now() < stopDeadline) await delay(100);
        queue.pauseAdmissions(false);
      }
      return {
        unresolvedCleanup: queue.activeAttempts().length,
        mode,
        mix,
        seed,
        training,
        elapsedMs,
        verified: results.filter((r) => r.verified).length,
        results,
        samples,
        resources,
        history: queue.admission().history,
      };
    } finally {
      stop = true;
      await done;
      await drain();
    }
  };
  try {
    if (mode === 'warm') observations.push(await run(tasks('calibration', 771, root), true));
    return await run(tasks(mix, seed, root));
  } finally {
    queue.close();
  }
}
try {
  if (v.browser) rig = await browserFixture();
  for (const mix of mixes) {
    for (let i = 0; i < trials; i++) {
      for (const mode of [...modes.slice(i % modes.length), ...modes.slice(0, i % modes.length)]) {
        const row = await trial(mode, mix, startSeed + i, observations.length);
        observations.push(row);
        console.log(mode, mix, row.elapsedMs, row.verified + '/' + size);
        resultBroken ||= row.verified !== size;
        writeFileSync(v.out, JSON.stringify({ metadata, observations }, null, 2) + '\n', {
          mode: 0o600,
        });
        if (row.unresolvedCleanup)
          throw Error('Outstanding fixture attempts. Stopped further trials.');
      }
    }
  }
} finally {
  await rig?.close();
  if (server?.listening) await new Promise((r) => server.close(r));
  if (!resultBroken) rmSync(root, { recursive: true, force: true });
  else console.error('Retained fixture queue for inspection:', root);
}
