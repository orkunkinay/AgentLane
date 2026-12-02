import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AttentionFirewall } from './attention-firewall.js';
const args = process.argv.slice(2);
if (args.length !== 3)
  throw Error('Supply the selected process ID, launch timestamp and window ID.');
const helper = fileURLToPath(new URL('../artifacts/native/window-observer', import.meta.url));
const firewall = new AttentionFirewall('native');
const observe = () =>
  JSON.parse(
    execFileSync(helper, ['observe', ...args], {
      timeout: 2000,
      maxBuffer: 4096,
      env: {},
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
observe();
const server = new McpServer({ name: 'agentlane-native-window', version: '0.1.0' });
server.registerTool(
  'native_window_state',
  {
    description: 'Inspect the dimensions and on-screen state of the operator-selected window.',
    inputSchema: {},
  },
  () => {
    firewall.require('window_state');
    return { content: [{ type: 'text', text: JSON.stringify(observe()) }] };
  },
);
await server.connect(new StdioServerTransport());
