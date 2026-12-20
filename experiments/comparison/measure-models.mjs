// Only metadata for descendants of this disposable benchmark child is sampled.
import { spawn, execFileSync } from 'node:child_process';
import { writeFile, readFile } from 'node:fs/promises';
const child = spawn(process.execPath, ['experiments/comparison/measured-models.mjs'], {
  stdio: ['ignore', 'inherit', 'inherit'],
});
const samples = [];
let sampling = false;
const timer = setInterval(() => {
  if (sampling) return;
  sampling = true;
  try {
    const pairs = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .map((l) => l.trim().split(/\s+/).map(Number));
    const owned = new Set([child.pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid, ppid] of pairs)
        if (owned.has(ppid) && !owned.has(pid)) {
          owned.add(pid);
          changed = true;
        }
    }
    const ids = [...owned];
    if (!ids.length) return;
    const lines = execFileSync('ps', ['-p', ids.join(','), '-o', 'pid=,rss=,pcpu=,comm='], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    let rss = 0,
      cpu = 0,
      browserRss = 0,
      browserCpu = 0,
      browserProcesses = 0;
    for (const line of lines) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/);
      if (!m) continue;
      rss += Number(m[2]);
      cpu += Number(m[3]);
      if (/Chrome|Chromium|chrome/i.test(m[4])) {
        browserRss += Number(m[2]);
        browserCpu += Number(m[3]);
        browserProcesses++;
      }
    }
    samples.push({
      elapsedMs: Date.now() - started,
      rssKiB: rss,
      cpuPercent: cpu,
      browserRssKiB: browserRss,
      browserCpuPercent: browserCpu,
      browserProcesses,
    });
  } catch {
  } finally {
    sampling = false;
  }
}, 1000);
const started = Date.now();
const code = await new Promise((r) => child.once('exit', r));
clearInterval(timer);
const report = JSON.parse(await readFile('docs/platform/results/model-comparison.json', 'utf8'));
report.processMetrics = {
  scope: 'dedicated benchmark child descendants only; no commands retained',
  intervalMs: 1000,
  cpuMeaning: 'ps lifetime average percent summed, not instantaneous utilization',
  samples,
  peakBrowserRssKiB: Math.max(0, ...samples.map((s) => s.browserRssKiB)),
  peakDedicatedRssKiB: Math.max(0, ...samples.map((s) => s.rssKiB)),
  samplingErrorsNotFatal: true,
};
await writeFile(
  'docs/platform/results/model-comparison.json',
  JSON.stringify(report, null, 2) + '\n',
);
process.exitCode = code ?? 1;
