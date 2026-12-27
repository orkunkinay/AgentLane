// Opt-in, headless, disposable multi-client regressions. Never attach to a running browser.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveMembers } from '../scripts/archive-reader.mjs';
import { extensionFiles } from '../scripts/extension-files.mjs';
import { regularReleaseFile, reviewedReleasePaths } from '../scripts/release-artifacts.mjs';

const groups = {
  authority: [
    'emergency-stop',
    'browser-stop-restart',
    'browser-access-storage',
    'browser-access-storage --restrict',
    'browser-access-storage --interrupt',
    'browser-access-storage --restrict --interrupt',
    'settings-authority',
    'browser-window-lookup --input',
    'browser-window-lookup --setup',
    'browser-tab-move',
    'browser-restart-move',
    'browser-restart-move --lookup-failure',
    'browser-restart-move --interrupted-recovery',
    'browser-restart-move --checkpoint-failure',
    'browser-setup-cross-view --require-convergence --stale-actions',
    'browser-setup-async-authority --require-current-authority',
    'browser-setup-refresh-order --require-ordered --parallel-control',
    'browser-setup-refresh-order --require-ordered --stale-error',
    'browser-setup-refresh-order --require-ordered --restart',
    'browser-adoption-access --require-preserved-access --restart',
    'browser-precommit-frame --require-refusal',
    'browser-precommit-frame --require-refusal --iframe',
    'browser-click-witness --guarded --faults --early-takeover',
    'browser-click-witness --guarded --visual-limits',
    'browser-pause-fence',
    'browser-open-takeover',
    'browser-open-takeover --stop',
    'browser-open-takeover --restart',
    'browser-open-takeover --focus',
    'browser-preparation-takeover',
    'browser-preparation-takeover --changed-page',
    'browser-preparation-takeover --cleanup',
    'browser-creation-return --return',
    'browser-creation-return --draft',
    'browser-creation-return --select',
    'browser-creation-return --draft --rules',
    'browser-creation-return --active --rules',
    'browser-creation-return --select --rules',
    'browser-creation-return --select --guarded',
    'browser-close-unknown --restart',
    'browser-close-unknown --stall-detach',
    'browser-scoped-handoff-exit --focused',
    'browser-scoped-handoff-exit --selected --restart',
    'browser-scoped-handoff-exit --close --during-receipt --restart',
    'browser-account-change',
    'browser-concurrent-mutation-cancellation --journal-lock --restart-broker',
    'browser-deferred-closures',
    'browser-child-coexistence --require-filtered-events',
    'navigation-response-identity --reject-late',
    'navigation-worker-recovery',
    'platform-scroll --late-invalidation',
  ],
  capacity: [
    'browser-open-order',
    'browser-opening-disconnect',
    'browser-tab-deadline --lookup',
    'browser-tab-deadline --create',
    'browser-tab-deadline --attach',
    'browser-tab-deadline --update',
    'browser-tab-deadline --rules',
    'browser-rule-reply --install',
    'browser-rule-reply --pending-install',
    'browser-rule-reply --release',
    'browser-rule-reply --pending-release',
    'browser-close-unknown --stdio --stall --restart',
    'browser-connection-capacity',
    'browser-connection-capacity --established',
    'browser-recovery-status-admission --require-status-reserve',
    'browser-recovery-status-admission --require-status-reserve --transient-peer',
    'browser-recovery-cancel-waiter --require-cancel-safe',
    'browser-recovery-cancel-waiter --require-cancel-safe --after-admission',
    'browser-recovery-fairness --require-preserved-allowance',
    'browser-recovery-fairness --require-preserved-allowance --transient',
    'browser-recovery-fairness --require-preserved-allowance --saturated',
    'browser-journal-capacity --restart-after-close',
    'browser-journal-capacity --persistent-negotiation',
    'browser-capture-clip',
    'browser-active-companion-pressure',
    'shared-platform',
  ],
  collaboration: [
    'session-collaboration',
    'session-collaboration --concurrent-handback',
    'session-collaboration --interrupted-stream',
    'companion-targets --overlapping-handoff --require-overlap-receipts',
    'companion-targets --overlapping-handoff --require-overlap-receipts --overlap-reconnect --require-recovery-receipt',
    'runtime-browser-handoff-restart --require-restart-guidance --require-durable-handoff --require-retry-fence --verify-handoff-stall',
    'runtime-browser-workspace-release --shutdown --require-shutdown-fence --control-lock',
  ],
};
export function plan(args) {
  const list = !args.length || (args.length === 1 && args[0] === '--list');
  const selected = list ? 'all' : args[1];
  if (
    !list &&
    (args.length !== 2 ||
      args[0] !== '--run' ||
      !(selected === 'all' || Object.hasOwn(groups, selected)))
  )
    throw Error('Use --list or --run authority|capacity|collaboration|all');
  const cases = [];
  for (const [group, commands] of Object.entries(groups)) {
    if (selected !== 'all' && selected !== group) continue;
    for (const command of commands) {
      const [script, ...flags] = command.split(' ');
      cases.push({ group, script: 'experiments/' + script + '.mjs', flags });
    }
  }
  return { list, selected, cases };
}

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const local = async (root, name, limit = 16 * 1024 * 1024) => {
  await regularReleaseFile(root, name);
  const file = join(root, name);
  if ((await lstat(file)).size > limit) throw Error('Oversized qualification input');
  return readFile(file);
};
const install = async (directory, path, bytes, mode = 0o600) => {
  const file = join(directory, path);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, bytes, { flag: 'wx', mode });
};
export async function extractExtension(root, stage, revision) {
  const output = 'artifacts/chrome-store/';
  const info = JSON.parse(await local(root, output + 'build-info.json', 65536));
  const { version } = JSON.parse(await local(root, 'package.json'));
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    version !== info.version ||
    info.sourceDirty !== false ||
    info.sourceCommit !== revision ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    JSON.stringify(info.files) !== JSON.stringify(extensionFiles) ||
    JSON.stringify(Object.keys(info.sourceFiles ?? {}).sort()) !== JSON.stringify(extensionFiles)
  )
    throw Error('Build a clean matching extension before qualification');
  const zip = await local(root, output + 'agentlane-' + version + '.zip');
  if (zip.length !== info.bytes || hash(zip) !== info.sha256)
    throw Error('Extension ZIP differs from build receipt');
  const path = join(stage, 'input.zip');
  await install(stage, 'input.zip', zip);
  // Only stage regular allowlisted members identical to this source checkout.
  // No fixture runs until the bounded archive reader also exits successfully.
  let index = 0;
  for await (const { name, bytes } of archiveMembers(path)) {
    if (
      name !== extensionFiles[index++] ||
      hash(bytes) !== info.sourceFiles[name] ||
      !bytes.equals(await local(root, 'extension/' + name))
    )
      throw Error('Extension member differs from reviewed source');
    await install(stage, 'extension/' + name, bytes);
  }
  if (index !== extensionFiles.length) throw Error('Missing extension member');
  return info.sha256;
}

