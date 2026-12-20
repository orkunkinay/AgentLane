import { createReportOutput, gitText } from './report-output.mjs';
// Run only while the coordinator has reserved the machine for measurements.
// Every profile, native registration and workload is disposable.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir, loadavg, freemem, cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRig } from './benchmark/rig.mjs';

const output = createReportOutput('attention-latency');
const baseline = '853520d';
const root = resolve('.');
const prepareOnly = process.argv.includes('--prepare-only');
const repeats = 3,
  owners = 3,
  rounds = 3,
  idleMs = 2000;
const temporary = await mkdtemp(join(tmpdir(), 'al-attention-'));
const baselineRoot = join(temporary, 'baseline');
const ledger = new Map();
const results = {
  schema: 1,
  baselineReference: baseline,
  baseline: gitText(['rev-parse', baseline]),
  candidate: gitText(['rev-parse', 'HEAD']),
  candidateDirty: null,
  at: new Date().toISOString(),
  configuration: { repeats, owners, rounds, idleMs, headless: true },
  trials: [],
  physicalInput: null,
  clipboard: null,
  applicationFocus: null,
  contamination: {
    externalHostActivity: 'uncontrolled and unknown',
    concurrentActivity: 'Uncontrolled. Record concurrent activity separately for this run.',
    coordinatorExclusiveWindow: 'required by operator',
  },
  limitations: [
    'Finite synthetic activity, no physical user acceptance.',
    'Host load average is not attributable to this browser. Chrome CPU snapshots omit processes that exited between snapshots.',
    'Idle and pressure durations differ. Compare distributions, not sample counts.',
    'Sequential opens precede pressure. Fresh profiles include cold telemetry differences.',
  ],
};
results.baselineAvailable = results.baseline !== null;
if (!results.baselineAvailable)
  results.limitations.push(
    'Historical baseline unavailable. Candidate-only trials establish no comparative improvement.',
  );
