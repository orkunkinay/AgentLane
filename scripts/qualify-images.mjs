// Release operator tool for locally built, reviewed images. It never pulls,
// pushes, accepts a remote daemon, or sends package inventories for scanning.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineRelease, engineVersion } from '../src/platform/engine.js';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (name) => readFileSync(name, 'utf8');
const data = (name) => JSON.parse(read(name));
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const manifest = data(join(root, 'package.json'));
const scanner = '0.77.0';
const trustedNode = 'v24.24.0';

export function checkDatabase(metadata, now = Date.now()) {
  const start = Date.parse(metadata.UpdatedAt),
    next = Date.parse(metadata.NextUpdate);
  assert(
    metadata.Version === 2 && start <= now && now - start < 86400000 && now < next,
    'Refresh the Trivy vulnerability database before qualification',
  );
  return { updated: metadata.UpdatedAt, next: metadata.NextUpdate };
}

export function expectedPackages(role, architecture) {
  assert(['runtime', 'egress'].includes(role));
  assert(['arm64', 'amd64'].includes(architecture));
  const arch = architecture === 'amd64' ? 'x86_64' : 'aarch64';
  const os = [];
  for (const line of read(join(root, 'deploy/worker', role + '.apk.lock'))
    .trim()
    .split('\n')) {
    const match = /^(?:(x86_64|aarch64) )?([a-zA-Z0-9+_.-]+=[a-zA-Z0-9+_.-]+)$/.exec(line);
    assert(match, 'Invalid APK lock');
    if (!match[1] || match[1] === arch) os.push(match[2]);
  }
  assert(os.length > 0 && new Set(os.map((p) => p.split('=')[0])).size === os.length);
  const npm = ['agentlane=' + manifest.version, 'ipaddr.js=' + manifest.dependencies['ipaddr.js']];
  if (role === 'runtime')
    npm.push(
      'playwright=' + manifest.dependencies.playwright,
      'playwright-core=' + manifest.dependencies.playwright,
    );
  return { os: os.sort(), npm: npm.sort() };
}

export function assessReport(report, { role, id, architecture }) {
  assert(/^sha256:[a-f0-9]{64}$/.test(id));
  assert.equal(report.Metadata.ImageID, id);
  assert.equal(report.Metadata.OS.Family, 'wolfi');
  assert.equal(report.Metadata.ImageConfig.architecture, architecture);
  const expected = expectedPackages(role, architecture);
  const counts = { os: 0, npm: 0, high: 0, critical: 0 };
  const packages = { os: [], npm: [] };
  for (const result of report.Results) {
    const type =
      result.Class === 'os-pkgs' && result.Type === 'wolfi'
        ? 'os'
        : result.Class === 'lang-pkgs' && result.Type === 'node-pkg'
          ? 'npm'
          : undefined;
    assert(type, 'Unexpected image content');
    for (const p of result.Packages) packages[type].push(p.Name + '=' + p.Version);
    for (const v of result.Vulnerabilities ?? []) {
      if (v.Severity === 'HIGH') counts.high++;
      if (v.Severity === 'CRITICAL') counts.critical++;
    }
  }
  for (const key of ['os', 'npm']) {
    assert.deepEqual(
      packages[key].sort(),
      expected[key],
      'Image differs from the ' + key + ' lock',
    );
    counts[key] = packages[key].length;
  }
  assert.equal(
    counts.high + counts.critical,
    0,
    'High or critical advisory matches. Review the private report.',
  );
  return counts;
}

async function upstream(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw Error('Cannot verify vendor versions');
  return response.json();
}

