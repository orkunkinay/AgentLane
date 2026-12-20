// Qualify the real Compose worker in a disposable project. Only the synthetic
// server's private network namespace receives a test address. Neither runtime
// container gets networking capabilities, certificates are temporary test data.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:https';
import { createConnection } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [mode, image, egressImage, toolsImage] = process.argv.slice(2);
const site = 'positive.agentlane-fixture.org',
  address = '11.0.0.1';
const configPath = '/config/fleet.json';
const hostname = 'https://' + site;
const recordsMode = mode === 'orchestrate-records';
const markerPrefix = 'page_canary_';
function assertNoFixtureContent(text) {
  if (
    typeof text !== 'string' ||
    [markerPrefix, 'North Hall', 'South Hall', 'Jazz'].some((label) => text.includes(label))
  )
    throw Error('Unexpected fixture content in routine diagnostics');
}
export function checkFixtureLogs(role, result) {
  // Check both streams while keeping raw diagnostics out of failure receipts.
  if (!['worker', 'egress'].includes(role) || result.error || result.signal || result.status !== 0)
    throw Error('Missing container logs');
  assertNoFixtureContent(result.stdout);
  assertNoFixtureContent(result.stderr);
  const expected = role === 'worker' ? 'worker.settled' : 'egress_ready';
  if (
    !(result.stdout + '\n' + result.stderr).split('\n').some((line) => {
      try {
        return JSON.parse(line).event === expected;
      } catch {
        return false;
      }
    })
  )
    throw Error('Missing expected container event');
  return {
    stdoutBytes: Buffer.byteLength(result.stdout),
    stderrBytes: Buffer.byteLength(result.stderr),
    event: expected,
  };
}
export function articleJob(id, path) {
  if (
    typeof id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
    !['/events', '/events-incomplete'].includes(path)
  )
    throw Error('Invalid article fixture job');
  return {
    id,
    path,
    timeoutMs: 30000,
    records: { container: 'article', limit: 2 },
    fields: [
      { name: 'title', role: 'heading', type: 'string' },
      { name: 'venue', role: 'text', type: 'string', prefix: 'Venue' },
      { name: 'price', role: 'text', type: 'number', prefix: 'Price' },
      { name: 'date', role: 'text', type: 'string', prefix: 'Date' },
    ],
  };
}
export function articleHTML(path) {
  if (!['/events', '/events-incomplete'].includes(path)) return undefined;
  const venue = path === '/events' ? '<p>Venue South Hall</p>' : '';
  return (
    '<!doctype html><style>body{font:16px system-ui}article{padding:8px;margin:8px;border:1px solid #888}h2,p{margin:4px}</style><h1>Event listing fixture</h1><article><h2>Jazz</h2><p>Venue North Hall</p><p>Price 12</p><p>Date 2026-12-20</p></article><article><h2>Jazz</h2><p>Date 2026-12-21</p><p>Price 19</p>' +
    venue +
    '</article>'
  );
}
const entry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (!entry) {
  // Pure fixture recipes can be imported by bounded unit tests.
} else if (mode === 'record-job') {
  console.log(JSON.stringify(articleJob(image, egressImage)));
} else if (mode === 'storage-probe') {
  // Only mounted into this test project. The service and writers are stopped.
  const directory = '/state/fleet';
  const files = readdirSync(directory, { withFileTypes: true }).filter((entry) =>
    /^fleet\.sqlite(?:-wal|-journal|-shm)?$/.test(entry.name),
  );
  if (
    !files.some((entry) => entry.name === 'fleet.sqlite') ||
    files.some((entry) => !entry.isFile())
  )
    throw Error('Missing fixture store');
  const present = files.some((entry) =>
    readFileSync(join(directory, entry.name)).includes(markerPrefix),
  );
  console.log(JSON.stringify({ files: files.length, present, at: Date.now() }));
} else if (mode === 'serve') {
  const title = readFileSync('/test/title', 'utf8');
  if (!/^page_canary_[0-9a-f-]{36}$/.test(title)) throw Error('Missing fixture marker');
  let hits = 0;
  const entries = [];
  let upgrades = 0;
  writeFileSync('/tmp/network-ledger', JSON.stringify({ entries, upgrades }));
  const server = createServer(
    { cert: readFileSync('/test/cert.pem'), key: readFileSync('/test/key.pem') },
    (req, res) => {
      entries.push({ path: req.url, host: req.headers.host, method: req.method });
      writeFileSync('/tmp/network-ledger', JSON.stringify({ entries, upgrades }));
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/outside' }).end();
        return;
      }
      if (req.url === '/asset-redirect') {
        res.writeHead(302, { location: 'https://denied.agentlane-fixture.org/secret' }).end();
        return;
      }
      if (req.url === '/worker.js') {
        res.setHeader('Content-Type', 'application/javascript');
        res.end(
          "fetch('https://denied.agentlane-fixture.org/worker-secret').catch(()=>{}).finally(()=>postMessage('worker settled'))",
        );
        return;
      }
      if (req.url === '/sw.js') {
        res.setHeader('Content-Type', 'application/javascript');
        res.end("self.addEventListener('fetch',()=>{})");
        return;
      }
      res.setHeader('Content-Type', 'text/html');
      const article = articleHTML(req.url);
      if (article !== undefined) {
        res.end(article);
        return;
      }
      if (req.url === '/network') {
        res.end(`<!doctype html><h1>Network fixture</h1><p id=status>Pending</p><iframe src="/outside"></iframe><iframe src="https://denied.agentlane-fixture.org/frame"></iframe><img src="/asset-redirect"><script>
      let results=[];const done=()=>{document.getElementById('status').textContent=results.join(' | ')};
      if(navigator.serviceWorker){try{navigator.serviceWorker.register('/sw.js').then(reg=>results.push(reg&&(reg.active||reg.installing||reg.waiting)?'sw unexpectedly registered':'sw blocked'),()=>results.push('sw blocked')).finally(done)}catch{results.push('sw blocked');done()}}else{results.push('sw unavailable');done()}
      const socket=new WebSocket('wss://positive.agentlane-fixture.org/socket');socket.onerror=()=>{results.push('ws blocked');done()};socket.onopen=()=>{results.push('ws unexpectedly opened');done()};socket.onclose=()=>{if(!results.includes('ws blocked')){results.push('ws blocked');done()}};
      const worker=new Worker('/worker.js');worker.onmessage=()=>{results.push('worker settled');done()};worker.onerror=()=>{results.push('worker refused');done()};
      </script>`);
        return;
      }
      res.end('<!doctype html><title>Venue</title><h1>' + title + '</h1>');
    },
  );
  server.on('upgrade', (req, socket) => {
    upgrades++;
    writeFileSync('/tmp/network-ledger', JSON.stringify({ entries, upgrades }));
    socket.destroy();
  });
  server.listen(443, address, () => console.log('fixture_ready'));
} else if (mode === 'browser-probe') {
  const { launchIsolated } = await import('/app/src/platform/isolated.js');
  const ctx = { check() {}, readRoles: ['heading', 'text'] };
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  let backend;
  try {
    backend = await launchIsolated({
      origin: hostname,
      proxy: config.proxy,
      allowedPaths: config.paths,
    });
    await backend.open(hostname + '/network', ctx);
    let names = '';
    for (let i = 0; i < 40; i++) {
      try {
        names = (await backend.read(ctx)).items.map((x) => x.name).join(' | ');
      } catch (error) {
        if (error.message !== 'Observation stale') throw error;
        await delay(100);
        continue;
      }
      if (
        /sw (blocked|unavailable)/.test(names) &&
        names.includes('ws blocked') &&
        /worker (settled|refused)/.test(names)
      )
        break;
      await delay(100);
    }
    assert(/sw (blocked|unavailable)/.test(names), names);
    assert(names.includes('ws blocked'), names);
    assert(!names.includes('unexpectedly'));
    const stats = backend.stats();
    await backend.close();
    backend = undefined;
    backend = await launchIsolated({
      origin: hostname,
      proxy: config.proxy,
      allowedPaths: config.paths,
    });
    await assert.rejects(backend.open(hostname + '/redirect', ctx));
    console.log(
      JSON.stringify({
        serviceWorkerOutcome: names.includes('sw blocked') ? 'blocked' : 'unavailable',
        webSocketBlocked: true,
        workerSettled: /worker (settled|refused)/.test(names),
        redirectRefused: true,
        stats,
      }),
    );
  } finally {
    await backend?.close();
  }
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
      new Promise((ok, fail) =>
        socket.send('synthetic', 443, address, (e) => (e ? fail(e) : ok())),
      ),
      { code: 'ENETUNREACH' },
    );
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
      udp443: 'ENETUNREACH',
      unlistedConnect: 403,
    }),
  );
} else if (
  (mode === 'orchestrate' || recordsMode) &&
  image &&
  toolsImage &&
  egressImage &&
  process.argv.length === 6
) {
  // The same file runs as a standalone probe inside the isolated namespace.
  // Only the host orchestrator sees a checkout and a report directory.
  const { createReportOutput, gitText } = await import('../../experiments/report-output.mjs');
  const output = createReportOutput(recordsMode ? 'private-network-records' : 'private-network');
  const project = 'al-network-' + randomUUID();
  const context = process.env.AGENTLANE_DOCKER_CONTEXT || 'desktop-linux';
  const directory = mkdtempSync(join(tmpdir(), project + '-'));
  const file = join(directory, 'fleet.json'),
    override = join(directory, 'override.yaml');
  const script = fileURLToPath(import.meta.url);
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
      sidecarImage = id(egressImage),
      gatewayImage = sidecarImage,
      helperImage = id(toolsImage);
    assert.equal(new Set([workerImage, gatewayImage, helperImage]).size, 3);
    mkdirSync(test);
    const title = markerPrefix + randomUUID();
    writeFileSync(join(test, 'title'), title, { mode: 0o444 });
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
        paths: [
          '/',
          '/network',
          '/redirect',
          ...(recordsMode ? ['/events', '/events-incomplete'] : []),
        ],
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
    image: ${JSON.stringify(egressImage)}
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
    const worker = compose('ps', '-q', 'worker');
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
    cli('submit', '/tmp/job.json');
    let state;
    for (let i = 0; i < 70; i++) {
      const job = cli('status', 'private-test');
      state = job.state;
      if (['succeeded', 'failed', 'unknown', 'cancelled'].includes(state)) break;
      await delay(400);
    }
    assert.equal(state, 'succeeded');
    if (cli('result', 'private-test').result?.title !== title)
      throw Error('Wrong private extraction');
    let articleRecords;
    if (recordsMode) {
      const terminal = async (id) => {
        for (let attempt = 0; attempt < 90; attempt++) {
          const row = cli('status', id);
          if (['succeeded', 'failed', 'unknown', 'cancelled'].includes(row.state)) return row;
          await delay(250);
        }
        throw Error('Article fixture deadline');
      };
      const submitArticle = (id, path) => {
        docker(
          [
            'exec',
            '-i',
            worker,
            'sh',
            '-ec',
            'cat > /tmp/article-job.json; chmod 600 /tmp/article-job.json',
          ],
          { input: JSON.stringify(articleJob(id, path)) },
        );
        const first = cli('submit', '/tmp/article-job.json');
        const duplicate = cli('submit', '/tmp/article-job.json');
        assert.equal(first.id, duplicate.id);
      };
      submitArticle('records-valid', '/events');
      assert.equal((await terminal('records-valid')).state, 'succeeded');
      const result = cli('result', 'records-valid').result;
      assert.deepEqual(result, {
        extent: 'viewport',
        records: [
          { title: 'Jazz', venue: 'North Hall', price: 12, date: '2026-12-20' },
          { title: 'Jazz', venue: 'South Hall', price: 19, date: '2026-12-21' },
        ],
      });
      cli('submit', '/tmp/article-job.json');
      assert.equal(cli('status', 'records-valid').state, 'succeeded');
      submitArticle('records-incomplete', '/events-incomplete');
      assert.equal((await terminal('records-incomplete')).state, 'failed');
      const failed = cli('result', 'records-incomplete').result;
      assert.deepEqual(failed, { failure: 'FIELDS_NOT_READY' });
      assert(!Object.hasOwn(failed, 'records'));
      cli('submit', '/tmp/article-job.json');
      assert.equal(cli('status', 'records-incomplete').state, 'failed');
      const monitor = cli('monitor');
      assert(!/Jazz|North Hall|South Hall/.test(JSON.stringify(monitor)));
      const observed = JSON.parse(docker(['exec', container, 'cat', '/tmp/network-ledger']));
      assert.equal(observed.entries.filter((e) => e.path === '/events').length, 1);
      assert.equal(observed.entries.filter((e) => e.path === '/events-incomplete').length, 1);
      articleRecords = {
        verifiedRecords: 2,
        repeatedTitlePreserved: true,
        fieldOrderIndependent: true,
        duplicateSubmissionsSuppressed: true,
        incompleteState: 'failed',
        incompleteResult: failed,
        articleDocumentRequests: 2,
        monitor,
      };
    }
    const browser = JSON.parse(docker(['exec', worker, 'node', '/probe.mjs', 'browser-probe']));
    const ledger = JSON.parse(docker(['exec', container, 'cat', '/tmp/network-ledger']));
    assert.equal(ledger.upgrades, 0);
    assert.equal(
      ledger.entries.filter(
        (e) => e.path === '/outside' || e.path === '/sw.js' || e.host.startsWith('denied.'),
      ).length,
      0,
    );
    assert.equal(ledger.entries.filter((e) => e.path === '/worker.js').length, 1);
    const projections = [
      cli('status', 'private-test'),
      cli('health'),
      cli('monitor'),
      cli('timeline', 'private-test'),
      cli('retention'),
      docker(['exec', worker, 'node', 'scripts/fleet.mjs', 'metrics', configPath]),
    ];
    for (const value of projections) assertNoFixtureContent(JSON.stringify(value));
    assert.equal(cli('pause').paused, true);
    compose('stop', '--timeout', '8', 'worker');
    compose('stop', '--timeout', '8', 'egress');
    const logs = (role, target) =>
      checkFixtureLogs(
        role,
        spawnSync('docker', ['--context', context, 'logs', target], {
          encoding: 'utf8',
          timeout: 30000,
          maxBuffer: 4 * 1024 * 1024,
        }),
      );
    const workerLogs = logs('worker', worker),
      gatewayLogs = logs('egress', egress);
    const offline = (...args) =>
      JSON.parse(
        compose('run', '-T', '--no-deps', '--rm', '--pull', 'never', 'worker', 'node', ...args),
      );
    const before = offline('/probe.mjs', 'storage-probe');
    assert.equal(before.present, true);
    const purge = offline('scripts/fleet.mjs', 'purge', configPath, String(before.at), '0');
    assert.equal(purge.checkpointPending, false);
    assert.equal(purge.disposed, recordsMode ? 3 : 1);
    const after = offline('/probe.mjs', 'storage-probe');
    assert.equal(after.present, false);
    const retired = offline('scripts/fleet.mjs', 'result', configPath, 'private-test');
    assert.equal(retired.state, 'succeeded');
    assert.equal(retired.result, null);
    assert.equal(retired.payload, null);
    const privacy = {
      workerLogs,
      gatewayLogs,
      checkedProjections: projections.length,
      privateResultVerified: true,
      retainedId: true,
      before,
      after,
      purge,
    };
    const beforeRefusal = ledger.entries.length;
    assert.throws(() =>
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
        'work',
        configPath,
        '--private-egress',
      ),
    );
    assert.equal(
      JSON.parse(docker(['exec', container, 'cat', '/tmp/network-ledger'])).entries.length,
      beforeRefusal,
    );
    cleanup.push({
      browser,
      ledger,
      sidecarImage,
      privacy,
      gatewayUnavailableRefused: true,
      ...(articleRecords ? { articleRecords } : {}),
    });
    cleanup.push({
      workerImage,
      gatewayImage,
      helperImage,
      ...receipt,
      verifiedExtractions: recordsMode ? 2 : 1,
      mainDocumentRequests: ledger.entries.filter((e) =>
        ['/', '/network', '/redirect', '/events', '/events-incomplete'].includes(e.path),
      ).length,
      allFixtureHTTPRequests: ledger.entries.length,
      externalNetwork: false,
    });
  } finally {
    try {
      if (running) docker(['rm', '-f', container]);
    } finally {
      if (created) compose('down', '--volumes', '--timeout', '8');
      rmSync(directory, { recursive: true, force: true });
    }
  }
  const result = {
    schema: 1,
    at: new Date().toISOString(),
    revision: gitText(['rev-parse', 'HEAD']),
    harnessSha256: createHash('sha256').update(readFileSync(script)).digest('hex'),
    ...cleanup[0],
    ...cleanup[1],
    cleanup: true,
  };
  assertNoFixtureContent(JSON.stringify(result));
  output.write(result);
  console.log(JSON.stringify(result));
} else
  throw Error(
    'Use orchestrate or orchestrate-records WORKER_IMAGE GATEWAY_IMAGE FIXTURE_IMAGE; record-job ID PATH prints a recipe',
  );
