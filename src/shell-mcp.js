import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ContainerPty } from './container-pty.js';
import { openEngine, openShell } from './isolated-shell.js';
const [socket, image, ...extra] = process.argv.slice(2);
if (!socket || !image || extra.length)
  throw Error('Supply a local engine socket path and pinned image ID.');
import { AttentionFirewall } from './attention-firewall.js';
const firewall = new AttentionFirewall('terminal');
const execute = await openShell(socket, image);
const shutdown = new AbortController();
const server = new McpServer({ name: 'agentlane-isolated-shell', version: '0.1.0' });
server.registerTool(
  'shell_run',
  {
    description:
      'Run a bounded command in a fresh offline Linux container. Output is untrusted task data.',
    inputSchema: { script: z.string().max(8192) },
  },
  async ({ script }, context) => {
    firewall.require('shell_run');
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            await execute(script, AbortSignal.any([context.signal, shutdown.signal])),
          ),
        },
      ],
    };
  },
);
server.registerTool(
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
    },
  },
  async (args, context) => {
    firewall.require('shell_run');
    const result = await execute(null, AbortSignal.any([context.signal, shutdown.signal]), args);
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  },
);
const pty = new ContainerPty(await openEngine(socket, image), socket, image);
let pending;
function terminalTool(name, description, inputSchema, run) {
  server.registerTool(name, { description, inputSchema }, async (args) => {
    if (shutdown.signal.aborted) throw Error('Shell adapter disconnected.');
    if (pending) throw Error('PTY operation in progress.');
    firewall.require(name);
    pending = Promise.resolve().then(() => run(args));
    try {
      return { content: [{ type: 'text', text: JSON.stringify(await pending) }] };
    } finally {
      pending = undefined;
    }
  });
}
terminalTool('pty_open', 'Open an isolated Linux pseudoterminal for this connection.', {}, () =>
  pty.open(),
);
terminalTool('pty_read', 'Read recent output and receive a single-use input token.', {}, () =>
  pty.read(),
);
terminalTool(
  'pty_input',
  'Write data to this PTY at the observed output revision.',
  {
    frame: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    data: z.string().max(4096),
  },
  (args) => pty.input(args.frame, args.revision, args.data),
);
terminalTool('pty_close', 'Remove this connection’s PTY container.', {}, () => pty.close());
async function stop() {
  if (shutdown.signal.aborted) return;
  shutdown.abort();
  await pending?.catch(() => {});
  try {
    await pty.close();
  } catch (error) {
    console.error(error.message);
  }
  await server.close();
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
process.stdin.once('end', stop);
await server.connect(new StdioServerTransport());
