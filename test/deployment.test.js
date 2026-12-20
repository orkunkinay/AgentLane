import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { verifyRecoveryPolicy } from '../scripts/check-deployment.mjs';

function plans() {
  const build = {
    context: resolve(fileURLToPath(new URL('../', import.meta.url))),
    dockerfile: 'deploy/worker/Dockerfile',
  };
  const config = {
    type: 'bind',
    source: '/config-fixture/fleet.json',
    target: '/config/fleet.json',
    read_only: true,
  };
  const socket = { type: 'volume', source: 'gateway', target: '/run/agentlane' };
  const common = {
    cap_drop: ['ALL'],
    init: true,
    user: '1000:1000',
    read_only: true,
    restart: 'no',
    security_opt: ['no-new-privileges:true'],
  };
  const base = {
    name: 'checked',
    volumes: { gateway: {}, state: {} },
    networks: { egress: {} },
    services: {
      egress: {
        ...common,
        build: { ...build, target: 'egress' },
        networks: { egress: null },
        command: ['node', 'scripts/egress.mjs', '/config/fleet.json'],
        cpus: 0.5,
        pids_limit: 32,
        mem_limit: '134217728',
        volumes: [config, socket],
        healthcheck: {
          test: ['CMD', 'node', 'scripts/egress.mjs', '/config/fleet.json', '--health'],
        },
      },
      worker: {
        ...common,
        build: { ...build, target: 'runtime' },
        environment: { AGENTLANE_WORKER_TMPFS: '1' },
        depends_on: { egress: { condition: 'service_healthy', required: true } },
        network_mode: 'none',
        extra_hosts: ['egress=127.0.0.1'],
        cpus: 2,
        pids_limit: 256,
        mem_limit: '2147483648',
        shm_size: '268435456',
        security_opt: ['no-new-privileges:true', 'seccomp:./seccomp.json'],
        tmpfs: ['/tmp:rw,nosuid,nodev,size=256m,uid=1000,gid=1000,mode=0700'],
        volumes: [
          config,
          { type: 'volume', source: 'state', target: '/state' },
          { ...socket, read_only: true },
        ],
        healthcheck: { test: ['CMD', 'node', 'scripts/fleet.mjs', 'health', '/config/fleet.json'] },
      },
    },
  };
  const recovery = structuredClone(base);
  recovery.services.worker.restart = 'on-failure:3';
  return { base, recovery };
}
test('the recovery plan changes only the browser worker restart limit', () => {
  const { base, recovery } = plans();
  assert.deepEqual(verifyRecoveryPolicy(base, recovery), {
    services: 2,
    defaultRestart: 'no',
    workerRestart: 'on-failure:3',
    otherChanges: 0,
  });
  for (const restart of ['always', 'unless-stopped', 'on-failure', 'on-failure:4', 'no']) {
    const changed = structuredClone(recovery);
    changed.services.worker.restart = restart;
    assert.throws(() => verifyRecoveryPolicy(base, changed), /DEPLOYMENT_CHECK_FAILED/);
  }
  for (const change of [
    (p) => (p.services.egress.restart = 'always'),
    (p) => (p.services.worker.network_mode = 'host'),
    (p) => (p.services.worker.command = ['sh']),
    (p) => (p.volumes.state.name = 'other'),
  ]) {
    const altered = structuredClone(recovery);
    change(altered);
    assert.throws(() => verifyRecoveryPolicy(base, altered), /DEPLOYMENT_CHECK_FAILED/);
  }
});
test('changing both plans cannot silently widen deployment authority', () => {
  for (const change of [
    (p) => (p.services.worker.volumes[2].read_only = false),
    (p) => p.services.worker.volumes.push({ type: 'bind', source: '/host', target: '/data' }),
    (p) => (p.services.worker.cap_add = ['SYS_ADMIN']),
    (p) => (p.services.worker.environment = {}),
    (p) => (p.services.worker.security_opt = ['no-new-privileges:true']),
    (p) => (p.services.worker.user = '0:0'),
    (p) => (p.services.worker.read_only = false),
    (p) => (p.services.worker.network_mode = 'bridge'),
    (p) => (p.services.worker.tmpfs = ['/tmp:mode=1777']),
    (p) => (p.services.worker.pids_limit = 0),
    (p) => (p.services.worker.mem_limit = 0),
    (p) => (p.services.egress.ports = ['8080:8080']),
    (p) => (p.services.egress.volumes[0].read_only = false),
    (p) => (p.services.egress.healthcheck.disable = true),
    (p) => (p.services.egress.networks.other = {}),
    (p) => (p.volumes.state.driver_opts = { type: 'bind' }),
    (p) => (p.services.extra = {}),
  ]) {
    const { base, recovery } = plans();
    change(base);
    change(recovery);
    assert.throws(() => verifyRecoveryPolicy(base, recovery), /DEPLOYMENT_CHECK_FAILED/);
  }
});
