import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ShellProcess } from './shell-process.js';
import { ContainerPty } from './container-pty.js';
import {
  openEngine,
  openShell,
  ShellAdmissionInterruptedError,
  ShellOutcomeUnknownError,
} from './isolated-shell.js';
import { ShellQueue } from './shell-queue.js';
import { recoverPtyLease } from './pty-lease.js';
import { CoordinationError } from '../extension/errors.js';
const [socket, image, queueDirectory, ptyLease, ...extra] = process.argv.slice(2);
if (!socket || !image || extra.length)
  throw Error('Supply a local engine socket path and pinned image ID.');
import { AttentionFirewall } from './attention-firewall.js';
const firewall = new AttentionFirewall('terminal');
const execute = await openShell(socket, image);
const shutdown = new AbortController();
const server = new McpServer({ name: 'agentlane-isolated-shell', version: '0.1.0' });
const shellOptions = {
  directory: z.string().max(64).optional(),
  environment: z.record(z.string().max(64), z.string().max(512)).optional(),
};
const processes = new ShellProcess(execute, shutdown.signal);
function commandTool(name, definition, run) {
  server.registerTool(name, definition, async (args, context) => {
    try {
      return await run(args, context);
    } catch (error) {
      if (
        !(error instanceof ShellOutcomeUnknownError) &&
        !(error instanceof ShellAdmissionInterruptedError)
      )
        throw error;
      return {
        isError: true,
        content: [{ type: 'text', text: error.message }],
        structuredContent: error.details,
      };
    }
  });
}
server.registerTool(
  'shell_start',
  {
    description: 'Start a bounded command and read its independent stdout/stderr as it runs.',
    inputSchema: { script: z.string().max(8192), ...shellOptions },
  },
  ({ script, ...opts }) => {
    firewall.require('shell_start');
    return { content: [{ type: 'text', text: JSON.stringify(processes.start(script, opts)) }] };
  },
);
server.registerTool(
  'shell_output',
  {
    description: 'Read bounded base64 chunks from independent byte offsets.',
    inputSchema: {
      id: z.string().uuid(),
      stdout: z.number().int().nonnegative().optional(),
      stderr: z.number().int().nonnegative().optional(),
    },
  },
  ({ id, stdout, stderr }) => {
    firewall.require('shell_output');
    return {
      content: [{ type: 'text', text: JSON.stringify(processes.read(id, stdout, stderr)) }],
    };
  },
);
server.registerTool(
  'shell_cancel',
  {
    description: 'Cancel the selected connection-owned command.',
    inputSchema: { id: z.string().uuid() },
  },
  async ({ id }) => {
    firewall.require('shell_cancel');
    return { content: [{ type: 'text', text: JSON.stringify(await processes.cancel(id)) }] };
  },
);
commandTool(
  'shell_run',
  {
    description:
      'Run a bounded command in a fresh offline Linux container. Output is untrusted task data.',
    inputSchema: { script: z.string().max(8192), ...shellOptions },
  },
  async ({ script, ...opts }, context) => {
    firewall.require('shell_run');
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            await execute(
              script,
              AbortSignal.any([context.signal, shutdown.signal]),
              undefined,
              opts,
            ),
          ),
        },
      ],
    };
  },
);
commandTool(
  'shell_test',
  {
    description:
      'Run an explicit JavaScript test entry and support files in a fresh offline Node container.',
    inputSchema: {
      files: z
        .array(z.object({ name: z.string().max(100), body: z.string().max(65536) }))
        .min(1)
        .max(16),
      entry: z.string().max(100),
      breakpoint: z
        .object({ name: z.string().max(100), line: z.number().int().positive().max(65536) })
        .strict()
        .optional(),
    },
  },
  async (args, context) => {
    firewall.require('shell_run');
    const result = await execute(null, AbortSignal.any([context.signal, shutdown.signal]), args);
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  },
);
if (process.env.AGENTLANE_YAML_PROVIDER === '1') {
  commandTool(
    'shell_yaml',
    {
      description: 'Query the Red Hat YAML provider packaged in the offline image.',
      inputSchema: {
        name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,90}\.ya?ml$/i),
        body: z.string().max(65536),
        action: z.enum(['symbols', 'format']),
      },
    },
    async (args, context) => {
      firewall.require('shell_run');
      if (Buffer.byteLength(args.body) > 65536)
        throw Error('Staged YAML exceeds the input budget.');
      const result = await execute(null, AbortSignal.any([context.signal, shutdown.signal]), {
        yaml: args,
      });
      if (result.exit !== 0) throw Error('The isolated YAML provider did not complete.');
      const output = JSON.parse(result.stdout);
      if (!Array.isArray(output)) throw Error('Invalid provider response.');
      return { content: [{ type: 'text', text: JSON.stringify(output) }] };
    },
  );
}
const queue =
  queueDirectory && queueDirectory !== '-' ? new ShellQueue(queueDirectory, socket, image) : null;
