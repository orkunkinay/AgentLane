// Dedicated synthetic namespace only. Never expose this fixture to external networks.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
const [mode, image = 'agentlane-platform-https-fixture:20261219'] = process.argv.slice(2);
if (mode === 'server') {
  const https = await import('node:https');
  const { startEgress } = await import('../../src/platform/egress.js');
  let hits = 0;
  const server = https.createServer(
    { key: readFileSync('/fixture/key.pem'), cert: readFileSync('/fixture/cert.pem') },
    (_q, r) => {
      hits++;
      writeFileSync('/tmp/https-hits', String(hits));
      r.setHeader('content-type', 'text/html');
      r.end('<h1>Synthetic HTTPS event</h1>');
    },
  );
  await new Promise((r) => server.listen(443, '11.0.0.1', r));
  await startEgress({
    origins: ['https://positive.agentlane-fixture.org'],
    host: '0.0.0.0',
    port: 8080,
    internalNetwork: true,
  });
  console.log('ready');
} else if (mode === 'probe') {
  mkdirSync('/tmp/.pki/nssdb', { recursive: true });
  execFileSync('certutil', ['-N', '-d', 'sql:/tmp/.pki/nssdb', '--empty-password']);
  execFileSync('certutil', [
    '-A',
    '-d',
    'sql:/tmp/.pki/nssdb',
    '-n',
    'fixture',
    '-t',
    'C,,',
    '-i',
    '/fixture/cert.pem',
  ]);
  const { openFleet, submitCollection, workOnce, validateConfig } =
    await import('../../src/platform/worker.js');
  const directory = mkdtempSync('/tmp/https-fleet-');
  const config = validateConfig({
    tenant: 'https-fixture',
    origin: 'https://positive.agentlane-fixture.org',
    proxy: 'http://egress:8080',
    directory: join(directory, 'fleet'),
    capacity: 1,
    paths: ['/'],
  });
  const fleet = openFleet(config, { init: true });
  try {
    submitCollection(fleet, config, {
      id: 'https-collection',
      path: '/',
      fields: [{ name: 'title', role: 'heading', type: 'string' }],
    });
    const result = await workOnce(fleet, config, { capacity: 1 });
    assert.equal(result.state, 'succeeded');
    assert.deepEqual(fleet.status('https-collection', { includePrivate: true }).result, {
      title: 'Synthetic HTTPS event',
    });
    assert.equal((await workOnce(fleet, config, { capacity: 1 })).worked, false);
    console.log('positive_https_collection_passed');
  } finally {
    fleet.close();
    rmSync(directory, { recursive: true, force: true });
  }
} else if (mode === 'orchestrate') {
  const prefix = 'al-https-' + process.pid + '-' + Date.now(),
    dir = mkdtempSync(join(tmpdir(), 'al-https-'));
  const context = process.env.AGENTLANE_DOCKER_CONTEXT || 'desktop-linux';
  const docker = (args) =>
    execFileSync('docker', ['--context', context, ...args], {
      encoding: 'utf8',
      timeout: 60000,
    }).trim();
  const names = [];
  let network = false;
  const script = resolve('deploy/worker/https-smoke.mjs');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-keyout',
        join(dir, 'key.pem'),
        '-out',
        join(dir, 'cert.pem'),
        '-subj',
        '/CN=positive.agentlane-fixture.org',
        '-addext',
        'subjectAltName=DNS:positive.agentlane-fixture.org',
      ],
      { stdio: 'ignore' },
    );
    // Fixture keys are synthetic and intentionally readable only within mounted test containers.
    execFileSync('chmod', ['644', join(dir, 'key.pem')]);
    execFileSync('chmod', ['755', dir]);
    docker(['network', 'create', '--internal', prefix]);
    network = true;
    const mounts = [
      '--mount',
      `type=bind,source=${script},target=/app/deploy/worker/https-smoke.mjs,readonly`,
      '--mount',
      `type=bind,source=${dir},target=/fixture,readonly`,
    ];
    names.push(prefix + '-namespace');
    docker([
      'run',
      '-d',
      '--name',
      names[0],
      '--network',
      prefix,
      '--network-alias',
      'egress',
      '--cap-drop',
      'ALL',
      image,
      'sleep',
      '120',
    ]);
    docker([
      'run',
      '--rm',
      '--network',
      'container:' + names[0],
      '--user',
      '0',
      '--cap-drop',
      'ALL',
      '--cap-add',
      'NET_ADMIN',
      image,
      'ip',
      'address',
      'add',
      '11.0.0.1/32',
      'dev',
      'lo',
    ]);
    writeFileSync(
      join(dir, 'hosts'),
      '127.0.0.1 localhost\n11.0.0.1 positive.agentlane-fixture.org\n',
    );
    names.push(prefix + '-proxy');
    docker([
      'run',
      '-d',
      '--name',
      names[1],
      '--network',
      'container:' + names[0],
      '--mount',
      `type=bind,source=${join(dir, 'hosts')},target=/etc/hosts,readonly`,
      '--cap-drop',
      'ALL',
      ...mounts,
      image,
      'node',
      'deploy/worker/https-smoke.mjs',
      'server',
    ]);
    let ready = false;
    for (let i = 0; i < 50; i++) {
      if (docker(['logs', names[1]]).includes('ready')) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert(ready);
    names.push(prefix + '-worker');
    console.log(
      docker([
        'run',
        '--read-only',
        '--tmpfs',
        '/tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700',
        '--env',
        'AGENTLANE_WORKER_TMPFS=1',
        '--memory',
        '2g',
        '--pids-limit',
        '256',
        '--cpus',
        '2',
        '--name',
        names[2],
        '--network',
        prefix,
        '--dns',
        '127.0.0.1',
        '--user',
        '1000:1000',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges:true',
        '--security-opt',
        'seccomp=' + resolve('deploy/worker/seccomp.json'),
        '--shm-size',
        '256m',
        ...mounts,
        image,
        'node',
        'deploy/worker/https-smoke.mjs',
        'probe',
      ]),
    );
    assert.equal(docker(['exec', names[1], 'cat', '/tmp/https-hits']), '1');
    console.log(
      JSON.stringify({
        event: 'namespace_https_passed',
        fixtureRequests: 1,
        externalNetwork: false,
        productionEgressPolicyUnchanged: true,
      }),
    );
  } finally {
    for (const name of names.reverse())
      try {
        docker(['rm', '-f', name]);
      } catch {}
    if (network) docker(['network', 'rm', prefix]);
    rmSync(dir, { recursive: true, force: true });
  }
} else throw Error('Use orchestrate, server or probe');
