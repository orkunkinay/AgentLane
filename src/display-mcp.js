import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { VirtualDisplay } from './virtual-display.js';
import { openEngine } from './isolated-shell.js';
import { AttentionFirewall } from './attention-firewall.js';
import { attachDisplay } from './display-lease.js';
let leaseLock;
const [socket, image, lease] = process.argv.slice(2);
if (!socket || !image) throw Error('Supply a local engine socket and pinned display image.');
const display = new VirtualDisplay(await openEngine(socket, image), image),
  firewall = new AttentionFirewall('display');
const server = new McpServer({ name: 'agentlane-display', version: '0.1.0' });
let pending,
  stopped = false;
function register(name, description, inputSchema, run) {
  server.registerTool(name, { description, inputSchema }, async (args) => {
    if (stopped || pending) throw Error('Display is busy or disconnected.');
    firewall.require(name);
    pending = Promise.resolve().then(() => run(args));
    try {
      const r = await pending;
      if (name === 'display_observe')
        return {
          content: [
            { type: 'image', mimeType: 'image/png', data: r.data },
            { type: 'text', text: JSON.stringify({ width: 1000, height: 760, frame: r.frame }) },
          ],
        };
      return { content: [{ type: 'text', text: JSON.stringify(r) }] };
    } finally {
      pending = null;
    }
  });
}
register('display_open', 'Start an isolated offline X11 workspace.', {}, async () => {
  if (!lease) return display.open();
  leaseLock = await attachDisplay(lease, display, socket);
  return {
    width: 1000,
    height: 760,
    recovered: true,
    paused: display.paused,
    observationRequired: true,
  };
});
register(
  'display_observe',
  'Capture the owned virtual display and obtain an input token.',
  {},
  () => display.observe(),
);
register(
  'display_input',
  'Send input inside the isolated virtual display.',
  {
    frame: z.string().uuid(),
    action: z.enum(['type', 'click', 'key']),
    text: z.string().max(2048).optional(),
    x: z.number().int().optional(),
    y: z.number().int().optional(),
    key: z.string().max(16).optional(),
  },
  (args) => display.input(args),
);
register('display_pause', 'Freeze the isolated display and its application processes.', {}, () =>
  display.pause(),
);
register('display_resume', 'Resume the frozen display and require a fresh screenshot.', {}, () =>
  display.resume(),
);
register('display_close', 'Remove this connection’s isolated display.', {}, async () => {
  const result = await display.close();
  leaseLock?.close();
  leaseLock = null;
  return result;
});
async function stop() {
  if (stopped) return;
  stopped = true;
  await pending?.catch(() => {});
  try {
    if (lease) leaseLock?.close();
    else await display.close();
  } finally {
    await server.close();
  }
}
process.stdin.once('end', stop);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
await server.connect(new StdioServerTransport());