results.candidateDirty = results.candidate ? !!gitText(['status', '--porcelain']) : null;
function summary(values) {
  const a = values.slice().sort((x, y) => x - y);
  return {
    n: a.length,
    median: a[Math.floor(a.length * 0.5)] ?? null,
    p95: a[Math.min(a.length - 1, Math.floor(a.length * 0.95))] ?? null,
    max: a.at(-1) ?? null,
  };
}
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://fixture').pathname;
  if (req.method === 'POST') {
    ledger.set(path, (ledger.get(path) ?? 0) + 1);
    return res.end('ok');
  }
  res.setHeader('Content-Type', 'text/html');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    `<button style="position:absolute;left:30px;top:30px;width:150px;height:50px">Mark</button><input aria-label="Human draft" style="position:absolute;top:160px"><p role="status" style="position:absolute;top:100px">Ready</p><script>let effects=0;document.querySelector('button').onclick=async()=>{await fetch(location.pathname,{method:'POST'});document.querySelector('[role=status]').textContent='Done '+(++effects)};</script>`,
  );
});
let rig;
try {
  if (results.baselineAvailable) {
    await mkdir(baselineRoot);
    const archive = join(temporary, 'baseline.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', archive, baseline], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    execFileSync('tar', ['-xf', archive, '-C', baselineRoot]);
    await symlink(join(root, 'node_modules'), join(baselineRoot, 'node_modules'), 'dir');
  }
  if (prepareOnly) {
    results.prepared = true;
    console.log(
      JSON.stringify({
        prepared: true,
        baseline: results.baseline,
        configuration: results.configuration,
      }),
    );
  } else {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const order = results.baselineAvailable
      ? ['baseline', 'candidate', 'candidate', 'baseline', 'baseline', 'candidate']
      : Array(repeats).fill('candidate');
    for (const [index, label] of order.entries()) {
      const sourceRoot = label === 'baseline' ? baselineRoot : root;
      const clients = [];
      const trial = {
        index,
        label,
        failures: [],
        effects: [],
        hostBefore: { load: loadavg(), freeBytes: freemem() },
        wall: [],
        timer: [],
        dom: [],
      };
      const cpuBefore = process.cpuUsage(),
        start = performance.now();
      try {
        rig = await createRig(origin, {
          backend: 'agentlane',
          skipOpen: true,
          timeout: 15000,
          sourceRoot,
        });
        results.browser = rig.metadata.browserVersion.product;
        const popup = rig.human2;
        await popup.goto(new URL('setup.html', rig.worker.url()).href);
        await popup.locator('#origins').fill(origin);
        await popup.locator('#consent').check();
        await popup.locator('#prepare').click();
        await popup.locator('#access-consent').waitFor({ state: 'hidden' });
        for (let i = 0; i < owners; i++) {
          const protocol = new Client({ name: 'attention-fixture', version: '1' });
          await protocol.connect(
            new StdioClientTransport({
              command: process.execPath,
              args: [join(sourceRoot, 'src/mcp.js')],
              env: { ...process.env, AGENTLANE_STATE_DIR: rig.bridgeState },
              stderr: 'pipe',
            }),
          );
          const call = async (name, args = {}) => {
            const r = await protocol.callTool(
              { name: 'lane_' + name, arguments: args },
              undefined,
              { timeout: 15000 },
            );
            if (r.isError)
              throw Object.assign(Error('refused'), { code: r.structuredContent?.code });
            return r.structuredContent ?? JSON.parse(r.content.at(-1).text);
          };
          const path = '/agent-' + index + '-' + i;
          clients.push({ protocol, call, path });
          await call('open', { url: origin + path });
        }
        await rig.worker.evaluate(async (origin) => {
          const human = (await chrome.tabs.query({})).find((t) => t.url === origin + '/seed');
          await chrome.tabs.update(human.id, { active: true });
          globalThis.attentionActivations = 0;
          chrome.tabs.onActivated.addListener(() => globalThis.attentionActivations++);
        }, origin);
        const cdp = await rig.context.browser().newBrowserCDPSession();
        const cpu = async () =>
          (await cdp.send('SystemInfo.getProcessInfo')).processInfo.map((p) => ({
            id: p.id,
            type: p.type,
            cpuTime: p.cpuTime,
          }));
        await rig.human.evaluate(() => {
          globalThis.attention = { phase: 'idle', timer: [], dom: [] };
          let expected = performance.now() + 20;
          globalThis.attentionTimer = setInterval(() => {
            const now = performance.now();
            const phase = globalThis.attention.phase;
            globalThis.attention.timer.push({ phase, ms: Math.max(0, now - expected) });
            expected = now + 20;
            const at = performance.now();
            document.querySelector('input').value = 'timer draft';
            document.querySelector('input').getBoundingClientRect();
            globalThis.attention.dom.push({ phase, ms: performance.now() - at });
          }, 20);
        });
        let stop = false;
        const human = (async () => {
          let n = 0;
          while (!stop) {
            const phase = await rig.human.evaluate(() => globalThis.attention.phase);
            const at = performance.now();
            await rig.human.locator('input').fill('human draft ' + n++);
            trial.wall.push({ phase, ms: performance.now() - at });
            await new Promise((r) => setTimeout(r, 30));
          }
        })();
        try {
          await new Promise((r) => setTimeout(r, idleMs));
          trial.chromeCpuBefore = await cpu();
          await rig.human.evaluate(() => {
            globalThis.attention.phase = 'pressure';
          });
          const pressureStart = performance.now();
          await Promise.all(
            clients.map(async (c) => {
              for (let round = 0; round < rounds; round++) {
                try {
                  const shot = await c.call('screenshot');
                  await c.call('click', { frame: shot.frame, x: 105, y: 55 });
                  const page = rig.context.pages().find((p) => p.url() === origin + c.path);
                  await page.getByText('Done ' + (round + 1), { exact: true }).waitFor();
                } catch (e) {
                  trial.failures.push({
                    owner: c.path.split('-').at(-1),
                    round,
                    code: e.code ?? e.message,
                  });
                  break;
                }
              }
            }),
          );
          trial.pressureMs = performance.now() - pressureStart;
          trial.chromeCpuAfter = await cpu();
        } finally {
          stop = true;
          await human;
        }
        Object.assign(
          trial,
          await rig.human.evaluate(() => {
            clearInterval(globalThis.attentionTimer);
            return { timer: globalThis.attention.timer, dom: globalThis.attention.dom };
          }),
        );
        trial.activations = await rig.worker.evaluate(() => globalThis.attentionActivations);
        trial.effects = clients.map((c) => ledger.get(c.path) ?? 0);
        trial.chromeCpuSeconds = trial.chromeCpuAfter.reduce((sum, p) => {
          const before = trial.chromeCpuBefore.find((b) => b.id === p.id);
          return sum + (before ? Math.max(0, p.cpuTime - before.cpuTime) : 0);
        }, 0);
        trial.chromeProcessChurn = trial.chromeCpuAfter.some(
          (p) => !trial.chromeCpuBefore.some((b) => b.id === p.id),
        );
        trial.distributions = Object.fromEntries(
          ['wall', 'timer', 'dom'].map((kind) => [
            kind,
            Object.fromEntries(
              ['idle', 'pressure'].map((phase) => [
                phase,
                summary(trial[kind].filter((r) => r.phase === phase).map((r) => r.ms)),
              ]),
            ),
          ]),
        );
      } catch (e) {
        trial.failures.push({ stage: 'trial', code: e.code ?? e.message });
      } finally {
        await Promise.allSettled(
          clients.map(async (c) => {
            await c.call('close').catch(() => {});
            await c.protocol.close();
          }),
        );
        await rig?.close();
        rig = undefined;
        trial.elapsedMs = performance.now() - start;
        trial.harnessCpu = process.cpuUsage(cpuBefore);
        trial.hostAfter = { load: loadavg(), freeBytes: freemem() };
        results.trials.push(trial);
        console.error('Finished', label, index, 'failures', trial.failures.length);
      }
    }
    results.host = {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      logicalCpus: cpus().length,
    };
    output.write(results);
    if (
      results.trials.some(
        (t) => t.failures.length || t.activations || t.effects.some((n) => n !== rounds),
      )
    )
      process.exitCode = 1;
    console.log(
      JSON.stringify(
        results.trials.map((t) => ({
          label: t.label,
          index: t.index,
          effects: t.effects,
          distributions: t.distributions,
          failures: t.failures,
        })),
        null,
        2,
      ),
    );
  }
} finally {
  await rig?.close();
  if (server.listening) await new Promise((r) => server.close(r));
  await rm(temporary, { recursive: true, force: true });
  output.write(results);
}
