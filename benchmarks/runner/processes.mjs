import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { descendants } from '../../experiments/benchmark/resources.mjs';
const exec = promisify(execFile);
export function safeEnv(home, extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: home,
    CI: '1',
    LANG: 'en_US.UTF-8',
    CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1',
    ANONYMIZED_TELEMETRY: 'false',
    BH_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
    ...extra,
  };
}
export async function table() {
  const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,%cpu=,rss=,time=']);
  return stdout
    .trim()
    .split('\n')
    .map((l) => {
      const fields = l.trim().split(/\s+/);
      const [pid, ppid, cpu, rssKiB] = fields.slice(0, 4).map(Number);
      const clock = fields[4].split(':').map(Number);
      let cpuSeconds = 0;
      for (const n of clock) cpuSeconds = cpuSeconds * 60 + n;
      return { pid, ppid, cpu, rssKiB, cpuSeconds };
    });
}
export async function killOwnedTree(child) {
  if (child.exitCode !== null || child.signalCode) return;
  const rows = await table();
  const owned = descendants(rows, child.pid);
  for (const r of owned.reverse())
    try {
      process.kill(r.pid, 'SIGKILL');
    } catch {}
}
export async function boundedWorker(command, args, { timeout, env, cwd }) {
  const child = spawn(command, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '',
    stderr = '',
    timedOut = false;
  child.stdout.on('data', (b) => {
    if (stdout.length < 1000000) stdout += b;
  });
  child.stderr.on('data', (b) => {
    if (stderr.length < 1000000) stderr += b;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    killOwnedTree(child).catch(() => child.kill('SIGTERM'));
  }, timeout);
  const escalation = setTimeout(() => {
    if (timedOut) killOwnedTree(child).finally(() => child.kill('SIGKILL'));
  }, timeout + 3000);
  try {
    const exit = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    return { ...exit, stdout, stderr, timedOut };
  } finally {
    clearTimeout(timer);
    clearTimeout(escalation);
  }
}
export async function sampler(browserPid, frameworkPids) {
  let samples = [],
    pending = Promise.resolve();
  const cpuHistory = new Map();
  let first = true;
  const sample = async () => {
    const rows = await table();
    const browser = new Map(descendants(rows, browserPid).map((r) => [r.pid, r]));
    const framework = new Map(
      frameworkPids()
        .flatMap((pid) => descendants(rows, pid))
        .filter((r) => !browser.has(r.pid))
        .map((r) => [r.pid, r]),
    );
    for (const [group, rs] of [
      ['browser', browser],
      ['framework', framework],
    ])
      for (const r of rs.values()) {
        let entry = cpuHistory.get(r.pid);
        if (!entry) {
          entry = { group, start: first ? r.cpuSeconds : 0, last: r.cpuSeconds };
          cpuHistory.set(r.pid, entry);
        }
        entry.last = Math.max(entry.last, r.cpuSeconds);
      }
    first = false;
    samples.push({
      browserRssKiB: [...browser.values()].reduce((s, r) => s + r.rssKiB, 0),
      frameworkRssKiB: [...framework.values()].reduce((s, r) => s + r.rssKiB, 0),
      browserProcesses: browser.size,
      frameworkProcesses: framework.size,
      lifetimeCpuPercent: [...browser.values(), ...framework.values()].reduce(
        (s, r) => s + r.cpu,
        0,
      ),
    });
  };
  await sample();
  const timer = setInterval(() => {
    pending = pending.then(sample).catch(() => {});
  }, 250);
  return async () => {
    clearInterval(timer);
    await pending;
    await sample();
    return {
      samples,
      sampledCpuSeconds: Object.fromEntries(
        ['browser', 'framework'].map((group) => [
          group,
          [...cpuHistory.values()]
            .filter((r) => r.group === group)
            .reduce((s, r) => s + r.last - r.start, 0),
        ]),
      ),
      cpuTimeCaveat:
        'Accumulated process CPU time between samples. Short-lived/unobserved processes may be missed; excludes startup before sampling, interval wall utilization is not inferred.',
      fileDescriptors: null,
      debuggingSessions: null,
      resourceCoverage:
        'FDs and live debugger-session counts not measured; repeated tasks provide sampled RSS growth, not long-duration leak certification.',
      peakSampledBrowserRssKiB: Math.max(...samples.map((s) => s.browserRssKiB)),
      peakSampledFrameworkRssKiB: Math.max(...samples.map((s) => s.frameworkRssKiB)),
      rssGrowthKiB: samples.at(-1).browserRssKiB - samples[0].browserRssKiB,
      method:
        '250ms sampled sum of unique process RSS; shared pages can be counted twice. Not peak physical memory. CPU is lifetime-average %, not interval CPU. Framework PIDs exclude browser tree; harness excluded. In-process SDK cost (Stagehand) resides in the excluded worker, so zero separate-process RSS is not zero overhead.',
    };
  };
}