async function qualify([worker, gateway, dir, ...extra]) {
  assert(
    worker && gateway && dir && !extra.length,
    'Usage: node scripts/qualify-images.mjs WORKER GATEWAY TRIVY_CACHE',
  );
  const context = process.env.AGENTLANE_DOCKER_CONTEXT || 'default';
  assert(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,100}$/.test(context));
  const cache = resolve(dir);
  const database = checkDatabase(data(join(cache, 'db/metadata.json')));
  const output = join(root, 'artifacts', 'image-checks');
  mkdirSync(output, { recursive: true, mode: 0o700 });
  const cwd = mkdtempSync(join(output, 'scan-'));
  console.log('Private scan directory', cwd);
  const opts = { encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024, cwd };
  const docker = (...args) => execFileSync('docker', ['--context', context, ...args], opts).trim();
  const host = docker('context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}');
  assert(/^unix:\/\/\//.test(host), 'A local Docker socket is required');
  const trivy = (...args) =>
    execFileSync('trivy', args, {
      ...opts,
      timeout: 960000,
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        TMPDIR: cwd,
      },
    });
  assert(
    trivy('--version')
      .split('\n')
      .includes('Version: ' + scanner),
    'Unexpected Trivy version',
  );
  const versions = await upstream('https://nodejs.org/dist/index.json');
  assert.equal(
    versions.find((i) => i.version.startsWith('v24.')).version,
    trustedNode,
    'Check Node 24 updates',
  );
  const channels = await upstream(
    'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions.json',
  );
  assert.equal(channels.channels.Stable.version, engineVersion, 'Review Chrome stable updates');
  const ignore = join(cwd, 'no-exceptions');
  writeFileSync(ignore, '', { flag: 'wx', mode: 0o600 });
  const summary = { scanner, database, node: trustedNode, browser: engineVersion, images: [] };
  for (const [role, tag] of [
    ['runtime', worker],
    ['egress', gateway],
  ]) {
    assert(/^[a-zA-Z0-9][a-zA-Z0-9:_./@-]{0,255}$/.test(tag));
    const {
      Id: id,
      Size: bytes,
      Architecture: architecture,
      Config,
      Os,
    } = JSON.parse(docker('image', 'inspect', '--format', '{{json .}}', tag));
    assert.equal(Os, 'linux');
    assert.equal(Config.User, '1000:1000');
    assert(/^sha256:[a-f0-9]{64}$/.test(id));
    if (summary.images.length) assert.equal(architecture, summary.images[0].architecture);
    const args = [
      'image',
      '--disable-telemetry',
      '--skip-version-check',
      '--cache-dir',
      cache,
      '--skip-db-update',
      '--skip-java-db-update',
      '--offline-scan',
      '--image-src',
      'docker',
      '--docker-host',
      host,
      '--no-progress',
      '--timeout',
      '15m',
      '--ignorefile',
      ignore,
      '--ignore-unfixed=false',
    ];
    const report = join(cwd, role + '.json');
    trivy(
      ...args,
      '--list-all-pkgs=true',
      '--scanners',
      'vuln',
      '--format',
      'json',
      '--output',
      report,
      id,
    );
    const counts = assessReport(data(report), { role, id, architecture });
    const sbom = join(cwd, role + '.cdx.json');
    trivy(...args, '--format', 'cyclonedx', '--output', sbom, id);
    const bom = data(sbom);
    assert.equal(bom.bomFormat, 'CycloneDX');
    assert(bom.components.length >= counts.os + counts.npm, 'Missing package inventory');
    const run = (...args) =>
      docker(
        'run',
        '--pull=never',
        '--rm',
        '--network',
        'none',
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges:true',
        '--pids-limit',
        '32',
        '--memory',
        '384m',
        '--cpus',
        '1',
        '--entrypoint',
        '/usr/local/bin/node',
        id,
        ...args,
      );
    assert.equal(run('--version'), trustedNode);
    assert.equal(run('-p', "require('node:fs').existsSync('/usr/local/bin/npm')"), 'false');
    if (role === 'runtime') {
      const release = engineRelease('linux', architecture === 'amd64' ? 'x64' : 'arm64');
      const check = JSON.parse(run('scripts/prepare-isolated.mjs', '--check'));
      assert.deepEqual(check, {
        event: 'browser.verified',
        version: engineVersion,
        target: release.target,
        tree: release.tree,
      });
      summary.engine = { tree: release.tree, archive: release.sha256 };
    } else {
      assert.equal(run('-p', "require('node:fs').existsSync('/app/artifacts/isolated')"), 'false');
    }
    summary.images.push({
      role,
      id,
      architecture,
      bytes,
      ...counts,
      reportSha256: digest(report),
      sbomSha256: digest(sbom),
    });
  }
  summary.completed = new Date().toISOString();
  assert.deepEqual(
    checkDatabase(data(join(cache, 'db/metadata.json'))),
    database,
    'Database changed during scan',
  );
  writeFileSync(join(cwd, 'qualified.json'), JSON.stringify(summary, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(JSON.stringify(summary));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await qualify(process.argv.slice(2));
