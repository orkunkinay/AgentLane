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
  const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,%cpu=,rss=']);
  return stdout
    .trim()
    .split('\n')
    .map((l) => {
      const [pid, ppid, cpu, rssKiB] = l.trim().split(/\s+/).map(Number);
      return { pid, ppid, cpu, rssKiB };
    });
}
export async function killOwnedTree(child) {
  if (child.exitCode !== null || child.signalCode) return;
  const rows = await table();
  const owned = descendants(rows, child.pid);
  for (const r of owned.reverse())
    try {
      process.kill(r.pid, 'SIGTERM');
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
  const sample = async () => {
    const rows = await table();
    const browser = new Map(descendants(rows, browserPid).map((r) => [r.pid, r]));
    const framework = new Map(
      frameworkPids()
        .flatMap((pid) => descendants(rows, pid))
        .filter((r) => !browser.has(r.pid))
        .map((r) => [r.pid, r]),
    );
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
      peakSampledBrowserRssKiB: Math.max(...samples.map((s) => s.browserRssKiB)),
      peakSampledFrameworkRssKiB: Math.max(...samples.map((s) => s.frameworkRssKiB)),
      rssGrowthKiB: samples.at(-1).browserRssKiB - samples[0].browserRssKiB,
      method:
        '250ms sampled sum of unique process RSS; shared pages can be counted twice. Not peak physical memory. CPU is lifetime-average %, not interval CPU. Framework PIDs exclude browser tree; harness excluded.',
    };
  };
}