export async function stageSources(root, stage) {
  const git = existsSync(join(root, '.git'));
  const head = () =>
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const proof = git
    ? {
        sourceCommit: head(),
        sourceDirty: false,
        files: reviewedReleasePaths(root).map((path) => ({ path })),
      }
    : JSON.parse(await local(root, 'source-provenance.json'));
  if (proof.sourceDirty !== false) throw Error('Use a clean source release');
  const sha256 = await extractExtension(root, stage, proof.sourceCommit);
  for (const { path, sha256: digest } of proof.files) {
    if (
      path !== 'scripts/extension-files.mjs' &&
      !/^(?:src\/|experiments\/|integrations\/browser\/|package(?:-lock)?\.json$)/.test(path)
    )
      continue;
    const bytes = await local(root, path);
    if (!git && hash(bytes) !== digest) throw Error('Modified source release');
    await install(stage, path, bytes);
  }
  if (git) {
    reviewedReleasePaths(root);
    if (head() !== proof.sourceCommit) throw Error('Source changed while staging');
  }
  // Use the caller's locked npm installation. All generated data stays in stage.
  await symlink(await realpath(join(root, 'node_modules')), join(stage, 'node_modules'), 'dir');
  let sampler = null;
  if (process.platform === 'darwin' && existsSync(join(root, 'artifacts/native/resource-sample'))) {
    const bytes = await local(root, 'artifacts/native/resource-sample');
    const receipt = JSON.parse(await local(root, 'artifacts/native/build-receipt.json'));
    sampler = hash(bytes);
    if (receipt['resource-sample']?.sha256 !== sampler) throw Error('Rebuild the resource sampler');
    await install(stage, 'artifacts/native/resource-sample', bytes, 0o700);
  }
  return { sourceCommit: proof.sourceCommit, extensionSha256: sha256, sampler };
}

