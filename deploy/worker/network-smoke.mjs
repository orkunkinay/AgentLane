import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [mode, parameter] = process.argv.slice(2);
const marker = '/tmp/fixture-connections';
function connection(host, port, request) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let data = '';
    socket.setTimeout(1500, () => socket.destroy(Error('fixture timeout')));
    socket.on('error', reject);
    socket.on('connect', () => (request ? socket.write(request) : socket.end()));
    socket.on('data', (chunk) => {
      data += chunk;
    });
    socket.on('end', () => resolve(data));
  });
}
if (mode === 'fixture') {
  let count = 0;
  writeFileSync(marker, '0');
  const server = net.createServer((socket) => {
    writeFileSync(marker, String(++count));
    socket.end();
  });
  server.listen(443, '0.0.0.0', () => console.log('fixture_ready'));
} else if (mode === 'baseline') {
  await connection(parameter, 443);
  console.log('fixture_reachable_from_sidecar');
} else if (mode === 'probe') {
  await assert.rejects(connection(parameter, 443));
  const response = await connection(
    'egress',
    8080,
    'CONNECT denied.agentlane-fixture.org:443 HTTP/1.1\r\nHost: denied.agentlane-fixture.org\r\n\r\n',
  );
  assert.match(response, /^HTTP\/1\.1 403/);
  const { launchIsolated } = await import('../../src/platform/isolated.js');
  const backend = await launchIsolated({
    origin: 'https://denied.agentlane-fixture.org',
    proxy: 'http://egress:8080',
    allowedPaths: ['/'],
  });
  try {
    const controller = new AbortController();
    const ctx = { signal: controller.signal, check: () => controller.signal.throwIfAborted() };
    await assert.rejects(backend.open('https://denied.agentlane-fixture.org/', ctx));
  } finally {
    await backend.close();
  }
  console.log('worker_direct_and_proxy_denials_passed');
} else if (mode === 'orchestrate') {
  const image = parameter || 'agentlane-platform-worker-20261219:fixture';
  const prefix = `agentlane-egress-fixture-${Date.now()}-${process.pid}`;
  const context = process.env.AGENTLANE_DOCKER_CONTEXT || 'desktop-linux';
  const ownContainers = [],
    ownNetworks = [];
  const temporary = mkdtempSync(join(tmpdir(), 'agentlane-egress-fixture-'));
  const config = join(temporary, 'fleet.json');
  writeFileSync(config, JSON.stringify({ origin: 'https://denied.agentlane-fixture.org' }));
  const script = fileURLToPath(import.meta.url);
  const seccomp = resolve('deploy/worker/seccomp.json');
  const docker = (args, tolerate = false) => {
    const result = spawnSync('docker', ['--context', context, ...args], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    if (!tolerate && result.status !== 0)
      throw Error(`Fixture Docker command failed: ${args[0]} ${result.stderr}`);
    return result.stdout.trim();
  };
  const run = (name, network, args = []) => {
    ownContainers.push(name);
    const result = docker([
      'run',
      '-d',
      '--name',
      name,
      '--network',
      network,
      '--user',
      '1000:1000',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges:true',
      '--security-opt',
      `seccomp=${seccomp}`,
      '--init',
      '--pids-limit',
      '256',
      '--memory',
      '2g',
      '--shm-size',
      '256m',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=1770',
      '--mount',
      `type=bind,source=${script},target=/app/deploy/worker/network-smoke.mjs,readonly`,
      ...args,
    ]);
    return result;
  };
  try {
    for (const name of [`${prefix}-worker`, `${prefix}-outside`]) {
      ownNetworks.push(name);
      docker(['network', 'create', '--internal', name]);
    }
    const fixture = `${prefix}-server`,
      proxy = `${prefix}-proxy`,
      worker = `${prefix}-worker-process`;
    run(fixture, ownNetworks[1], [
      image,
      'node',
      '/app/deploy/worker/network-smoke.mjs',
      'fixture',
    ]);
    const address = Object.values(
      JSON.parse(docker(['inspect', fixture]))[0].NetworkSettings.Networks,
    )[0].IPAddress;
    run(proxy, ownNetworks[1], [
      '--add-host',
      `denied.agentlane-fixture.org:${address}`,
      '--mount',
      `type=bind,source=${config},target=/config/fleet.json,readonly`,
      image,
      'node',
      'scripts/egress.mjs',
      '/config/fleet.json',
      '--internal-network',
    ]);
    docker(['network', 'connect', '--alias', 'egress', ownNetworks[0], proxy]);
    docker(['exec', proxy, 'node', '/app/deploy/worker/network-smoke.mjs', 'baseline', address]);
    assert.equal(docker(['exec', fixture, 'cat', marker]), '1');
    run(worker, ownNetworks[0], [
      '--dns',
      '127.0.0.1',
      image,
      'node',
      '/app/deploy/worker/network-smoke.mjs',
      'probe',
      address,
    ]);
    assert.equal(docker(['wait', worker]), '0', docker(['logs', worker]));
    assert.equal(docker(['exec', fixture, 'cat', marker]), '1');
    console.log(
      JSON.stringify({
        event: 'isolated_network_denials_passed',
        directCrossNetworkDenied: true,
        privateDnsConnectDenied: true,
        sandboxedBrowserNavigationDenied: true,
        fixtureConnections: 1,
        positivePublicHttpsTested: false,
        externalNetworkingEnabled: false,
      }),
    );
  } finally {
    for (const name of ownContainers.reverse()) docker(['rm', '-f', name], true);
    for (const name of ownNetworks.reverse()) docker(['network', 'rm', name], true);
    rmSync(temporary, { recursive: true, force: true });
  }
} else throw Error('Use fixture, baseline, probe or orchestrate');
