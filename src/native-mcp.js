import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { coordinationFailure, ProcessStdioTransport, exactFields } from './stdio-transport.js';
import { AttentionFirewall } from './attention-firewall.js';
import { consumeCapture } from './native-grant.js';
const args = process.argv.slice(2, 5);
const grant = process.argv[5];
const inspectRoles = process.argv[6] === 'roles';
if (args.length !== 3 || process.argv.length > 7)
  throw Error('Supply the selected process ID, launch timestamp and window ID.');
const helper = fileURLToPath(new URL('../artifacts/native/window-observer', import.meta.url));
const firewall = new AttentionFirewall('native');
const permissions = () =>
  JSON.parse(
    execFileSync(helper, ['permissions'], {
      timeout: 2000,
      encoding: 'utf8',
      env: {},
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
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
function register(name, definition, run) {
  server.registerTool(
    name,
    { ...definition, inputSchema: exactFields(definition.inputSchema) },
    () => {
      try {
        return run();
      } catch (error) {
        return coordinationFailure(error);
      }
    },
  );
}
register(
  'native_permissions',
  {
    description:
      'Read permission status from the native helper in this runtime without displaying a prompt.',
    inputSchema: {},
  },
  () => {
    firewall.require('native_permissions');
    return { content: [{ type: 'text', text: JSON.stringify(permissions()) }] };
  },
);
register(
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
if (grant && grant !== '-')
  register(
    'native_window_capture',
    {
      description:
        'Consume an operator-issued single-use grant and capture the specified background window.',
      inputSchema: {},
    },
    () => {
      firewall.require('window_capture');
      if (!permissions().screenRecording)
        throw Error(
          'Screen Recording permission is missing for this runtime. Capture grant remains unused.',
        );
      consumeCapture(grant, args);
      const image = execFileSync(helper, ['capture', ...args], {
        env: {},
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return {
        content: [{ type: 'image', mimeType: 'image/png', data: image.toString('base64') }],
      };
    },
  );
if (inspectRoles)
  register(
    'native_window_roles',
    {
      description:
        'Read bounded standardized roles in the explicitly granted and uniquely matched macOS window.',
      inputSchema: {},
    },
    () => {
      firewall.require('window_roles');
      if (!permissions().accessibility)
        throw Error('Accessibility permission is missing for this runtime.');
      const roles = JSON.parse(
        execFileSync(helper, ['roles', ...args], {
          env: {},
          timeout: 4000,
          maxBuffer: 8192,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
      );
      return { content: [{ type: 'text', text: JSON.stringify({ roles }) }] };
    },
  );
await server.connect(new ProcessStdioTransport(() => server.close()));
