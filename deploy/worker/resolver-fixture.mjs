// Opt-in offline resolver qualification. Importing this module has no side effects.
import assert from 'node:assert/strict';
import { createServer as httpServer } from 'node:http';
import { createServer as tlsServer, connect as tlsConnect } from 'node:tls';
import { createConnection } from 'node:net';
import { createSocket } from 'node:dgram';
import { networkInterfaces, tmpdir } from 'node:os';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  chmodSync,
  rmSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
export const site = 'resolver.agentlane-fixture.org';
export const address = '11.0.0.1';
export const modes = ['public', 'mixed', 'private', 'flip'];
export function dnsAnswer(packet, mode, publicQueries = 0) {
  if (
    !Buffer.isBuffer(packet) ||
    packet.length < 17 ||
    packet.length > 512 ||
    !modes.includes(mode)
  )
    throw Error('Invalid synthetic DNS packet');
  if (packet.readUInt16BE(4) !== 1 || packet.readUInt16BE(2) & 0xf800)
    throw Error('Invalid DNS question');
  let offset = 12;
  const labels = [];
  for (;;) {
    const size = packet[offset++];
    if (size === 0) break;
    if (!size || size > 63 || offset + size > packet.length) throw Error('Invalid DNS labels');
    labels.push(packet.subarray(offset, offset + size).toString('ascii'));
    offset += size;
  }
  if (offset + 4 !== packet.length || packet.readUInt16BE(offset + 2) !== 1)
    throw Error('Invalid DNS question framing');
  const type = packet.readUInt16BE(offset),
    name = labels.join('.').toLowerCase();
  const ips =
    name === site && type === 1
      ? mode === 'mixed'
        ? [address, '127.0.0.1']
        : mode === 'private' || (mode === 'flip' && publicQueries > 0)
          ? ['127.0.0.1']
          : [address]
      : [];
  const header = Buffer.alloc(12);
  packet.copy(header, 0, 0, 2);
  header.writeUInt16BE(name === site ? 0x8500 : 0x8503, 2);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(ips.length, 6);
  const answers = ips.map((ip) => {
    const row = Buffer.from([
      0xc0,
      0x0c,
      0,
      1,
      0,
      1,
      0,
      0,
      0,
      0,
      0,
      4,
      ...ip.split('.').map(Number),
    ]);
    return row;
  });
  return {
    response: Buffer.concat([header, packet.subarray(12), ...answers]),
    type,
    name,
    publicAnswer: ips.includes(address),
    addresses: ips,
  };
}
export function assertPrivateNamespace() {
  if (
    process.platform !== 'linux' ||
    !existsSync('/.dockerenv') ||
    process.env.AGENTLANE_RESOLVER_FIXTURE !== 'private-offline-v1' ||
    Object.keys(networkInterfaces()).some((name) => name !== 'lo') ||
    readFileSync('/proc/net/route', 'utf8')
      .trim()
      .split('\n')
      .slice(1)
      .some((line) => {
        const fields = line.trim().split(/\s+/);
        return fields[0] !== 'lo' || fields[1] === '00000000';
      })
  )
    throw Error('Dedicated network-none fixture required');
}
async function serve() {
  assertPrivateNamespace();
  let mode = 'public',
    publicQueries = 0;
  const ledger = { queries: [], tls: 0, bytes: 0 };
  const save = () =>
    writeFileSync('/tmp/resolver-ledger.json', JSON.stringify(ledger), { mode: 0o644 });
  const dns = createSocket('udp4');
  dns.on('message', (packet, remote) => {
    try {
      const result = dnsAnswer(packet, mode, publicQueries);
      ledger.queries.push({
        mode,
        type: result.type,
        name: result.name,
        answers: result.addresses,
      });
      if (result.type === 1 && result.name === site) publicQueries++;
      save();
      dns.send(result.response, remote.port, remote.address);
    } catch {
      /* Malformed synthetic requests receive no response. */
    }
  });
  const control = httpServer((req, res) => {
    const selected = req.url?.slice(1);
    if (req.method !== 'POST' || !modes.includes(selected)) return res.writeHead(400).end();
    mode = selected;
    publicQueries = 0;
    res.end('ready');
  });
  const tls = tlsServer(
    { key: readFileSync('/test/key.pem'), cert: readFileSync('/test/cert.pem') },
    (socket) => {
      ledger.tls++;
      save();
      socket.on('data', (chunk) => {
        ledger.bytes += chunk.length;
        save();
        socket.write(chunk);
      });
      socket.on('error', () => {});
    },
  );
  tls.on('tlsClientError', () => {});
  await Promise.all([
    new Promise((r) => dns.bind(53, '127.0.0.1', r)),
    new Promise((r) => control.listen(9090, '127.0.0.1', r)),
    new Promise((r) => tls.listen(443, address, r)),
  ]);
  save();
  console.log(JSON.stringify({ event: 'resolver_fixture_ready' }));
}
async function tunnel() {
  const files = readdirSync('/run/agentlane').filter((name) => /^[a-f0-9]{32}\.sock$/.test(name));
  assert.equal(files.length, 1);
  const socket = createConnection({ path: '/run/agentlane/' + files[0] });
  socket.setTimeout(7000, () => socket.destroy(Error('Fixture tunnel timeout')));
  return new Promise((ok, fail) => {
    let header = Buffer.alloc(0);
    socket.once('error', fail);
    socket.once('connect', () =>
      socket.write(`CONNECT ${site}:443 HTTP/1.1\r\nHost: ${site}:443\r\n\r\n`),
    );
    const data = (chunk) => {
      header = Buffer.concat([header, chunk]);
      if (header.length > 4096) return socket.destroy(Error('Unexpected proxy frame'));
      const end = header.indexOf('\r\n\r\n');
      if (end < 0) return;
      if (
        end + 4 !== header.length ||
        !/^HTTP\/1\.1 (?:200 Connection Established|403 Forbidden)\r\n/.test(header.toString())
      )
        return socket.destroy(Error('Unexpected proxy response'));
      socket.removeListener('data', data);
      socket.removeListener('error', fail);
      ok({ socket, accepted: header.toString().startsWith('HTTP/1.1 200 ') });
    };
    socket.on('data', data);
  });
}
async function probe() {
  assertPrivateNamespace();
  const select = async (mode) =>
    assert.equal((await fetch('http://127.0.0.1:9090/' + mode, { method: 'POST' })).status, 200);
  const establish = async () => {
    const raw = await tunnel();
    assert(raw.accepted);
    return new Promise((ok, fail) => {
      const socket = tlsConnect({
        socket: raw.socket,
        servername: site,
        ca: readFileSync('/test/cert.pem'),
      });
      socket.once('secureConnect', () => ok(socket));
      socket.once('error', fail);
    });
  };
  const echo = (socket) =>
    new Promise((ok, fail) => {
      socket.once('error', fail);
      socket.once('data', (bytes) => {
        socket.removeListener('error', fail);
        assert.equal(bytes.toString(), 'synthetic');
        ok();
      });
      socket.write('synthetic');
    });
  await select('public');
  const first = await establish();
  await echo(first);
  first.destroy();
  await select('mixed');
  const mixed = await tunnel();
  assert(!mixed.accepted);
  mixed.socket.destroy();
  await select('private');
  const denied = await tunnel();
  assert(!denied.accepted);
  denied.socket.destroy();
  await select('flip');
  const pinned = await establish();
  await echo(pinned);
  // The next A lookup now returns loopback. The established tunnel stays numeric.
  const changed = await tunnel();
  assert(!changed.accepted);
  changed.socket.destroy();
  await echo(pinned);
  pinned.destroy();
  const ledger = JSON.parse(readFileSync('/tmp/resolver-ledger.json'));
  assert.equal(ledger.tls, 2);
  const flip = ledger.queries.filter((q) => q.mode === 'flip' && q.type === 1);
  assert.deepEqual(
    flip.map((q) => q.answers),
    [[address], ['127.0.0.1']],
  );
  assert(ledger.queries.every((q) => q.name === site));
  console.log(
    JSON.stringify({
      passed: true,
      publicTls: true,
      mixedDenied: true,
      privateDenied: true,
      numericPinning: true,
      changedDnsDenied: true,
      ledger,
    }),
  );
}
async function orchestrate(gatewayImage, toolsImage) {
  for (const value of [gatewayImage, toolsImage])
    if (!/^sha256:[a-f0-9]{64}$/.test(value || ''))
      throw Error('Provide immutable local image IDs');
  const { createReportOutput, gitText } = await import('../../experiments/report-output.mjs');
  const output = createReportOutput('resolver');
  const report = {
    version: 1,
    recorded: new Date().toISOString(),
    revision: gitText(['rev-parse', 'HEAD']),
    gatewayImage,
    toolsImage,
    success: false,
  };
  const prefix = 'al-resolver-' + randomUUID(),
    dir = mkdtempSync(join(tmpdir(), prefix));
  const names = [prefix + '-namespace', prefix + '-server', prefix + '-gateway'];
  const created = [];
  const context = process.env.AGENTLANE_DOCKER_CONTEXT || 'desktop-linux';
  const docker = (args) =>
    execFileSync('docker', ['--context', context, ...args], {
      encoding: 'utf8',
      timeout: 60000,
      maxBuffer: 2 * 1024 * 1024,
    }).trim();
  const script = fileURLToPath(import.meta.url);
  try {
    report.stage = 'local-engine-verification';
    assert.match(
      docker(['context', 'inspect', context, '-f', '{{.Endpoints.docker.Host}}']),
      /^unix:\/\//,
    );
    report.stage = 'image-verification';
    for (const image of [gatewayImage, toolsImage])
      assert.equal(docker(['image', 'inspect', '--format', '{{.Architecture}}', image]), 'arm64');
    mkdirSync(join(dir, 'test'));
    mkdirSync(join(dir, 'gateway'), { mode: 0o700 });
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
        join(dir, 'test/key.pem'),
        '-out',
        join(dir, 'test/cert.pem'),
        '-subj',
        '/CN=' + site,
        '-addext',
        'subjectAltName=DNS:' + site,
      ],
      { stdio: 'ignore' },
    );
    chmodSync(join(dir, 'test/key.pem'), 0o444);
    writeFileSync(join(dir, 'resolv.conf'), 'nameserver 127.0.0.1\noptions attempts:1 timeout:1\n');
    writeFileSync(
      join(dir, 'fleet.json'),
      JSON.stringify({
        tenant: 'synthetic',
        origin: 'https://' + site,
        proxy: 'http://egress:8080',
        directory: '/state/fleet',
        capacity: 1,
        paths: ['/'],
      }),
    );
    const run = (name, args) => {
      created.push(name);
      docker(['run', '--pull', 'never', '-d', '--name', name, ...args]);
    };
    report.stage = 'namespace-setup';
    run(names[0], [
      '--network',
      'none',
      '--cap-drop',
      'ALL',
      '--user',
      '1000:1000',
      '--read-only',
      toolsImage,
      'sleep',
      '300',
    ]);
    docker([
      'run',
      '--pull',
      'never',
      '--rm',
      '--network',
      'container:' + names[0],
      '--cap-drop',
      'ALL',
      '--cap-add',
      'NET_ADMIN',
      '--user',
      '0:0',
      '--read-only',
      toolsImage,
      'ip',
      'addr',
      'add',
      address + '/32',
      'dev',
      'lo',
    ]);
    const common = [
      '--network',
      'container:' + names[0],
      '--read-only',
      '--security-opt',
      'no-new-privileges:true',
      '--cap-drop',
      'ALL',
      '--pids-limit',
      '64',
      '--memory',
      '128m',
      '--cpus',
      '0.5',
    ];
    report.stage = 'synthetic-server';
    run(names[1], [
      ...common,
      '--user',
      '0:0',
      '--cap-add',
      'NET_BIND_SERVICE',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=8m',
      '-e',
      'AGENTLANE_RESOLVER_FIXTURE=private-offline-v1',
      '-v',
      script + ':/probe.mjs:ro',
      '-v',
      join(dir, 'test') + ':/test:ro',
      '-v',
      join(dir, 'gateway') + ':/run/agentlane',
      gatewayImage,
      'node',
      '/probe.mjs',
      'serve',
    ]);
    for (let i = 0; i < 100; i++) {
      if (docker(['logs', names[1]]).includes('resolver_fixture_ready')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert(docker(['logs', names[1]]).includes('resolver_fixture_ready'));
    // Only this one-shot setup helper may change the disposable directory owner.
    docker([
      'run',
      '--pull',
      'never',
      '--rm',
      '--network',
      'none',
      '--cap-drop',
      'ALL',
      '--cap-add',
      'CHOWN',
      '--user',
      '0:0',
      '--read-only',
      '-v',
      join(dir, 'gateway') + ':/fixture',
      toolsImage,
      'chown',
      '1000:1000',
      '/fixture',
    ]);
    report.stage = 'gateway-startup';
    run(names[2], [
      ...common,
      '--user',
      '1000:1000',
      '-v',
      join(dir, 'resolv.conf') + ':/etc/resolv.conf:ro',
      '-v',
      join(dir, 'fleet.json') + ':/config/fleet.json:ro',
      '-v',
      join(dir, 'gateway') + ':/run/agentlane',
      gatewayImage,
    ]);
    for (let i = 0; i < 100; i++) {
      if (docker(['logs', names[2]]).includes('egress_ready')) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert(docker(['logs', names[2]]).includes('egress_ready'));
    report.stage = 'system-resolver-probe';
    const result = docker(['exec', '--user', '1000:1000', names[1], 'node', '/probe.mjs', 'probe']);
    report.result = JSON.parse(result);
    report.success = report.result.passed;
  } catch (error) {
    report.failure = 'RESOLVER_FIXTURE_FAILED';
    report.failureCode = error.code ?? null;
    report.failureStatus = error.status ?? null;
    report.logs = {};
    for (const name of created) {
      try {
        report.logs[name] = docker(['logs', name]).slice(-4096);
      } catch {}
    }
    process.exitCode = 1;
  } finally {
    report.cleanup = [];
    for (const name of created.reverse()) {
      try {
        docker(['rm', '-f', name]);
        report.cleanup.push({ name, removed: true });
      } catch {
        report.cleanup.push({ name, removed: false });
        report.success = false;
        process.exitCode = 1;
      }
    }
    try {
      if (existsSync(join(dir, 'gateway')))
        docker([
          'run',
          '--pull',
          'never',
          '--rm',
          '--network',
          'none',
          '--cap-drop',
          'ALL',
          '--cap-add',
          'CHOWN',
          '--user',
          '0:0',
          '--read-only',
          '-v',
          join(dir, 'gateway') + ':/fixture',
          toolsImage,
          'chown',
          process.getuid() + ':' + process.getgid(),
          '/fixture',
        ]);
      rmSync(dir, { recursive: true, force: true });
      report.temporaryFilesRemoved = true;
    } catch {
      report.temporaryFilesRemoved = false;
      report.success = false;
      process.exitCode = 1;
    }
    output.write(report);
  }
  console.log(JSON.stringify(report));
}
const entry = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (entry) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'serve' && args.length === 0) await serve();
  else if (mode === 'probe' && args.length === 0) await probe();
  else if (mode === 'orchestrate' && args.length === 2) await orchestrate(...args);
  else throw Error('Use orchestrate EGRESS_IMAGE_ID TOOLS_IMAGE_ID');
}
