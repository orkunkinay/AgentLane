import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { coordinationFailure, ProcessStdioTransport, exactFields } from './stdio-transport.js';
import { z } from 'zod';
import { compiler, queryLanguage } from './staged-language.js';
import { workspaceDiff } from './workspace-diff.js';
import { existsSync } from 'node:fs';
import { renderDocument, renderer } from './document-preview.js';
import { WorkspaceJobs } from './workspace-jobs.js';
import { Workspace, WorkspaceCommitRolledBack } from './workspace.js';
import { observeWorkspaceRuntimeLease } from './workspace-runtime-lease.js';
import { readFile } from 'node:fs/promises';

import { ControlRegistry } from './control-registry.js';
import { AttentionFirewall } from './attention-firewall.js';
import { AppKitEditor, editorBinary, maximumEditorHeight } from './appkit-editor.js';
import { CoordinationError } from '../extension/errors.js';
const firewall = new AttentionFirewall('workspace');
const [directory, control, identity, ...extra] = process.argv.slice(2);
if (!directory || extra.length || Boolean(control) !== Boolean(identity))
  throw Error('Supply an initialized workspace directory with optional runtime control binding.');
const runtimeLease = process.env.AGENTLANE_WORKSPACE_LEASE;
const lease = runtimeLease === undefined ? undefined : observeWorkspaceRuntimeLease(runtimeLease);
let registry;
function openControlRegistry() {
  if (control) registry ??= new ControlRegistry(control, false, { waitForLocks: false });
  return registry;
}
try {
  openControlRegistry();
} catch (error) {
  if (error.details?.code !== 'RESOURCE_BUSY') throw error;
}
const workspace = new Workspace(directory);
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const server = new McpServer({ name: 'agentlane-workspace', version });
const name = z.string().min(1).max(255);
const lifetime = new AbortController();
// A handback after admission cannot authorize a pending request. Read the
// ownership epoch before queuing, then verify it inside every transaction.
async function commitWhileActive(run, epoch, generation, requestSignal, stopping = false) {
  const signal = requestSignal
    ? AbortSignal.any([requestSignal, lifetime.signal])
    : lifetime.signal;
  let unlock;
  let registryBusy;
  let rollbackRetries = 0;
  try {
    return await workspace.transactionWhenAvailable(
      () => {
        if (!stopping) {
          firewall.requireAdmissionFence(generation);
          if (epoch !== workspace.ownershipEpoch()) {
            workspace.requireAgentControl();
            throw new CoordinationError(
              'OPERATION_CANCELLED',
              'Workspace ownership changed while the request waited.',
            );
          }
        }
        lease?.requireActive();
        const result = run();
        if (!stopping) {
          // Hold the operator cancellation record across COMMIT only.
          try {
            unlock = openControlRegistry()?.lockActiveConnection(identity, { wait: false });
          } catch (error) {
            if (error.details?.code === 'RESOURCE_BUSY') registryBusy = error;
            throw error;
          }
          firewall.requireAdmissionFence(generation);
        }
        lease?.requireActive();
        return result;
      },
      signal,
      {
        retryAfterRollback(error) {
          unlock?.();
          unlock = undefined;
          if (!(error instanceof WorkspaceCommitRolledBack) && error !== registryBusy) return false;
          return rollbackRetries++ < 3;
        },
      },
    );
  } finally {
    unlock?.();
  }
}

let editActive = false;
async function editWhileActive(name, version, body, epoch, generation, requestSignal) {
  if (editActive)
    throw new CoordinationError('RESOURCE_BUSY', 'Another staged edit is waiting or committing.', {
      retrySafe: true,
      recovery: 'Wait for the current edit, then read the current version.',
    });
  editActive = true;
  try {
    const observed = epoch ?? workspace.admissionEpoch();
    return await commitWhileActive(
      () => workspace.edit(name, version, body, false, observed),
      observed,
      generation,
      requestSignal,
    );
  } finally {
    editActive = false;
  }
}

