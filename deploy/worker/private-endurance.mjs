// Qualify the real Compose worker in a disposable project. Only the synthetic
// server's private network namespace receives a test address. Neither runtime
// container gets networking capabilities, certificates are temporary test data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { createServer } from 'node:https';
import { createConnection } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [mode, image, toolsImage, gateway] = process.argv.slice(2);
const site = 'positive.agentlane-fixture.org',
  address = '11.0.0.1';
const configPath = '/config/fleet.json';
const hostname = 'https://' + site;
if (mode === 'serve') {
  let hits = 0;
  const ledger = [];
  writeFileSync('/tmp/ledger', '[]');
  const server = createServer(
    { cert: readFileSync('/test/cert.pem'), key: readFileSync('/test/key.pem') },
    (req, res) => {
      const entry = {
        sequence: ++hits,
        path: req.url,
        method: req.method,
        at: new Date().toISOString(),
      };
      ledger.push(entry);
      writeFileSync('/tmp/ledger', JSON.stringify(ledger));
      res.setHeader('Content-Type', 'text/html');
      const finish = () =>
        res.end(
          '<!doctype html><title>Venue</title><h1>Private gateway event ' +
            entry.sequence +
            '</h1>',
        );
      if (req.url === '/delayed') setTimeout(finish, 60000);
      else finish();
    },
  );
  server.listen(443, address, () => console.log('fixture_ready'));
} else if (mode === 'probe') {
  const interfaces = Object.values(networkInterfaces()).flat();
  assert(interfaces.every((i) => i.internal));
  assert.equal(readFileSync('/proc/net/route', 'utf8').trim().split('\n').length, 1);
  assert.throws(() => writeFileSync('/run/agentlane/test-marker', 'denied', { flag: 'wx' }), {
    code: 'EROFS',
  });
  function connect(host, port, request) {
    return new Promise((resolve, reject) => {
      const peer = createConnection({ host, port });
      peer.setTimeout(3000, () => peer.destroy(Error('timeout')));
      peer.once('error', reject);
      let data = '';
      peer.once('connect', () => {
        if (request) peer.write(request);
        else peer.end();
      });
      peer.on('data', (chunk) => (data += chunk));
      peer.once('end', () => resolve(data));
    });
  }
  // No interface or route exists for either address. Refuse a timeout or a
  // refused TCP connection as evidence of kernel-level unreachability.
  for (const host of [address, '169.254.169.254']) {
    await assert.rejects(connect(host, 443), { code: 'ENETUNREACH' });
  }
  const socket = createSocket('udp4');
  try {
    await assert.rejects(
      new Promise((ok, fail) => socket.send('synthetic', 53, address, (e) => (e ? fail(e) : ok()))),
      { code: 'ENETUNREACH' },
    );
  } finally {
    socket.close();
  }
  const denied = await connect(
    '127.0.0.1',
    8080,
    'CONNECT unlisted.agentlane-fixture.org:443 HTTP/1.1\r\nHost: unlisted.agentlane-fixture.org:443\r\n\r\n',
  );
  assert.match(denied, /^HTTP\/1\.1 403 Forbidden/);
  writeFileSync(
    '/tmp/job.json',
    JSON.stringify({
      id: 'private-test',
      path: '/',
      timeoutMs: 60000,
      fields: [{ name: 'title', type: 'string', role: 'heading' }],
    }),
    { mode: 0o600 },
  );
  console.log(
    JSON.stringify({
      offHostRoutes: 0,
      loopbackOnly: true,
      readOnlySocketMount: true,
      directTcp: 'ENETUNREACH',
      metadataTcp: 'ENETUNREACH',
      udp53: 'ENETUNREACH',
      unlistedConnect: 403,
    }),
  );
} else if (mode === 'orchestrate' && image && toolsImage && gateway && process.argv.length === 6) {
  const project = 'al-private-' + randomUUID();
  const context = process.env.AGENTLANE_DOCKER_CONTEXT || 'desktop-linux';
  const directory = mkdtempSync(join(tmpdir(), project + '-'));
  const file = join(directory, 'fleet.json'),
    override = join(directory, 'override.yaml');
  const script = fileURLToPath(import.meta.url);
  const cycles = Number(process.env.AGENTLANE_PRIVATE_CYCLES || 240);
  const intervalMs = Number(process.env.AGENTLANE_PRIVATE_INTERVAL_MS || 120000);
  if (
    !Number.isInteger(cycles) ||
    cycles < 2 ||
    cycles > 300 ||
    !Number.isInteger(intervalMs) ||
    intervalMs < 100 ||
    intervalMs > 300000
  )
    throw Error('Invalid endurance bounds');
  const report = {
    schema: 1,
    status: 'running',
    started: new Date().toISOString(),
    cycles,
    intervalMs,
    project,
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    samples: [],
    failures: [],
    completed: 0,
    duplicatesPrevented: 0,
    hostGaps: [],
  };
  mkdirSync(resolve('artifacts/platform'), { recursive: true });
  const path = resolve('artifacts/platform', project + '-endurance.json');
  console.log(
    JSON.stringify({ event: 'private_endurance_report', path: project + '-endurance.json' }),
  );
  const save = () => {
    writeFileSync(path + '.tmp', JSON.stringify(report, null, 2) + '\n');
    renameSync(path + '.tmp', path);
  };
  const stopController = new AbortController();
  const stop = () => stopController.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  save();
  const container = project + '-tls',
    test = join(directory, 'test');
  const docker = (args, options = {}) => {
    const result = execFileSync('docker', ['--context', context, ...args], {
      timeout: 90000,
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, AGENTLANE_FLEET_CONFIG: file },
      ...options,
    });
    return typeof result === 'string' ? result.trim() : result;
  };
  const compose = (...args) =>
    docker([
      'compose',
      '--env-file',
      '/dev/null',
      '-p',
      project,
      '-f',
      resolve('deploy/worker/compose.yaml'),
      '-f',
      override,
      ...args,
    ]);
  const id = (tag) => docker(['image', 'inspect', '--format', '{{.Id}}', tag]);
  const inspect = (name, field) =>
    JSON.parse(docker(['inspect', '--format', '{{json .' + field + '}}', name]));
  const runtime = [
    '--cap-drop',
    'ALL',
    '--read-only',
    '--security-opt',
    'no-new-privileges:true',
    '--memory',
    '192m',
    '--cpus',
    '0.5',
    '--pids-limit',
    '32',
  ];
  const mount = (src, dst) => [
    '--mount',
    'type=bind,source=' + src + ',target=' + dst + ',readonly',
  ];
  const cleanup = [];
  let running = false,
    created = false;
  try {
    // This fixture expects local Docker and never configures a remote daemon.
    assert.match(
      docker(['context', 'inspect', context, '-f', '{{.Endpoints.docker.Host}}']),
      /^unix:\/\//,
    );
    const workerImage = id(image),
      gatewayImage = id(gateway),
      helperImage = id(toolsImage);
    assert.equal(new Set([workerImage, gatewayImage, helperImage]).size, 3);
    mkdirSync(test);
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
        join(test, 'key.pem'),
        '-out',
        join(test, 'cert.pem'),
        '-subj',
        '/CN=' + site,
        '-addext',
        'subjectAltName=DNS:' + site,
      ],
      { stdio: 'ignore' },
    );
    chmodSync(join(test, 'key.pem'), 0o444);
    writeFileSync(
      file,
      JSON.stringify({
        tenant: 'controlled',
        origin: hostname,
        proxy: 'http://egress:8080',
        directory: '/state/fleet',
        capacity: 1,
        paths: ['/', '/delayed'],
        leaseMs: 3000,
      }),
      { mode: 0o444 },
    );
    // This override only adds the probe script and test DNS mapping and removes
    // real egress internet access. The service commands and security settings
    // are those of the checked-in deployment.
    writeFileSync(
      override,
      `services:
  worker:
    image: ${JSON.stringify(image)}
    volumes: [${JSON.stringify(script + ':/probe.mjs:ro')}]
  egress:
    image: ${JSON.stringify(gateway)}
    extra_hosts: [${JSON.stringify(site + ':' + address)}]
    networks: !reset []
    network_mode: none
networks: !reset {}
`,
    );
    const spec = JSON.parse(compose('config', '--format', 'json'));
    assert.equal(spec.services.worker.network_mode, 'none');
    assert.equal(spec.services.egress.network_mode, 'none');
    created = true;
    compose('up', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '45', 'egress');
    const egress = compose('ps', '-q', 'egress');
    assert.equal(inspect(egress, 'Image'), gatewayImage);
    assert.deepEqual(inspect(egress, 'HostConfig.CapDrop'), ['ALL']);
    assert.equal(inspect(egress, 'Config.User'), '1000:1000');
    assert.equal(inspect(egress, 'HostConfig.ReadonlyRootfs'), true);
    docker([
      'exec',
      egress,
      'node',
      '-e',
      "const fs=require('node:fs'); for(const path of ['/app/artifacts/isolated','/app/node_modules/playwright','/usr/local/bin/npm'])if(fs.existsSync(path))process.exit(1)",
    ]);
    assert.equal(inspect(egress, 'HostConfig.NetworkMode'), 'none');
    const namespace = ['--network', 'container:' + egress];
    docker([
      'run',
      '--rm',
      ...namespace,
      ...runtime,
      '--user',
      '0',
      '--cap-add',
      'NET_ADMIN',
      toolsImage,
      'ip',
      'address',
      'add',
      address + '/32',
      'dev',
      'lo',
    ]);
    docker([
      'run',
      '--name',
      container,
      '-d',
      ...namespace,
      ...runtime,
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=4m',
      ...mount(test, '/test'),
      ...mount(script, '/probe.mjs'),
      toolsImage,
      'node',
      '/probe.mjs',
      'serve',
    ]);
    running = true;
    for (let i = 0; i < 50; i++) {
      if (docker(['logs', container]).includes('fixture_ready')) break;
      await delay(100);
    }
    assert.match(docker(['logs', container]), /fixture_ready/);
    compose(
      'run',
      '-T',
      '--no-deps',
      '--rm',
      '--pull',
      'never',
      'worker',
      'node',
      'scripts/fleet.mjs',
      'init',
      configPath,
    );
    compose('up', '--no-build', '--pull', 'never', '--detach', 'worker');
    let worker = compose('ps', '-q', 'worker');
    assert.equal(inspect(worker, 'Image'), workerImage);
    assert.deepEqual(inspect(worker, 'HostConfig.CapDrop'), ['ALL']);
    assert.equal(inspect(worker, 'HostConfig.NetworkMode'), 'none');
    assert.equal(inspect(worker, 'HostConfig.ReadonlyRootfs'), true);
    assert.equal(inspect(worker, 'Config.User'), '1000:1000');
    // Only a test certificate enters the worker tmpfs, never the server key.
    const db = docker(
      [
        'run',
        '--rm',
        '--network',
        'none',
        ...runtime,
        '--tmpfs',
        '/tmp:rw,nosuid,nodev,size=8m',
        ...mount(join(test, 'cert.pem'), '/cert.pem'),
        toolsImage,
        'sh',
        '-ec',
        'mkdir /tmp/db; certutil -N -d sql:/tmp/db --empty-password; certutil -A -d sql:/tmp/db -n fixture -t C,, -i /cert.pem; tar -cf - -C /tmp/db cert9.db key4.db pkcs11.txt',
      ],
      { encoding: null },
    );
    docker(
      ['exec', '-i', worker, 'sh', '-ec', 'mkdir -p /tmp/.pki/nssdb; tar -xf - -C /tmp/.pki/nssdb'],
      { input: db },
    );
    const receipt = JSON.parse(docker(['exec', worker, 'node', '/probe.mjs', 'probe']));
    const cli = (action, ...args) =>
      JSON.parse(
        docker(['exec', worker, 'node', 'scripts/fleet.mjs', action, configPath, ...args]),
      );
    report.workerImage = workerImage;
    report.gatewayImage = gatewayImage;
    report.helperImage = helperImage;
    report.substrate = JSON.parse(docker(['version', '--format', '{{json .Server}}']));
    report.security = receipt;
    report.limits = { cpus: 2, memoryBytes: 2147483648, pids: 256, slots: 1, networkMode: 'none' };
    save();
    const ledger = () => JSON.parse(docker(['exec', container, 'cat', '/tmp/ledger']));
    const submit = (id, path = '/') => {
      const text = JSON.stringify({
        id,
        path,
        timeoutMs: 60000,
        fields: [{ name: 'title', type: 'string', role: 'heading' }],
      });
      docker(
        [
          'exec',
          '-i',
          worker,
          'sh',
          '-ec',
          'cat > /tmp/endurance-job.json; chmod 600 /tmp/endurance-job.json',
        ],
        { input: text },
      );
      return cli('submit', '/tmp/endurance-job.json');
    };
    const terminal = async (jobId) => {
      for (let i = 0; i < 150; i++) {
        const job = cli('status', jobId);
        if (['succeeded', 'failed', 'unknown', 'cancelled'].includes(job.state)) return job;
        await delay(400);
      }
      throw Error('job terminal timeout');
    };
    // Receipt establishes the request reached the controlled service before kill.
    submit('interrupted-read', '/delayed');
    for (let i = 0; i < 100; i++) {
      try {
        if (ledger().length === 1) break;
      } catch {}
      await delay(100);
    }
    assert.equal(ledger().length, 1);
    compose('kill', '-s', 'SIGKILL', 'worker');
    compose('up', '--no-build', '--pull', 'never', '--detach', 'worker');
    worker = compose('ps', '-q', 'worker');
    docker(
      ['exec', '-i', worker, 'sh', '-ec', 'mkdir -p /tmp/.pki/nssdb; tar -xf - -C /tmp/.pki/nssdb'],
      { input: db },
    );
    const interrupted = await terminal('interrupted-read');
    assert.equal(interrupted.state, 'unknown');
    await delay(1000);
    assert.equal(ledger().length, 1);
    const evidenceDigest = createHash('sha256').update(JSON.stringify(ledger())).digest('hex');
    const resolution = {
      id: 'interrupted-read',
      outcome: 'failed',
      attempt: interrupted.attempt,
      epoch: interrupted.epoch,
      evidenceDigest,
    };
    docker(
      [
        'exec',
        '-i',
        worker,
        'sh',
        '-ec',
        'cat > /tmp/reconcile.json; chmod 600 /tmp/reconcile.json',
      ],
      { input: JSON.stringify(resolution) },
    );
    cli('reconcile', '/tmp/reconcile.json');
    assert.equal(cli('status', 'interrupted-read').state, 'failed');
    report.recovery = {
      requestReachedFixture: true,
      unknownPreserved: true,
      duplicateRequests: 0,
      resolution,
    };
    save();
    const began = Date.now();
    let next = began;
    for (let cycle = 0; cycle < cycles; cycle++) {
      stopController.signal.throwIfAborted();
      if (Date.now() < next)
        await delay(next - Date.now(), undefined, { signal: stopController.signal });
      const at = Date.now();
      if (at - next > 10000) report.hostGaps.push({ cycle, delayMs: at - next });
      const id = 'private-cycle-' + cycle;
      submit(id);
      submit(id);
      const job = await terminal(id);
      assert.equal(job.state, 'succeeded');
      const expected = cycle + 2;
      assert.deepEqual(cli('result', id).result, { title: 'Private gateway event ' + expected });
      const entries = ledger();
      assert.equal(entries.length, expected);
      assert.equal(entries.filter((e) => e.path === '/delayed').length, 1);
      report.completed++;
      report.duplicatesPrevented++;
      const metrics = docker(['exec', worker, 'node', 'scripts/fleet.mjs', 'metrics', configPath]);
      assert(
        !metrics.includes(id) && !metrics.includes(site) && !metrics.includes('interrupted-read'),
      );
      const lines = new Set(metrics.split('\n'));
      assert(lines.has('agentlane_fleet_jobs{state="succeeded"} ' + report.completed));
      assert(
        lines.has('agentlane_fleet_lifecycle_events_total{event="recovery_after_dispatch"} 1'),
      );
      report.metricsChecks = report.completed;
      const monitor = cli('monitor');
      const observedJobRows = monitor.jobs.length;
      delete monitor.jobs;
      report.samples.push({
        id,
        observedJobRows,
        orchestratorRss: process.memoryUsage().rss,
        cgroup: JSON.parse(
          docker([
            'exec',
            worker,
            'node',
            '--input-type=module',
            '-e',
            "import fs from 'node:fs';const o={};for(const n of ['memory.current','memory.peak','memory.events','cpu.stat','cpu.pressure','memory.pressure','pids.current'])try{o[n]=fs.readFileSync('/sys/fs/cgroup/'+n,'utf8').trim()}catch{};console.log(JSON.stringify(o))",
          ]),
        ),
        cycle,
        at: new Date(at).toISOString(),
        elapsedMs: Date.now() - at,
        ledgerEntries: entries.length,
        monitor,
      });
      save();
      console.log(
        JSON.stringify({ event: 'private_endurance_cycle', cycle, completed: report.completed }),
      );
      next = Math.max(next + intervalMs, at + intervalMs);
    }
    if (cycles >= 240 && intervalMs >= 120000) {
      const remaining = began + cycles * intervalMs - Date.now();
      if (remaining > 0) await delay(remaining, undefined, { signal: stopController.signal });
    }
    report.ledger = ledger();
    report.finished = new Date().toISOString();
    report.elapsedMs = Date.now() - began;
    report.status = 'cleaning';
    save();
    cleanup.push({
      workerImage,
      gatewayImage,
      helperImage,
      ...receipt,
      verifiedExtractions: cycles,
      mainDocumentRequests: cycles + 1,
      externalNetwork: false,
    });
  } catch (error) {
    report.status = 'failed';
    report.failures.push({
      code: error.code || error.name,
      step: report.completed,
    });
    save();
    throw error;
  } finally {
    try {
      if (running) docker(['rm', '-f', container]);
    } finally {
      if (created) compose('down', '--volumes', '--timeout', '8');
      rmSync(directory, { recursive: true, force: true });
      process.removeListener('SIGTERM', stop);
      process.removeListener('SIGINT', stop);
      report.cleanup = true;
      if (report.status === 'cleaning') report.status = 'passed';
      save();
    }
  }
  console.log(JSON.stringify({ ...cleanup[0], cleanup: true }));
} else throw Error('Use orchestrate WORKER_IMAGE FIXTURE_IMAGE GATEWAY_IMAGE');
