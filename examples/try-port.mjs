// Optional Docker example. Pull the exact fixture image in PORT.md before running.
// The supervisor owns Chrome. The disposable Python client receives two pipes.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { connectChrome } from 'agentlane/platform';
import { createPort } from 'agentlane/port';
import { eventPolicy } from './event-details.mjs';
import { withTestChrome } from './test-chrome.mjs';

const image = (await readFile(new URL('./port-image.txt', import.meta.url), 'utf8')).trim();
assert.match(image, /^cgr\.dev\/chainguard\/python@sha256:[a-f0-9]{64}$/);
const context =
  process.env.AGENTLANE_DOCKER_CONTEXT ||
  (process.platform === 'darwin' ? 'desktop-linux' : 'default');
if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(context))
  throw Error('Choose a local Docker context');
const socket = execFileSync(
  'docker',
  ['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}'],
  {
    encoding: 'utf8',
    timeout: 10000,
  },
).trim();
if (!socket.startsWith('unix:///')) throw Error('Use a local Docker daemon');

// Pass the trusted demonstration program by value. No host directory, profile,
// application value, credential or Docker socket is mounted in the container.
const client = await readFile(
  new URL('../integrations/python/agentlane_port.py', import.meta.url),
  'utf8',
);
const program =
  client +
  `
import errno, os, socket
assert os.geteuid() == 65532
# Linux may pre-create disabled tunnel devices, even with network mode none.
for _, name in socket.if_nameindex():
    with open("/sys/class/net/" + name + "/flags") as flags:
        assert name == "lo" or int(flags.read(), 16) & 1 == 0
with open("/proc/net/route") as routes:
    assert all(row.split()[0] == "lo" for row in routes.readlines()[1:])
if os.path.exists("/proc/net/ipv6_route"):
    with open("/proc/net/ipv6_route") as routes:
        assert all(row.split()[-1] == "lo" for row in routes)
# Under amd64 translation statvfs can disagree with the kernel mount flags.
# Check the mount and the actual refusal independently. This fixture has no mounts from the host.
with open("/proc/self/mountinfo") as table:
    root = [parts[5].split(",") for parts in map(str.split, table) if parts[4] == "/"]
assert len(root) == 1 and "ro" in root[0] and "rw" not in root[0]
try:
    with open("/tmp/.agentlane-readonly-test", "xb"):
        raise AssertionError("Unexpected writable filesystem")
except OSError as failure:
    assert failure.errno == errno.EROFS
assert not any(name.startswith(("AGENTLANE_", "DOCKER_")) for name in os.environ)
with open("/proc/self/status") as status:
    props = dict(line.split(":", 1) for line in status if ":" in line)
assert int(props["CapEff"], 16) == 0 and int(props["NoNewPrivs"]) == 1

port = AgentLanePort()
def denied(alias):
    try:
        port.request(alias)
    except PortError as e:
        assert e.code == "DENIED" and not e.may_have_executed
    else:
        raise AssertionError("Expected a denial")

assert port.request("begin") == {"status": "navigated"}
denied("screenshot")
assert port.request("details")["verified"]
denied("details")
assert port.request("read") == {"venue": "North Hall"}
`;
const page = `<!doctype html>
<h1>Community concert</h1><button>Show details</button>
<section hidden><p>Venue North Hall</p><p>Other INTERNAL</p><output role="status">Details ready</output></section>
<script>
document.querySelector('button').onclick = async () => {
  if ((await fetch('/details', { method: 'POST' })).ok) document.querySelector('section').hidden = false;
};
</script>`;
const label = 'agentlane.fixture=' + randomUUID();
const config = await mkdtemp(join(tmpdir(), 'agentlane-docker-'));
// An empty private Docker client config avoids forwarding configured proxies.
const env = { PATH: process.env.PATH, DOCKER_HOST: socket, DOCKER_CONFIG: config };
const docker = (...args) =>
  execFileSync('docker', args, { env, timeout: 15000, encoding: 'utf8' }).trim();
const owned = () => docker('ps', '-aq', '--no-trunc', '--filter', 'label=' + label);
const effects = [];
try {
  const imageId = docker('image', 'inspect', '--format', '{{.Id}}', image);
  assert.match(imageId, /^sha256:[a-f0-9]{64}$/);
  await withTestChrome(
    page,
    async ({ environment, origin, human }) => {
      const session = await connectChrome({ environment, policy: eventPolicy(origin) });
      let port;
      try {
        const child = spawn(
          'docker',
          [
            'run',
            '--rm',
            '-i',
            '--pull',
            'never',
            '--label',
            label,
            '--network',
            'none',
            '--read-only',
            '--cap-drop',
            'ALL',
            '--security-opt',
            'no-new-privileges:true',
            '--user',
            '65532:65532',
            '--memory',
            '64m',
            '--pids-limit',
            '16',
            '--cpus',
            '0.25',
            '--log-driver',
            'none',
            image,
            '-IBS',
            '-c',
            program,
          ],
          {
            stdio: ['pipe', 'pipe', 'ignore'],
            env,
            timeout: 60000,
            killSignal: 'SIGKILL', // Only this Docker CLI process. Reap its labelled container below.
          },
        );
        const exit = once(child, 'close');
        port = createPort({
          session,
          child,
          limits: { requests: 5, lifetimeMs: 30000 },
          capabilities: {
            begin: { method: 'open', uses: 1 },
            details: { method: 'execute', input: { id: 'details' }, uses: 1 },
            read: {
              method: 'collect',
              input: { fields: [{ name: 'venue', type: 'string', role: 'text', prefix: 'Venue' }] },
              uses: 1,
            },
          },
        });
        const [[code], report] = await Promise.all([exit, port.closed]);
        assert.equal(code, 0);
        assert.equal(report.mayHaveExecuted, false);
        assert.equal(report.cleanupComplete, true);
        assert.equal(report.requests, 5);
        assert.equal(report.successful, 3);
        assert.deepEqual(effects, ['/details']);
        assert.equal(await human.locator('input').inputValue(), 'Draft');
        await assert.rejects(session.inspect(), { code: 'GRANT_REVOKED' });
        assert.equal(owned(), '');
        console.log(
          JSON.stringify({
            imageId,
            report,
            websiteEffects: effects.length,
            denied: 2,
            revoked: true,
            cleanup: true,
          }),
        );
      } finally {
        await port?.revoke();
        await session.close();
      }
    },
    (path) => effects.push(path),
  );
} finally {
  try {
    const remaining = owned();
    if (remaining) {
      // Never operate on a caller-supplied name, wildcard or process group.
      assert.match(remaining, /^[0-9a-f]{64}$/);
      docker('rm', '--force', remaining);
      assert.equal(owned(), '');
    }
  } finally {
    await rm(config, { force: true, recursive: true });
  }
}
