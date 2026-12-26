// Fixed headless release qualification. No installation, existing profiles or replay.
import { createHash } from 'node:crypto';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractExtension, fixtureEnvironment, scenario } from './personal-matrix.mjs';
import { createReportOutput, gitText } from './report-output.mjs';
import { regularReleaseFile, releasePath } from '../scripts/release-artifacts.mjs';

const definitions = [
  ['setup', 'experiments/setup.mjs', 'supplied-zip'],
  ['settings-authority', 'experiments/settings-authority.mjs'],
  ['emergency-stop', 'experiments/emergency-stop.mjs'],
  ['browser', 'experiments/browser.mjs'],
  ['dropdown', 'experiments/dropdown.mjs'],
  ['boundaries', 'experiments/browser-boundaries.mjs'],
  ['recovery', 'experiments/recovery.mjs'],
  ['lifecycle', 'experiments/lifecycle.mjs'],
  ['browser-jobs', 'experiments/browser-jobs.mjs'],
  ['human-friction', 'experiments/human-friction.mjs'],
  ['reliability', 'experiments/reliability.mjs'],
  ['files', 'experiments/platform-files.mjs', 'supplied-zip'],
  ['demo', 'examples/try-platform.mjs'],
  ['objective', 'examples/try-objective.mjs'],
  ['semantic', 'experiments/semantic-document.mjs', 'semantic-module'],
  ['semantic-articles', 'experiments/semantic-articles.mjs', 'semantic-module'],
  ['projection', 'experiments/semantic-projection.mjs'],
  ['platform-records', 'experiments/platform-records.mjs'],
  ['scoped', 'experiments/scoped-chrome.mjs'],
  ['safety', 'experiments/platform-safety.mjs'],
  ['scroll', 'experiments/platform-scroll.mjs'],
  ['isolated', 'experiments/isolated.mjs', 'locked-isolated-engine'],
  ['fleet', 'experiments/fleet-browser.mjs', 'locked-isolated-engine'],
  ['site', 'experiments/site-preview.mjs', 'no-extension'],
  ['recurring-events', 'experiments/recurring-events.mjs', 'locked-isolated-engine'],
  ['scroll-late-invalidation', 'experiments/platform-scroll.mjs'],
  ['action-scope', 'experiments/action-scope.mjs'],
  ['review-receipts', 'experiments/review-receipts.mjs', 'locked-isolated-engine'],
  ['application-receipts', 'experiments/application-receipts.mjs', 'locked-isolated-engine'],
  ['chrome-receipts', 'experiments/chrome-receipts.mjs'],
  ['receipt-race', 'experiments/receipt-race.mjs'],
];
export function plan(args = []) {
  if (args.length > 1 || (args.length === 1 && !['--list', '--run'].includes(args[0])))
    throw Error('Use --list or --run');
  return {
    list: args[0] !== '--run',
    cases: definitions.map(([name, script, extension = 'instrumented-zip-copy']) => ({
      name,
      script,
      extension,
      isolatedEngine: [
        'platform-records',
        'scroll',
        'isolated',
        'fleet',
        'recurring-events',
        'scroll-late-invalidation',
        'action-scope',
        'review-receipts',
        'application-receipts',
      ].includes(name),
      flags: name === 'scroll-late-invalidation' ? ['--late-invalidation'] : [],
    })),
  };
}
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function local(root, path, limit = 16 * 1024 * 1024) {
  await regularReleaseFile(root, path);
  if ((await lstat(join(root, path))).size > limit) throw Error('Oversized qualification source');
  return readFile(join(root, path));
}
async function install(stage, path, bytes) {
  await mkdir(dirname(join(stage, path)), { recursive: true, mode: 0o700 });
  await writeFile(join(stage, path), bytes, { flag: 'wx', mode: 0o600 });
}
export async function stageSources(root, stage) {
  const directory = await lstat(stage);
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    directory.uid !== process.getuid() ||
    directory.mode & 0o077 ||
    (await readdir(stage)).length
  )
    throw Error('Expected an empty private qualification stage');
  root = await realpath(root);
  const sourceCommit = gitText(['rev-parse', 'HEAD'], { cwd: root });
  const git = sourceCommit !== null;
  const paths = () => gitText(['ls-files', '-z'], { cwd: root })?.split('\0').filter(releasePath);
  const clean = () => {
    if (
      gitText(['rev-parse', 'HEAD'], { cwd: root }) !== sourceCommit ||
      gitText(['status', '--porcelain'], { cwd: root }) !== ''
    )
      throw Error('Use an unchanged clean qualification checkout');
  };
  if (git) clean();
  const proof = git
    ? { sourceCommit, sourceDirty: false, files: paths()?.map((path) => ({ path })) }
    : JSON.parse(await local(root, 'source-provenance.json'));
  if (
    !/^[a-f0-9]{40}$/.test(proof.sourceCommit) ||
    proof.sourceDirty !== false ||
    !Array.isArray(proof.files) ||
    !proof.files.length ||
    proof.files.length > 10000 ||
    new Set(proof.files.map((x) => x.path)).size !== proof.files.length
  )
    throw Error('Invalid qualification provenance');
  const required = new Set([
    ...plan().cases.map((x) => x.script),
    'package.json',
    'package-lock.json',
    'src/native-host.js',
    'src/platform/engine.js',
    'experiments/report-output.mjs',
    'scripts/prepare-isolated.mjs',
  ]);
  let bytesTotal = 0;
  for (const entry of proof.files) {
    if (!releasePath(entry.path)) throw Error('Invalid qualification inventory');
    const bytes = await local(root, entry.path);
    bytesTotal += bytes.length;
    if (bytesTotal > 128 * 1024 * 1024) throw Error('Qualification source exceeds bound');
    if (!git && (!/^[a-f0-9]{64}$/.test(entry.sha256) || hash(bytes) !== entry.sha256))
      throw Error('Modified source release');
    required.delete(entry.path);
    if (!entry.path.startsWith('extension/')) await install(stage, entry.path, bytes);
  }
  if (required.size) throw Error('Incomplete qualification source');
  const extensionSha256 = await extractExtension(root, stage, proof.sourceCommit);
  if (git) clean();
  // No .git directory is copied. Individual fixture Git fields truthfully stay null.
  return {
    sourceCommit: proof.sourceCommit,
    sourceKind: git ? 'git' : 'source-release',
    extensionSha256,
  };
}

