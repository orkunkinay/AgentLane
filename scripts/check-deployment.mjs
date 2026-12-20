// Compare rendered local Compose plans. No daemon commands, image pulls,
// real operator configuration or private environment values are needed.
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = '/config-fixture/fleet.json';
const rejected = () => {
  throw Error('DEPLOYMENT_CHECK_FAILED');
};
function same(actual, expected) {
  if (!isDeepStrictEqual(actual, expected)) rejected();
}
function only(value, names) {
  if (!value || typeof value !== 'object' || Object.keys(value).some((key) => !names.includes(key)))
    rejected();
}
function mounts(service) {
  return service.volumes
    .map((mount) => {
      only(mount, ['type', 'target', 'source', 'read_only', 'bind', 'volume']);
      only(mount.volume ?? {}, []);
      only(mount.bind ?? {}, ['create_host_path']);
      return [mount.type, mount.source, mount.target, !!mount.read_only];
    })
    .sort((a, b) => (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
}
function checkBase(plan) {
  const { worker, egress } = plan.services;
  same(Object.keys(plan.services).sort(), ['egress', 'worker']);
  same(Object.keys(plan.networks), ['egress']);
  same(Object.keys(plan.volumes).sort(), ['gateway', 'state']);
  for (const volume of Object.values(plan.volumes)) only(volume, ['name']);
  only(plan.networks.egress, ['name', 'ipam']);
  only(plan.networks.egress.ipam ?? {}, []);
  for (const service of [worker, egress]) {
    const browser = service === worker;
    only(service, [
      'build',
      'cap_drop',
      'cpus',
      'command',
      'depends_on',
      'entrypoint',
      'environment',
      'extra_hosts',
      'healthcheck',
      'init',
      'mem_limit',
      'network_mode',
      'networks',
      'pids_limit',
      'read_only',
      'restart',
      'security_opt',
      'shm_size',
      'tmpfs',
      'user',
      'volumes',
    ]);
    same(service.build, {
      context: resolve(root),
      dockerfile: 'deploy/worker/Dockerfile',
      target: browser ? 'runtime' : 'egress',
    });
    same(service.restart, 'no');
    same(service.user, '1000:1000');
    same(service.cap_drop, ['ALL']);
    same(service.init, true);
    same(service.read_only, true);
    same(service.entrypoint ?? null, null);
    same(
      service.command ?? null,
      browser ? null : ['node', 'scripts/egress.mjs', '/config/fleet.json'],
    );
    same(
      service.healthcheck.test,
      browser
        ? ['CMD', 'node', 'scripts/fleet.mjs', 'health', '/config/fleet.json']
        : ['CMD', 'node', 'scripts/egress.mjs', '/config/fleet.json', '--health'],
    );
    if (service.healthcheck.disable) rejected();
    same(service.environment ?? {}, browser ? { AGENTLANE_WORKER_TMPFS: '1' } : {});
    same(
      service.security_opt.map((x) => x.replace('=', ':')).sort(),
      browser ? ['no-new-privileges:true', 'seccomp:./seccomp.json'] : ['no-new-privileges:true'],
    );
    same(Number(service.cpus), browser ? 2 : 0.5);
    same(Number(service.pids_limit), browser ? 256 : 32);
    same(Number(service.mem_limit), browser ? 2147483648 : 134217728);
    same(mounts(service), [
      ['bind', config, '/config/fleet.json', true],
      ['volume', 'gateway', '/run/agentlane', browser],
      ...(browser ? [['volume', 'state', '/state', false]] : []),
    ]);
  }
  same(worker.tmpfs, ['/tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700']);
  same(Number(worker.shm_size), 268435456);
  same(worker.network_mode, 'none');
  same(worker.networks, undefined);
  same(
    worker.extra_hosts.map((x) => x.replace(':', '=')),
    ['egress=127.0.0.1'],
  );
  same(worker.depends_on.egress.condition, 'service_healthy');
  if (worker.depends_on.egress.required === false) rejected();
  same(egress.network_mode, undefined);
  same(egress.networks, { egress: null });
  same(egress.extra_hosts, undefined);
  same(egress.tmpfs, undefined);
}
export function verifyRecoveryPolicy(base, recovery) {
  checkBase(base);
  const expected = structuredClone(base);
  expected.services.worker.restart = 'on-failure:3';
  same(recovery, expected);
  return {
    services: 2,
    defaultRestart: 'no',
    workerRestart: expected.services.worker.restart,
    otherChanges: 0,
  };
}
export function renderPlan(recovery) {
  return JSON.parse(
    execFileSync(
      'docker',
      [
        'compose',
        '--env-file',
        '/dev/null',
        '-p',
        'agentlane-config-check',
        '-f',
        'deploy/worker/compose.yaml',
        ...(recovery ? ['-f', 'deploy/worker/compose.recovery.yaml'] : []),
        'config',
        '--format',
        'json',
      ],
      {
        cwd: root,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, AGENTLANE_FLEET_CONFIG: config },
        encoding: 'utf8',
        timeout: 15000,
        maxBuffer: 262144,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ),
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) rejected();
    console.log(JSON.stringify(verifyRecoveryPolicy(renderPlan(false), renderPlan(true))));
  } catch {
    console.error(
      'Deployment check failed. Review Docker Compose availability and the rendered security settings.',
    );
    process.exitCode = 1;
  }
}