export function fixtureEnvironment(stage, home, env = process.env) {
  const cache =
    process.platform === 'darwin'
      ? join(homedir(), 'Library/Caches')
      : env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return {
    PATH: env.PATH || '/usr/bin:/bin',
    LANG: 'en_US.UTF-8',
    HOME: home,
    TMPDIR: home,
    PLAYWRIGHT_BROWSERS_PATH: resolve(env.PLAYWRIGHT_BROWSERS_PATH || join(cache, 'ms-playwright')),
    AGENTLANE_TEST_EXTENSION: join(stage, 'extension'),
  };
}

// The private supervisor retains its group identity through TERM and escalation,
// even after the fixture exits or closes stdio. Keep only a bounded failure tail.
export async function scenario(
  stage,
  item,
  home,
  signal,
  timeoutMs = 300000,
  environment = fixtureEnvironment(stage, home),
) {
  if (signal.aborted)
    return {
      receipt: { ...item, result: 'cancelled', elapsedMs: 0, exitCode: null, signal: null },
      diagnostic: Buffer.alloc(0),
    };
  const started = performance.now();
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(new URL('./scenario-supervisor.mjs', import.meta.url)),
      item.script,
      ...item.flags,
    ],
    {
      cwd: stage,
      env: environment,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  let diagnostic = Buffer.alloc(0),
    interrupted,
    targetExit,
    cannotStart = false;
  const collect = (chunk) => {
    diagnostic = Buffer.concat([diagnostic, chunk]).subarray(-65536);
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const request = (type) => {
    if (!child.connected) return;
    child.send({ type }, (error) => {
      if (error) cannotStart = true;
    });
  };
  child.on('message', (message) => {
    if (message?.type === 'ready') request(interrupted ? 'stop' : 'start');
    else if (message?.type === 'exit') {
      targetExit = { exitCode: message.exitCode, signal: message.signal };
      if (message.startError) cannotStart = true;
    }
  });
  const terminate = (kind) => {
    if (interrupted) return;
    interrupted = kind;
    request('stop');
  };
  const abort = () => terminate('cancelled');
  const timer = setTimeout(() => terminate('timeout'), timeoutMs);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const exit = await new Promise((ok) => {
    child.once('error', () => {
      cannotStart = true;
    });
    child.once('close', (exitCode, reason) => ok({ exitCode, signal: reason }));
  });
  clearTimeout(timer);
  signal.removeEventListener('abort', abort);
  const outcome = targetExit ?? exit;
  const result =
    interrupted ?? (cannotStart ? 'error' : outcome.exitCode === 0 ? 'passed' : 'failed');
  return {
    receipt: { ...item, ...outcome, result, elapsedMs: Math.round(performance.now() - started) },
    diagnostic,
  };
}
async function run({ cases, selected }) {
  if (!['darwin', 'linux'].includes(process.platform))
    throw Error('A POSIX disposable fixture is required');
  const root = resolve(import.meta.dirname, '..');
  const stage = await realpath(await mkdtemp('/tmp/al-p-'));
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  try {
    const build = await stageSources(root, stage);
    const output = await mkdtemp(join(root, 'artifacts', 'personal-'));
    console.log('Private report directory', output);
    const report = {
      format: 1,
      started: new Date().toISOString(),
      ...build,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      selected,
      total: cases.length,
      mode: 'instrumented-headless',
      physicalInput: 'unmeasured',
      status: 'running',
      runs: [],
    };
    const persist = async () => {
      await writeFile(join(output, 'pending.json'), JSON.stringify(report, null, 2) + '\n', {
        mode: 0o600,
      });
      await rename(join(output, 'pending.json'), join(output, 'report.json'));
    };
    await persist();
    for (const item of cases) {
      if (stop.signal.aborted) break;
      const home = await mkdtemp(join(stage, 'h-'));
      const n = report.runs.length + 1;
      console.log(n + '/' + cases.length, item.script, ...item.flags);
      const { receipt, diagnostic } = await scenario(stage, item, home, stop.signal);
      report.runs.push(receipt);
      console.log(receipt.result, receipt.elapsedMs + 'ms');
      await persist();
      if (receipt.result !== 'passed') await install(output, n + '.log', diagnostic);
      if (!['passed', 'failed'].includes(receipt.result)) break;
      await rm(home, { recursive: true, force: true });
    }
    report.status = stop.signal.aborted
      ? 'cancelled'
      : report.runs.length === cases.length && report.runs.every((r) => r.result === 'passed')
        ? 'passed'
        : 'failed';
    await persist();
    if (report.status !== 'passed') process.exitCode = 1;
  } finally {
    await rm(stage, { recursive: true, force: true });
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const selected = plan(process.argv.slice(2));
  if (selected.list) console.log(JSON.stringify(selected.cases, null, 2));
  else await run(selected);
}
