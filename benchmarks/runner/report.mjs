import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { distribution, wilson, csv } from '../../experiments/benchmark/statistics.mjs';
import { validateRow, states } from './plan.mjs';
export const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export function summarize(rows, seed = 1) {
  const groups = new Map();
  for (const r of rows) {
    validateRow(r);
    const k = JSON.stringify([r.competitor, r.scenario, r.clients, r.measurementBoundary || null]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups.values()].map((rs) => {
    const counts = Object.fromEntries(
      states.map((s) => [s, rs.filter((r) => r.status === s).length]),
    );
    const pass = rs.filter((r) => r.status === 'PASS'),
      attempted = rs.filter((r) => ['PASS', 'FAIL', 'ERROR'].includes(r.status));
    const metric = (name) => {
      const a = pass.map((r) => r.metrics?.[name]).filter(Number.isFinite),
        d = distribution(a, seed);
      if (a.length < 10) d.ci95 = null;
      return { ...d, independentTrials: a.length, underpowered: a.length < 10 };
    };
    const peak = (name) => {
      const values = pass.map((r) => r.resources?.[name]).filter(Number.isFinite);
      return values.length ? Math.max(...values) : null;
    };
    return {
      competitor: rs[0].competitor,
      scenario: rs[0].scenario,
      clients: rs[0].clients,
      boundary: rs[0].measurementBoundary || null,
      planned: rs.length,
      states: counts,
      attempted: attempted.length,
      successRate: attempted.length ? pass.length / attempted.length : null,
      failureWilson95: wilson(attempted.length - pass.length, attempted.length),
      screenshot: metric('screenshotTrialMedianMs'),
      elapsed: metric('totalMs'),
      startup: metric('startupMs'),
      recovery: metric('nativeRecoveryMs'),
      resources: {
        peakSampledBrowserRssKiB: peak('peakSampledBrowserRssKiB'),
        peakSampledFrameworkRssKiB: peak('peakSampledFrameworkRssKiB'),
        sampledCpuSeconds: pass.map((r) => r.resources?.sampledCpuSeconds || null),
      },
      throughputTasksPerSecond: pass.map((r) =>
        r.metrics?.totalMs ? ((r.metrics.successfulEffects || 0) * 1000) / r.metrics.totalMs : null,
      ),
      effects: pass.reduce((s, r) => s + (r.metrics?.successfulEffects || 0), 0),
      reasons: [...new Set(rs.map((r) => r.reason || r.error?.message).filter(Boolean))],
      faultOutcomes: rs
        .filter((r) => r.fault)
        .map((r) => ({
          trial: r.trial,
          kind: r.fault.kind,
          outcome: r.fault.outcome,
          nativeRecoveryClaim: false,
          harnessRecovery: false,
        })),
      desktopNeedsReview: rs.filter((r) => r.desktopAcceptance === 'NEEDS_REVIEW').length,
    };
  });
}
export async function report(out) {
  const metadata = JSON.parse(await readFile(join(out, 'metadata.json'), 'utf8'));
  const rows = (await readFile(join(out, 'raw-results.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((s) => validateRow(JSON.parse(s)));
  const summary = summarize(rows, metadata.config.seed);
  await writeFile(join(out, 'raw-results.json'), JSON.stringify(rows, null, 2) + '\n');
  await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  await writeFile(join(out, 'summary.csv'), csv(summary));
  const method =
    'Independent trials use fresh browser/profile and framework processes. Requests within a trial are correlated: screenshot statistics aggregate one median per trial. Percentile bootstrap 1,000 seeded resamples; CI suppressed below 10 successful independent trials; P99 suppressed below 100. Failed attempts remain in state denominators; successful latency is conditional on success. No overall winner score. MCP and native SDK boundaries must not be ranked as equivalent. Internal queue/capture/encoding/transport timings are null when unobservable. Resource RSS is a sampled process sum, not precise physical memory. Focus changes require causal review; no physical-human claim. Fault-probe PASS records an observed response, not recovery; inspect the retained fault outcomes. In-process SDK costs are not represented by separate-process RSS.';
  let md =
    '# Browser infrastructure comparison\n\n' +
    method +
    '\n\n' +
    `Seed: ${metadata.config.seed}. Node ${metadata.node}. OS ${metadata.os.platform} ${metadata.os.release}. CPU ${metadata.hardware.cpu}.\n\n`;
  md +=
    '| Implementation | Scenario | Clients | Boundary | PASS / FAIL / ERROR | Other states | Independent latency n | Screenshot median ms | 95% median CI |\n| --- | --- | ---: | --- | --- | --- | ---: | ---: | --- |\n';
  for (const r of summary)
    md += `| ${r.competitor} | ${r.scenario} | ${r.clients} | ${r.boundary || 'not run'} | ${r.states.PASS} / ${r.states.FAIL} / ${r.states.ERROR} | ${Object.entries(
      r.states,
    )
      .filter(([k, v]) => v && !['PASS', 'FAIL', 'ERROR'].includes(k))
      .map(([k, v]) => k + ': ' + v)
      .join(
        ', ',
      )} | ${r.screenshot.n} | ${r.screenshot.p50?.toFixed(2) || '—'} | ${r.screenshot.ci95?.p50?.map((v) => v.toFixed(2)).join('–') || 'underpowered / unavailable'} |\n`;
  md += '\n## Failures, exclusions and incomplete coverage\n\n';
  for (const r of summary)
    for (const reason of r.reasons)
      md += `- ${r.competitor} / ${r.scenario}: ${reason.replaceAll('\n', ' ').replaceAll('|', '/')}\n`;
  md +=
    '\nModel reasoning, real accounts, default personal profiles, physical-human participation, displays/Spaces, full network/DLP isolation, every fault timing and long-duration leak certification are not established by this run. See metadata capabilities, per-trial checks and benchmark README. Native/extension specialist reports, when selected, remain separate from common-adapter timings.\n';
  await writeFile(join(out, 'comparison.md'), md);
  const capabilityTable =
    '<table><tr><th>Implementation/config</th><th>Boundary</th><th>Declared capability contract (not measurement)</th></tr>' +
    metadata.competitors
      .map(
        (c) =>
          '<tr><td>' +
          escape(c.id) +
          '<br>' +
          escape(c.configuration) +
          '</td><td>' +
          escape(c.boundary) +
          '</td><td>' +
          escape(JSON.stringify(c.capabilities)) +
          '</td></tr>',
      )
      .join('') +
    '</table>';
  const table = summary
    .map(
      (r) =>
        `<tr><td>${escape(r.competitor)}</td><td>${escape(r.scenario)}</td><td>${r.clients}</td><td>${escape(r.boundary || 'not run')}</td><td>${r.states.PASS}/${r.states.FAIL}/${r.states.ERROR}<br>Unavailable: ${r.planned - r.attempted}</td><td>${r.screenshot.n}</td><td>${r.screenshot.p50?.toFixed(2) || '—'}<br>${r.screenshot.ci95 ? '[' + r.screenshot.ci95.p50.map((v) => v.toFixed(2)).join(', ') + '] 95% CI' : 'Underpowered / unavailable'}</td><td>${escape([...r.reasons, ...(r.faultOutcomes.length ? ['Fault observations (not recovery): ' + JSON.stringify(r.faultOutcomes)] : [])].join('; '))}</td></tr>`,
    )
    .join('');
  const points = summary.filter((r) => r.scenario === 'screenshots' && r.screenshot.p50 !== null);
  const bars = [...new Set(points.map((r) => r.boundary))]
    .map((boundary) => {
      const group = points.filter((r) => r.boundary === boundary);
      const max = Math.max(1, ...group.map((r) => r.screenshot.p50));
      return (
        `<h3>${escape(boundary)}</h3><p>Independent scale within this protocol stratum.</p>` +
        group
          .map(
            (r) =>
              `<div class="barrow"><span>${escape(r.competitor)} (${r.clients})</span><div class="track"><div class="bar" style="width:${(r.screenshot.p50 / max) * 100}%"></div></div><b>${r.screenshot.p50.toFixed(1)} ms</b></div>`,
          )
          .join('')
      );
    })
    .join('');
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Browser-agent benchmark comparison</title><style>body{font:16px system-ui;max-width:1300px;margin:30px auto;padding:0 20px;color:#15202b;background:white}h1{border-bottom:3px solid #111;padding-bottom:20px}aside{background:#fff4b3;padding:20px}table{border-collapse:collapse;font-size:14px}td,th{border:1px solid #aaa;padding:9px;text-align:left;max-width:400px;overflow-wrap:anywhere}.scroll{overflow:auto}.barrow{display:grid;grid-template-columns:240px minmax(0,1fr) 100px;gap:8px;align-items:center;margin:8px 0}.barrow span{overflow-wrap:anywhere}.track{width:100%}@media(max-width:600px){.barrow{grid-template-columns:130px minmax(0,1fr) 65px}}.bar{height:20px;background:#29649b}input{padding:8px;margin:15px 0}details{margin:15px 0}pre{overflow:auto;font-size:12px}</style><h1>Browser coordination: evidence, not a winner score</h1><aside>${escape(method)}</aside><p>Environment: ${escape(metadata.hardware.cpu)}, ${escape(metadata.os.platform + ' ' + metadata.os.release)}, Node ${escape(metadata.node)}. Seed ${metadata.config.seed}.</p><h2>Screenshot trial medians</h2><p>Zero-based bar lengths; milliseconds, conditional on successful trials. Compare equivalent boundaries/configurations only. Unavailable/failed groups have no latency bars.</p>${bars || '<p>No successful screenshot comparisons.</p>'}<h2>Capabilities and pinned versions</h2><div class="scroll">${capabilityTable}</div><details open><summary>Recorded implementation manifest</summary><pre>${escape(JSON.stringify(metadata.competitors, null, 2))}</pre></details><h2>Results and failures</h2><input id="filter" placeholder="Filter implementation or scenario" aria-label="Filter results"><div class="scroll"><table><thead><tr><th>Implementation</th><th>Scenario</th><th>Clients</th><th>Boundary</th><th>Pass/fail/error</th><th>Independent n</th><th>Screenshot median ms</th><th>Reasons</th></tr></thead><tbody>${table}</tbody></table></div><details><summary>Environment and reproduction</summary><pre>${escape(JSON.stringify(metadata, null, 2))}</pre></details><p>Raw trials: <a href="raw-results.json">JSON</a> · <a href="summary.json">summary and uncertainty</a> · <a href="comparison.md">Markdown report</a></p><script>document.querySelector('#filter').oninput=e=>{for(const row of document.querySelectorAll('tbody tr'))row.hidden=!row.textContent.toLowerCase().includes(e.target.value.toLowerCase())}</script>`;
  await writeFile(join(out, 'comparison.html'), html);
  await mkdir(join(out, 'charts'), { recursive: true });
  await writeFile(join(out, 'charts/screenshot-data.json'), JSON.stringify(points, null, 2));
  return summary;
}