export function environment(stage, home, item, inherited = process.env) {
  const env = fixtureEnvironment(stage, home, inherited);
  if (item.name === 'browser')
    Object.assign(env, { AGENTLANE_MCP: '1', AGENTLANE_NAVIGATION_PROBE: '1' });
  if (item.name === 'reliability')
    Object.assign(env, {
      AGENTLANE_COUNTS: '1,2,5',
      // A stand-alone fixture may be launched from another session. A
      // nonexistent credential in the disposable home must never be used.
      AGENTLANE_SESSION_FILE: join(home, 'absent-caller-session.json'),
      AGENTLANE_RELIABILITY_REPORT: join(stage, 'artifacts', 'reliability.json'),
    });
  return env;
}

async function runtimeInputs(root, stage) {
  const lock = JSON.parse(await local(stage, 'package-lock.json'));
  for (const name of ['playwright', 'playwright-core', '@modelcontextprotocol/sdk']) {
    const installed = JSON.parse(await local(root, 'node_modules/' + name + '/package.json'));
    if (installed.version !== lock.packages['node_modules/' + name]?.version)
      throw Error('Installed fixture dependency differs from source lock');
  }
  await symlink(await realpath(join(root, 'node_modules')), join(stage, 'node_modules'), 'dir');
  // Import the staged, reviewed verifier. Its expected engine tree is fixed in source.
  const engine = await import(pathToFileURL(join(stage, 'src/platform/engine.js')).href);
  const release = engine.engineRelease();
  const original = join(root, 'artifacts', 'isolated', release.path.split('/').at(-1));
  await regularReleaseFile(
    root,
    'artifacts/isolated/' + release.path.split('/').at(-1) + '/chrome-headless-shell',
  );
  await engine.verifyEngine(original, release.tree);
  await mkdir(release.parent, { recursive: true, mode: 0o700 });
  await cp(original, release.path, { recursive: true, force: false, errorOnExist: true });
  await engine.verifyEngine(release.path, release.tree);
  return { engineVersion: engine.engineVersion, engineTree: release.tree };
}

export async function run({ cases }, root = resolve(import.meta.dirname, '..')) {
  if (!['darwin', 'linux'].includes(process.platform))
    throw Error('A POSIX fixture host is required');
  const stage = await realpath(await mkdtemp('/tmp/al-q-'));
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  let output, report;
  try {
    output = createReportOutput('qualification', { root });
    report = {
      format: 1,
      started: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      mode: 'headless-synthetic',
      physicalInput: 'unmeasured',
      status: 'preflight',
      total: cases.length,
      runs: [],
    };
    output.write(report);
    const source = await stageSources(root, stage);
    const runtime = await runtimeInputs(root, stage);
    Object.assign(report, source, runtime, { status: 'running' });
    output.write(report);
    for (const item of cases) {
      if (controller.signal.aborted) break;
      const home = await mkdtemp(join(stage, 'h-'));
      try {
        console.log(JSON.stringify({ case: item.name, status: 'starting' }));
        const { receipt, diagnostic } = await scenario(
          stage,
          item,
          home,
          controller.signal,
          900000,
          environment(stage, home, item),
        );
        report.runs.push(receipt);
        if (receipt.result !== 'passed')
          await install(output.directory, item.name + '.log', diagnostic);
        output.write(report);
        console.log(
          JSON.stringify({ case: item.name, result: receipt.result, elapsedMs: receipt.elapsedMs }),
        );
        if (!['passed', 'failed'].includes(receipt.result)) break;
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    }
    report.status = controller.signal.aborted
      ? 'cancelled'
      : report.runs.length === cases.length && report.runs.every((x) => x.result === 'passed')
        ? 'passed'
        : 'failed';
    output.write(report);
    if (report.status !== 'passed') process.exitCode = 1;
    return report;
  } catch {
    if (report) {
      report.status = 'error';
      output.write(report);
    }
    throw Error(
      'Qualification stopped; verify clean source, matching extension and locked fixture dependencies',
    );
  } finally {
    controller.abort();
    await rm(stage, { recursive: true, force: true });
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const selected = plan(process.argv.slice(2));
    if (selected.list) console.log(JSON.stringify(selected.cases, null, 2));
    else await run(selected);
  } catch {
    process.stderr.write(
      'Qualification unavailable: use --list or --run with verified release inputs.\n',
    );
    process.exitCode = 1;
  }
}
