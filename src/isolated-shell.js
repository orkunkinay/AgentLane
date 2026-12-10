import { containerId, removeOwned } from './container-ownership.js';
import { runYamlProvider } from './guest-yaml.js';
import { shellCommand } from './shell-options.js';
import { runNodeTests, testPayload, traceTestLine } from './test-bundle.js';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { CoordinationError } from '../extension/errors.js';
import { AttentionFirewall, attentionPauseReason } from './attention-firewall.js';

const run = promisify(execFile);
const cli = '/usr/local/bin/docker';
const controlOptions = {
  timeout: 10000,
  maxBuffer: 131072,
  killSignal: 'SIGKILL',
  env: { PATH: '/usr/bin:/bin' },
};
export async function openEngine(socket, image) {
  if (
    !socket.startsWith('/') ||
    !lstatSync(socket).isSocket() ||
    !/^sha256:[0-9a-f]{64}$/.test(image)
  )
    throw Error('Supply a local Docker Engine socket and exact trusted image ID.');
  const prefix = ['--host', 'unix://' + socket];
  const control = (args) => run(cli, [...prefix, ...args], controlOptions);
  const { stdout } = await control([
    'image',
    'inspect',
    '--format',
    '{{json .Config.Volumes}}',
    image,
  ]);
  if (!['null', '{}'].includes(stdout.trim()))
    throw Error('Images declaring volumes are unsupported.');
  const capture = (args) =>
    run(cli, [...prefix, ...args], {
      ...controlOptions,
      encoding: 'buffer',
      maxBuffer: 4 * 1024 * 1024,
    });
  const supply = async (args, input) => {
    const result = run(cli, [...prefix, ...args], controlOptions);
    result.child.stdin.on('error', () => {});
    result.child.stdin.end(input);
    await result;
  };
  return { prefix, control, capture, supply };
}
export const isolationOptions = [
  '--network=none',
  '--read-only',
  '--user=65534:65534',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--pids-limit=24',
  '--memory=96m',
  '--memory-swap=96m',
  '--cpus=0.25',
  '--ulimit',
  'nofile=64:64',
  '--log-driver=none',
  '--tmpfs',
  '/tmp:rw,nosuid,nodev,noexec,size=8m,mode=1777',
  '--workdir=/tmp',
  '--interactive',
  '--entrypoint=/usr/bin/timeout',
];
export class ShellCancelledError extends Error {
  constructor() {
    super('Cancelled.');
  }
}

export class ShellOutcomeUnknownError extends CoordinationError {
  constructor(message) {
    super('OPERATION_OUTCOME_UNKNOWN', message, {
      mayHaveExecuted: true,
      recovery: 'Inspect the isolated command outcome before repeating it.',
    });
  }
}

export class ShellAdmissionInterruptedError extends CoordinationError {
  constructor(reason) {
    super('OPERATION_CANCELLED', 'Attention Firewall: ' + reason + '. Command did not start.', {
      recovery: 'Check operator pause status before submitting a fresh command.',
      pauseReason: attentionPauseReason(reason),
    });
  }
}

export async function openShell(socket, image) {
  const { control, prefix } = await openEngine(socket, image);
  const attention = new AttentionFirewall('terminal');
  let active = false;
  return async function execute(
    script,
    signal,
    bundle,
    options,
    { onChunk, generation = attention.pauseGeneration() } = {},
  ) {
    if (active) throw Error('Shell worker busy.');
    if (
      !bundle &&
      (typeof script !== 'string' || Buffer.byteLength(script) > 8192 || script.includes('\0'))
    )
      throw Error('Invalid shell input.');
    const input = bundle?.yaml
      ? JSON.stringify(bundle.yaml)
      : bundle
        ? testPayload(bundle.files, bundle.entry, bundle.breakpoint)
        : script;
    const command = bundle?.yaml
      ? [
          'node',
          '-e',
          ' (' +
            runYamlProvider.toString() +
            ')().catch(()=>{process.stderr.write("YAML provider unavailable or request failed.");process.exitCode=1;})',
        ]
      : bundle
        ? [
            'node',
            '-e',
            '(' + runNodeTests.toString() + ')()',
            '(' + traceTestLine.toString() + ')()',
          ]
        : shellCommand('-s', options);
    if (signal?.aborted) throw new ShellCancelledError();
    const suspension = attention.admissionFence(generation);
    if (suspension) throw new ShellAdmissionInterruptedError(suspension);
    active = true;
    const owner = randomUUID(),
      name = 'agentlane-' + randomUUID();
    let id;
    try {
      const created = await control([
        'create',
        '--rm',
        '--pull=never',
        '--name',
        name,
        '--label',
        'org.agentlane.ephemeral=true',
        '--label',
        'org.agentlane.owner=' + owner,
        ...isolationOptions,
        image,
        '-k',
        '1',
        '10',
        ...command,
      ]);
      id = containerId(created.stdout);
      if (signal?.aborted) throw new ShellCancelledError();
      const interruption = attention.admissionFence(generation);
      if (interruption) throw new ShellAdmissionInterruptedError(interruption);
      const child = spawn(cli, [...prefix, 'start', '-ai', id], {
        env: controlOptions.env,
        stdio: 'pipe',
      });
      const out = [],
        err = [];
      let bytes = 0,
        failure;
      const abort = (reason) => {
        failure ||= reason;
        child.kill('SIGKILL');
      };
      const cancel = () => abort(new ShellCancelledError());
      signal?.addEventListener('abort', cancel, { once: true });
      const timer = setTimeout(() => abort(Error('Shell timed out.')), 15000);
      try {
        for (const [stream, chunks, channel] of [
          [child.stdout, out, 'stdout'],
          [child.stderr, err, 'stderr'],
        ])
          stream.on('data', (buf) => {
            bytes += buf.length;
            if (bytes > 65536) abort(Error('Output limit exceeded.'));
            else {
              chunks.push(buf);
              onChunk?.(channel, buf);
            }
          });
        child.stdin.on('error', () => {});
        child.stdin.end(input);
        const exit = await new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('close', resolve);
        });
        if (failure) throw failure;
        if (exit === null)
          throw new ShellOutcomeUnknownError(
            'The Docker client ended without acknowledging the command exit.',
          );
        return {
          exit,
          stdout: Buffer.concat(out).toString(),
          stderr: Buffer.concat(err).toString(),
        };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      }
    } finally {
      try {
        await removeOwned(control, { id, name, owner, image });
      } catch (error) {
        if (!error.stderr?.includes('No such container'))
          throw new ShellOutcomeUnknownError(
            'Container cleanup could not be confirmed for ' + name,
          );
      } finally {
        active = false;
      }
    }
  };
}
