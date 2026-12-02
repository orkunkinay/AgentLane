import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { openShell } from './isolated-shell.js';
const [socket, image, ...extra] = process.argv.slice(2);
if (!socket || !image || extra.length)
  throw Error('Supply a local engine socket path and pinned image ID.');
import { AttentionFirewall } from './attention-firewall.js';
const firewall = new AttentionFirewall('terminal');
const execute = await openShell(socket, image);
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
      content: [{ type: 'text', text: JSON.stringify(await execute(script, context.signal)) }],
    };
  },
);
await server.connect(new StdioServerTransport());