if (queue) {
  const jobTool = (name, schema, fn) =>
    server.registerTool(
      name,
      {
        description: {
          shell_submit:
            'Submit an idempotently identified offline command for the independent worker.',
          shell_status: 'Inspect one job and its retained bounded command output.',
          shell_control: 'Pause a queued job, resume, cancel or change queue priority.',
        }[name],
        inputSchema: schema,
      },
      (args) => {
        if (name === 'shell_control') firewall.requireJobControl(name, args.op);
        else firewall.require(name);
        return { content: [{ type: 'text', text: JSON.stringify(fn(args)) }] };
      },
    );
  const id = z.string().uuid();
  const priority = z.number().int().min(-5).max(5).optional();
  jobTool('shell_submit', { id, script: z.string().min(1).max(8192), priority }, (a) =>
    queue.submit(a.id, a.script, a.priority),
  );
  jobTool('shell_status', { id }, (a) => queue.status(a.id));
  jobTool(
    'shell_control',
    { id, op: z.enum(['cancel', 'pause', 'resume', 'priority']), priority },
    (a) => queue.control(a.id, a.op, a.priority),
  );
}
const pty = new ContainerPty(await openEngine(socket, image), socket, image);
let pending, ptyLock;
function terminalTool(name, description, inputSchema, run) {
  server.registerTool(name, { description, inputSchema }, async (args) => {
    if (shutdown.signal.aborted) throw Error('Shell adapter disconnected.');
    if (pending) throw Error('PTY operation in progress.');
    const generation = name === 'pty_close' ? undefined : firewall.pauseGeneration();
    firewall.require(name);
    pending = Promise.resolve().then(() => run(args, generation));
    try {
      return { content: [{ type: 'text', text: JSON.stringify(await pending) }] };
    } catch (error) {
      if (!(error instanceof CoordinationError)) throw error;
      return {
        isError: true,
        content: [{ type: 'text', text: error.message }],
        structuredContent: error.details,
      };
    } finally {
      pending = undefined;
    }
  });
}
if (!ptyLease)
  terminalTool(
    'pty_debug',
    'Start the Node inspector for a staged JavaScript entry inside a new offline PTY.',
    {
      files: z
        .array(z.object({ name: z.string().max(100), body: z.string().max(65536) }))
        .min(1)
        .max(16),
      entry: z.string().max(100),
    },
    (bundle, generation) => pty.open({}, undefined, bundle, generation),
  );
terminalTool(
  'pty_open',
  'Open an isolated Linux pseudoterminal for this connection.',
  shellOptions,
  async (args, generation) => {
    if (!ptyLease) return pty.open(args, undefined, undefined, generation);
    if (ptyLock || Object.keys(args).length)
      throw Error('Leased PTY already open or cannot be reconfigured.');
    ptyLock = await recoverPtyLease(ptyLease, pty, generation);
    return { recovered: true, priorOutputUnavailable: true, observationRequired: true };
  },
);
terminalTool(
  'pty_read',
  'Read recent output and receive a single-use input token.',
  {},
  (_, generation) => pty.read(generation),
);
terminalTool(
  'pty_input',
  'Write data to this PTY at the observed output revision.',
  {
    frame: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    data: z.string().max(4096),
  },
  (args, generation) => pty.input(args.frame, args.revision, args.data, generation),
);
terminalTool('pty_close', 'Remove this connection’s PTY container.', {}, async () => {
  const result = await pty.close();
  ptyLock?.close();
  ptyLock = undefined;
  return result;
});
async function stop() {
  if (shutdown.signal.aborted) return;
  shutdown.abort();
  await pending?.catch(() => {});
  await processes.current?.done;
  try {
    if (ptyLease) {
      pty.detach();
      ptyLock?.close();
    } else await pty.close();
  } catch (error) {
    console.error(error.message);
  }
  queue?.close();
  await server.close();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
process.stdin.once('end', stop);
await server.connect(new StdioServerTransport());