// A later pause or cancellation for the same job cannot overtake its write.
// Observations and operations on other jobs remain independent.
const jobWrites = new Map();
async function writeJob(id, run, generation, requestSignal, stopping = false) {
  const epoch = stopping ? undefined : workspace.admissionEpoch();
  const transaction = (apply) =>
    commitWhileActive(apply, epoch, generation, requestSignal, stopping);
  const previous = jobWrites.get(id);
  const write = () => run({ transaction });
  const pending = previous ? previous.then(write, write) : write();
  jobWrites.set(id, pending);
  try {
    return await pending;
  } finally {
    if (jobWrites.get(id) === pending) jobWrites.delete(id);
  }
}

let helperActive = false;
async function withWorkspaceHelper(run) {
  if (helperActive)
    throw new CoordinationError('RESOURCE_BUSY', 'Another workspace helper is running.', {
      retrySafe: true,
      recovery: 'Retry when the current workspace helper finishes.',
    });
  helperActive = true;
  try {
    return await run();
  } finally {
    helperActive = false;
  }
}
function register(tool, description, inputSchema, run) {
  server.registerTool(
    tool,
    {
      description,
      inputSchema:
        tool === 'workspace_editor_input'
          ? exactFields(inputSchema).refine(
              (args) =>
                args.action === 'insert'
                  ? args.text !== undefined && args.x === undefined && args.y === undefined
                  : args.text === undefined && args.x !== undefined && args.y !== undefined,
              {
                message:
                  'Use text for insert and both x and y for click or extend. Request not dispatched.',
              },
            )
          : exactFields(inputSchema),
    },
    async (args, context) => {
      let generation =
        tool === 'workspace_edit' ||
        tool === 'workspace_editor_input' ||
        tool === 'job_submit' ||
        tool === 'job_control'
          ? firewall.pauseGeneration()
          : undefined;
      const queuedObservation = tool === 'workspace_diff' || tool === 'workspace_language';
      try {
        if (queuedObservation || tool === 'workspace_editor_input') {
          generation = await firewall.admitBeforeDispatch(tool, context.signal);
          firewall.requireAdmissionFence(generation);
        } else if (tool === 'job_control') firewall.requireJobControl(tool, args.action);
        else firewall.require(tool);
        const result = await (queuedObservation || tool === 'workspace_editor_input'
          ? withWorkspaceHelper(() => run(args, generation, context.signal))
          : run(args, generation, context.signal));
        if (queuedObservation) firewall.requireAdmissionFence(generation);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        return coordinationFailure(error);
      }
    },
  );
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
  (args, generation, signal) =>
    editWhileActive(args.name, args.version, args.body, null, generation, signal),
);
register('workspace_changes', 'Compare the imported and current text.', { name }, (args) =>
  workspace.changes(args.name),
);
register(
  'workspace_diff',
  'Run a bounded unified diff of a staged document.',
  { name },
  (args, _generation, signal) => workspaceDiff(workspace.changes(args.name), signal),
);
if (existsSync(compiler)) {
  register(
    'workspace_language',
    'Inspect staged JS/TS diagnostics, symbols, definitions, references, hover types or rename locations. Offsets are zero-based UTF-16 code units.',
    {
      name,
      action: z.enum([
        'diagnostics',
        'symbols',
        'definition',
        'references',
        'hover',
        'renameLocations',
      ]),
      search: z.string().max(128).optional(),
      offset: z.number().int().min(0).max(65536).optional(),
    },
    (args, _generation, signal) => queryLanguage(workspace, args, signal),
  );
}
register(
  'workspace_snapshot',
  'Read one consistent version of explicitly selected documents.',
  { names: z.array(name).min(1).max(16) },
  ({ names }) => {
    const rows = workspace.db
      .prepare(
        'SELECT name,version,body FROM document WHERE name IN (' +
          names.map(() => '?').join(',') +
          ')',
      )
      .all(...names);
    if (rows.length !== names.length) throw Error('Missing or duplicate document.');
    return rows;
  },
);
const jobs = new WorkspaceJobs(workspace);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const priority = z.number().int().min(-5).max(5);
register(
  'job_submit',
  'Queue staged edits for the workspace worker. Set review to true on each step that needs approval.',
  {
    id,
    priority: priority.default(0),
    steps: z
      .array(
        exactFields({
          name,
          version: z.number().int().positive(),
          body: z.string().max(65536),
          review: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(16),
  },
  (args, generation, signal) =>
    writeJob(
      args.id,
      (options) => jobs.submit(args.id, args.steps, args.priority, options),
      generation,
      signal,
    ),
);
register('job_inspect', 'Inspect durable job state and committed step count.', { id }, (args) =>
  jobs.get(args.id),
);
register(
  'job_control',
  'Pause, resume, cancel or reprioritize a workspace job.',
  { id, action: z.enum(['pause', 'resume', 'cancel', 'priority']), priority: priority.optional() },
  (args, generation, signal) =>
    writeJob(
      args.id,
      (options) => jobs.control(args.id, args.action, args.priority, options),
      generation,
      signal,
      ['pause', 'cancel'].includes(args.action),
    ),
);
if (process.platform === 'darwin' && existsSync(editorBinary)) {
  const editor = new AppKitEditor(workspace, editWhileActive, firewall);
  server.registerTool(
    'workspace_editor_observe',
    {
      description:
        'Capture the connection-local macOS text view of a staged file, optionally scrolled to a vertical point offset.',
      inputSchema: exactFields({
        name,
        top: z.number().int().min(0).max(maximumEditorHeight).optional(),
      }),
    },
    async ({ name, top }, context) => {
      try {
        const generation = await firewall.admitObservation(
          'workspace_editor_observe',
          context.signal,
        );
        const { data, ...meta } = await withWorkspaceHelper(() =>
          editor.observe(name, top, generation, context.signal),
        );
        return {
          content: [
            { type: 'image', mimeType: 'image/png', data },
            { type: 'text', text: JSON.stringify(meta) },
          ],
        };
      } catch (error) {
        return coordinationFailure(error);
      }
    },
  );
  register(
    'workspace_editor_input',
    'Select or extend the local selection with a rendered coordinate, or insert staged text at the observed selection.',
    {
      frame: z.string().uuid(),
      action: z.enum(['click', 'extend', 'insert']),
      x: z.number().int().min(0).max(999).optional(),
      y: z.number().int().min(0).max(759).optional(),
      text: z.string().max(65536).optional(),
    },
    (args, generation, signal) => editor.input(args, generation, signal),
  );
}
if (process.platform === 'darwin' && existsSync(renderer)) {
  server.registerTool(
    'workspace_preview',
    {
      description: 'Render the first page of a staged UTF-8 document into an offscreen bitmap.',
      inputSchema: exactFields({ name }),
    },
    async ({ name }, context) => {
      try {
        const generation = await firewall.admitObservation('workspace_preview', context.signal);
        firewall.requireAdmissionFence(generation);
        const { body, version } = workspace.read(name);
        const pixels = await withWorkspaceHelper(() => renderDocument(body, context.signal));
        firewall.requireAdmissionFence(generation);
        if (!workspace.documentVersionMatches(name, version))
          throw new CoordinationError(
            'OBSERVATION_REQUIRED',
            'The staged document changed during rendering. Request a fresh preview.',
          );
        return {
          content: [
            { type: 'image', mimeType: 'image/png', data: pixels.toString('base64') },
            { type: 'text', text: JSON.stringify({ version, width: 1000, height: 760 }) },
          ],
        };
      } catch (error) {
        return coordinationFailure(error);
      }
    },
  );
}
server.registerTool(
  'runtime_decisions',
  {
    description: 'Read the last 128 local workspace dispatch decisions.',
    inputSchema: exactFields({}),
  },
  () => ({ content: [{ type: 'text', text: JSON.stringify(firewall.recent) }] }),
);
function stop() {
  // Closing the MCP transport aborts outstanding request signals before they can commit.
  lifetime.abort();
  lease?.close();
  return server.close();
}
process.stdin.once('end', stop);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
await server.connect(new ProcessStdioTransport(stop));
