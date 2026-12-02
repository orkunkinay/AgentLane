import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { workspaceDiff } from './workspace-diff.js';
import { Workspace } from './workspace.js';
import { readFile } from 'node:fs/promises';

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length) throw Error('Supply one initialized workspace directory.');
const workspace = new Workspace(directory);
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const server = new McpServer({ name: 'agentlane-workspace', version });
const name = z.string().min(1).max(255);
function register(tool, description, inputSchema, run) {
  server.registerTool(tool, { description, inputSchema }, (args) => ({
    content: [{ type: 'text', text: JSON.stringify(run(args)) }],
  }));
}
register('workspace_list', 'List staged documents and their current versions.', {}, () =>
  workspace.list(),
);
register('workspace_read', 'Read a staged text document.', { name }, (args) =>
  workspace.read(args.name),
);
register(
  'workspace_edit',
  'Replace staged text if the supplied version still matches.',
  { name, version: z.number().int().positive(), body: z.string().max(65536) },
  (args) => workspace.edit(args.name, args.version, args.body),
);
register('workspace_changes', 'Compare the imported and current text.', { name }, (args) =>
  workspace.changes(args.name),
);
register('workspace_diff', 'Run a bounded unified diff of a staged document.', { name }, (args) =>
  workspaceDiff(workspace.changes(args.name)),
);
await server.connect(new StdioServerTransport());
