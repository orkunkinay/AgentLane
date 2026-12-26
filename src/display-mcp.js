import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  coordinationFailure,
  ProcessStdioTransport,
  exactFields,
  frameInputFields,
} from './stdio-transport.js';
import { z } from 'zod';
import { VirtualDisplay } from './virtual-display.js';
import { openEngine } from './isolated-shell.js';
import { attachDisplay } from './display-lease.js';
let leaseLock;
const [socket, image, lease] = process.argv.slice(2);
if (!socket || !image) throw Error('Supply a local engine socket and pinned display image.');
const display = new VirtualDisplay(await openEngine(socket, image), image),
  firewall = display.attention;
const server = new McpServer({ name: 'agentlane-display', version: '0.1.0' });
let pending,
  stopped = false;
function register(name, description, inputSchema, run) {
  server.registerTool(
    name,
    {
      description,
      inputSchema:
        name === 'display_input'
          ? frameInputFields(
              inputSchema,
              { click: ['x', 'y'], key: ['key'], type: ['text'] },
              'Supply x and y for click, key for key, or text for type. Request not dispatched.',
            )
          : exactFields(inputSchema),
    },
    async (args) => {
      if (stopped || pending) throw Error('Display is busy or disconnected.');
      try {
        const fenced = name !== 'display_pause' && name !== 'display_close';
        const generation = fenced ? firewall.pauseGeneration() : undefined;
        if (fenced) display.confirmAdmission(generation);
        firewall.require(name);
        pending = Promise.resolve().then(() => run(args, generation));
        const r = await pending;
        if (name === 'display_observe')
          return {
            content: [
              { type: 'image', mimeType: 'image/png', data: r.data },
              { type: 'text', text: JSON.stringify({ width: 1000, height: 760, frame: r.frame }) },
            ],
          };
        return { content: [{ type: 'text', text: JSON.stringify(r) }] };
      } catch (error) {
        return coordinationFailure(error);
      } finally {
        pending = null;
      }
    },
  );
}
register('display_open', 'Start an isolated offline X11 workspace.', {}, async (_, generation) => {
  if (!lease) return display.open({ generation });
  leaseLock = await attachDisplay(lease, display, socket, generation);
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
  (_, generation) => display.observe(generation),
);
register(
  'display_input',
  'Send input inside the isolated virtual display.',
  {
    frame: z.string().uuid(),
    action: z.enum(['type', 'click', 'key']),
    text: z.string().max(2048).optional(),
    x: z.number().int().min(0).max(999).optional(),
    y: z.number().int().min(0).max(759).optional(),
    key: z.string().max(16).optional(),
  },
  (args, generation) => display.input(args, generation),
);
register('display_pause', 'Freeze the isolated display and its application processes.', {}, () =>
  display.pause(),
);
register(
  'display_resume',
  'Resume the frozen display and require a fresh screenshot.',
  {},
  (_, generation) => display.resume(generation),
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
await server.connect(new ProcessStdioTransport(stop));
