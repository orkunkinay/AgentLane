// Dedicated synthetic namespace only. Never expose this fixture to external networks.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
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
      const match = /^\/cycle-(\d+)$/.exec(_q.url);
      r.end('<h1>Synthetic HTTPS event ' + (match?.[1] ?? 'none') + '</h1>');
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
  const cycles = Number(process.env.AGENTLANE_ENDURANCE_CYCLES || 60);
  const intervalMs = Number(process.env.AGENTLANE_ENDURANCE_INTERVAL_MS || 45000);
  if (
    !Number.isInteger(cycles) ||
    cycles < 2 ||
    cycles > 100 ||
    !Number.isInteger(intervalMs) ||
    intervalMs < 100 ||
    intervalMs > 60000
  )
    throw Error('Invalid endurance bounds');
  const config = validateConfig({
    tenant: 'https-fixture',
    origin: 'https://positive.agentlane-fixture.org',
    proxy: 'http://egress:8080',
    directory: join(directory, 'fleet'),
    capacity: 1,
    paths: Array.from({ length: cycles }, (_, i) => '/cycle-' + i),
  });
  const report = {
    schema: 1,
    started: new Date().toISOString(),
    cycles,
    intervalMs,
    samples: [],
    failures: [],
    completed: 0,
    duplicateRequests: 0,
    blocked: 0,
    revision: process.env.AGENTLANE_TESTED_REVISION,
    imageDigest: process.env.AGENTLANE_TESTED_IMAGE,
    runtimeScope: 'image source, current endurance harness',
  };
  const began = Date.now();
  const save = () => writeFileSync('/tmp/endurance.json', JSON.stringify(report, null, 2));
  let fleet = openFleet(config, { init: true });
  fleet.close();
  try {
    for (let i = 0; i < cycles; i++) {
      const wait = began + i * intervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      const at = Date.now();
      fleet = openFleet(config);
      try {
        const task = {
          id: 'https-cycle-' + i,
          path: '/cycle-' + i,
          fields: [{ name: 'title', role: 'heading', type: 'string' }],
        };
        submitCollection(fleet, config, task);
        submitCollection(fleet, config, task);
        assert.throws(() =>
          submitCollection(fleet, config, { ...task, id: 'denied-' + i, path: '/forbidden' }),
        );
        report.blocked++;
        const result = await workOnce(fleet, config, { capacity: 1 });
        assert.equal(result.state, 'succeeded');
        assert.deepEqual(fleet.status(task.id, { includePrivate: true }).result, {
          title: 'Synthetic HTTPS event ' + i,
        });
        assert.equal((await workOnce(fleet, config, { capacity: 1 })).worked, false);
        report.completed++;
      } catch (error) {
        report.failures.push({ cycle: i, code: error.code || error.name });
      } finally {
        fleet.close();
      }
      const sample = {
        cycle: i,
        elapsedMs: Date.now() - at,
        controllerRss: process.memoryUsage().rss,
      };
      for (const file of [
        'memory.current',
        'memory.peak',
        'memory.events',
        'cpu.stat',
        'memory.pressure',
        'cpu.pressure',
      ])
        try {
          sample[file] = readFileSync('/sys/fs/cgroup/' + file, 'utf8').trim();
        } catch {}
      report.samples.push(sample);
      save();
      console.log(
        JSON.stringify({
          event: 'endurance_cycle',
          cycle: i,
          completed: report.completed,
          failures: report.failures.length,
        }),
      );
    }
    report.finished = new Date().toISOString();
    report.elapsedMs = Date.now() - began;
    save();
    console.log('ENDURANCE_REPORT ' + JSON.stringify(report));
    assert.equal(report.failures.length, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
} else if (mode === 'orchestrate') {
  const { createReportOutput, gitText } = await import('../../experiments/report-output.mjs');
  const output = createReportOutput('https-endurance');
  const prefix = 'al-endurance-' + process.pid + '-' + Date.now(),
    dir = mkdtempSync(join(tmpdir(), 'al-https-'));
  const context = process.env.AGENTLANE_DOCKER_CONTEXT || 'desktop-linux';
  const docker = (args) =>
    execFileSync('docker', ['--context', context, ...args], {
      encoding: 'utf8',
      timeout: 7200000,
    }).trim();
  const names = [];
  let network = false;
  const script = resolve('deploy/worker/https-endurance.mjs');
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
    docker([
      'network',
      'create',
      '--internal',
      '--subnet',
      process.env.AGENTLANE_ENDURANCE_SUBNET || '10.253.241.0/28',
      prefix,
    ]);
    network = true;
    const mounts = [
      '--mount',
      `type=bind,source=${script},target=/app/deploy/worker/https-endurance.mjs,readonly`,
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
      '7200',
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
      'deploy/worker/https-endurance.mjs',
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
    const workerOutput = docker([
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
      '1',
      '--env',
      'AGENTLANE_ENDURANCE_CYCLES=' + String(process.env.AGENTLANE_ENDURANCE_CYCLES || 60),
      '--env',
      'AGENTLANE_ENDURANCE_INTERVAL_MS=' +
        String(process.env.AGENTLANE_ENDURANCE_INTERVAL_MS || 45000),
      '--env',
      'AGENTLANE_TESTED_REVISION=' + (gitText(['rev-parse', 'HEAD']) ?? ''),
      '--env',
      'AGENTLANE_TESTED_IMAGE=' + docker(['image', 'inspect', image, '--format', '{{.Id}}']),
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
      'deploy/worker/https-endurance.mjs',
      'probe',
    ]);
    console.log(workerOutput);
    const finalReport = JSON.parse(
      workerOutput
        .split('\n')
        .find((line) => line.startsWith('ENDURANCE_REPORT '))
        .slice(17),
    );
    const expected = String(process.env.AGENTLANE_ENDURANCE_CYCLES || 60);
    const hits = docker(['exec', names[1], 'cat', '/tmp/https-hits']);
    output.write({
      ...finalReport,
      revision: finalReport.revision || null,
      fixtureRequests: Number(hits),
    });
    assert.equal(hits, expected);
    console.log(
      JSON.stringify({
        event: 'namespace_https_passed',
        fixtureRequests: Number(expected),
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
