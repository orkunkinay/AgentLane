const vscode = require('vscode');
const { pathToFileURL } = require('node:url');
const { captureBuffer, reviewBuffer, applyReview } = require('./buffer.cjs');
const { bindCreatedResource, openSelection } = require('./resource-selection.cjs');
const { join } = require('node:path');

const workspaceJobStates = ['waiting_for_approval', 'running', 'suspended', 'queued'];
const queueJobStates = ['running', 'cancelling', 'outcome_unknown', 'suspended', 'queued'];
const dashboardJobLimit = 32;

function groupJobs(jobs, states) {
  const byState = new Map(states.map((state) => [state, []]));
  const history = [];
  for (const job of jobs) (byState.get(job.state) ?? history).push(job);
  return { pending: Array.from(byState.values()).flatMap((jobs) => jobs.reverse()), history };
}

function undisplayedJobs(total, label) {
  const remaining = total - dashboardJobLimit;
  if (remaining > 0) return remaining + ' more ' + label + (remaining === 1 ? ' job' : ' jobs');
}

exports.activate = async function (context) {
  const load = (name) => import(pathToFileURL(join(context.extensionPath, 'runtime', name)).href);
  const debugObservation = new (require('./debug.cjs').DebugObservation)();
  context.subscriptions.push(debugObservation);
  const { ControlRegistry } = await load('control-registry.js');
  const { attentionControl, readActivePause } = await load('attention-control.js');
  const { ShellQueue } = await load('shell-queue.js');
  const { Workspace, sqliteBusy } = await load('workspace.js');
  const { WorkspaceJobs } = await load('workspace-jobs.js');
  const noWait = { waitForLocks: false };
  const resourceBusy = (error) => sqliteBusy(error) || error.details?.code === 'RESOURCE_BUSY';
  let registry, pendingRegistry, shellQueue, pendingQueue;
  let registryGeneration = 0,
    queueGeneration = 0;
  function selectRegistry(directory) {
    const { value, pending } = openSelection(
      directory,
      'control.sqlite',
      (path) => new ControlRegistry(path, false, noWait),
      resourceBusy,
      'control directory or registry',
    );
    pendingRegistry?.close();
    registry?.close();
    registry = value;
    pendingRegistry = pending;
    registryGeneration++;
  }
  function selectQueue(directory) {
    const { value, pending } = openSelection(
      directory,
      'queue.sqlite',
      (path) => ShellQueue.openForOperator(path, noWait),
      sqliteBusy,
      'background queue',
    );
    pendingQueue?.close();
    shellQueue?.close();
    shellQueue = value;
    pendingQueue = pending;
    queueGeneration++;
  }
  function readResource(resource, label, read) {
    if (!resource) return {};
    try {
      return { data: read() };
    } catch (error) {
      return { message: label + (resourceBusy(error) ? ' busy' : ' unavailable') };
    }
  }
  function readRegistry(read) {
    if (pendingRegistry) {
      const value = pendingRegistry.load();
      if (!value) return { message: 'Runtime registry ' + pendingRegistry.state };
      registry = value;
      pendingRegistry = undefined;
    }
    return readResource(registry, 'Runtime registry', () => {
      const connection = registry.current();
      return connection.readSnapshot(() => read(connection));
    });
  }
  function operatorResource(current) {
    try {
      return current();
    } catch (error) {
      refresh();
      throw error;
    }
  }
  function resourceNotice(message) {
    const item = new vscode.TreeItem(message);
    item.tooltip = 'Data could not be read. Refresh when the resource is available.';
    return item;
  }
  function firewallItem() {
    let label;
    try {
      label = attentionControl('status')
        ? 'Background dispatch paused'
        : 'Background dispatch enabled';
    } catch {
      label = 'Cannot verify background dispatch status';
    }
    const item = new vscode.TreeItem(label);
    item.iconPath = new vscode.ThemeIcon('shield');
    item.tooltip =
      'Attention Firewall for the state directory configured for this VS Code instance.';
    return item;
  }
  let workspaceSelection,
    pendingWorkspace,
    generation = 0,
    sourceGrant;
  function openWorkspace(directory, sources) {
    return new Workspace(directory, sources, noWait);
  }
  function readWorkspace(read) {
    if (pendingWorkspace) {
      const value = pendingWorkspace.load();
      if (!value) return { message: 'Staged workspace ' + pendingWorkspace.state };
      workspaceSelection = value;
      pendingWorkspace = undefined;
    }
    return readResource(workspaceSelection, 'Staged workspace', () => {
      const { workspace, jobs } = currentWorkspace();
      return read(workspace, jobs);
    });
  }
  function currentWorkspace() {
    try {
      return workspaceSelection.current();
    } catch (error) {
      sourceGrant = undefined;
      throw error;
    }
  }
  function readQueue() {
    if (pendingQueue) {
      const value = pendingQueue.load();
      if (!value) return { message: 'Background queue ' + pendingQueue.state };
      shellQueue = value;
      pendingQueue = undefined;
    }
    return readResource(shellQueue, 'Background queue', () => {
      const queue = shellQueue.current();
      return { kind: queue.kind, jobs: queue.list() };
    });
  }
  const changed = new vscode.EventEmitter();
  const active = () => {
    if (pendingWorkspace)
      throw Error('Staged workspace ' + pendingWorkspace.state + '. Refresh the Control Center.');
    if (!workspaceSelection) throw Error('Select an initialized AgentLane workspace first.');
    return operatorResource(currentWorkspace);
  };
  const check = (item) => {
    if (item?.generation !== generation)
      throw Error('Workspace selection changed. Refresh and select again.');
    return active();
  };
  const view = vscode.window.createTreeView('agentlane.work', {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getTreeItem: (item) => item,
      getChildren(parent) {
        if (parent?.agentId && registry && registry === parent.registry) {
          const { data, message } = readRegistry((connection) => connection.history(parent.agentId));
          if (message) return [resourceNotice(message)];
          return (data ?? []).map((event) => {
            const item = new vscode.TreeItem(event.adapter + ' · ' + event.intent);
            item.description =
              event.outcome + (event.elapsed === null ? '' : ' · ' + event.elapsed + ' ms');
            return item;
          });
        }
        if (parent) return [];
        const { data, message } = readRegistry((connection) => ({
          agents: connection.list(),
          requests: connection.pendingHandoffs(),
        }));
        const queued = readQueue();
        const staged = readWorkspace((workspace, jobs) => ({
          documents: workspace.list(),
          tasks: jobs.list(),
          worker: jobs.workerStatus(),
        }));
        const notices = [message, queued.message, staged.message].filter(Boolean).map(resourceNotice);
        const agents = (data?.agents ?? []).map((agent) => {
          const item = new vscode.TreeItem(
            agent.adapters + ' · ' + agent.id.slice(0, 8),
            vscode.TreeItemCollapsibleState.Collapsed,
          );
          item.description =
            agent.control +
            ' · ' +
            agent.heartbeat +
            ' · ' +
            Math.round(agent.rss / 1048576) +
            ' MiB';
          item.agentId = agent.id;
          item.id = agent.id;
          item.registry = registry;
          item.contextValue = 'runtime';
          item.iconPath = new vscode.ThemeIcon('server-environment');
          return item;
        });
        const handoffs = (data?.requests ?? []).map((row) => {
          const item = new vscode.TreeItem(
            (row.state === 'waiting' ? 'Assistance requested' : 'Human control') +
              ' · ' +
              row.adapter,
          );
          item.description = {
            authentication: 'Authentication',
            native_dialog: 'Native dialog',
            manual_review: 'Manual review',
          }[row.reason];
          item.iconPath = new vscode.ThemeIcon('person');
          item.tooltip = 'Connection ' + row.agent.slice(0, 8) + ' · request ' + row.request;
          item.request = row;
          item.registry = registry;
          item.command = {
            command: 'agentlane.handoff',
            title: 'Review assistance request',
            arguments: [item],
          };
          return item;
        });
        const queueJobs = groupJobs(queued.data?.jobs ?? [], queueJobStates);
        const commandItem = (job) => {
          const item = new vscode.TreeItem(
            (queued.data.kind === 'browser' ? 'Chrome · ' : 'Shell · ') + job.id.slice(0, 8),
          );
          item.description = job.state + ' · priority ' + job.priority;
          item.tooltip = job.id;
          item.contextValue = 'shellJob';
          item.queue = shellQueue;
          item.jobId = job.id;
          item.id = 'queue:' + queueGeneration + ':' + job.id;
          item.iconPath = new vscode.ThemeIcon('terminal');
          item.command = {
            command: 'agentlane.shellJob',
            title: 'Inspect shell job',
            arguments: [item],
          };
          return item;
        };
        const prefix = [firewallItem(), ...notices, ...handoffs, ...agents];
        const pendingCommands = queueJobs.pending.map(commandItem);
        const commandHistory = queueJobs.history.map(commandItem);
        if (!staged.data) return [...prefix, ...pendingCommands, ...commandHistory];
        const documents = staged.data.documents.map(({ name, version }) => {
          const item = new vscode.TreeItem(name);
          item.description = 'version ' + version;
          item.generation = generation;
          item.name = name;
          item.command = {
            command: 'agentlane.preview',
            title: 'Inspect staged changes',
            arguments: [item],
          };
          item.iconPath = new vscode.ThemeIcon('file');
          return item;
        });
        const stagedJobs = groupJobs(staged.data.tasks, workspaceJobStates);
        const taskItem = (job) => {
          const item = new vscode.TreeItem(job.id);
          item.description = job.state + ' · ' + job.progress + '/' + job.total;
          item.tooltip = job.error || 'Priority ' + job.priority;
          item.contextValue = 'job';
          item.generation = generation;
          item.jobId = job.id;
          item.id = 'workspace:' + generation + ':' + job.id;
          item.iconPath = new vscode.ThemeIcon('tasklist');
          return item;
        };
        const sample = staged.data.worker;
        const worker = new vscode.TreeItem(
          sample.state === 'recent'
            ? 'Worker online'
            : sample.state === 'stale'
              ? 'Worker heartbeat overdue'
              : 'Waiting for worker',
        );
        worker.description = sample.rss
          ? Math.round(sample.rss / 1048576) + ' MiB · ' + sample.admission
          : '';
        worker.iconPath = new vscode.ThemeIcon('server-process');
        return [
          ...prefix,
          ...stagedJobs.pending.filter(({ state }) => state === 'waiting_for_approval').map(taskItem),
          ...pendingCommands,
          ...stagedJobs.pending.filter(({ state }) => state !== 'waiting_for_approval').map(taskItem),
          worker,
          ...documents,
          ...stagedJobs.history.map(taskItem),
          ...commandHistory,
        ];
      },
    },
  });
  const dashboard = require('./dashboard.cjs').dashboard(
    (selected) => {
      const { data, message } = readRegistry((connection) => {
        const agents = connection.list();
        return {
          agents,
          requests: connection.pendingHandoffs(),
          attention: connection.attentionSummary(),
          recent: agents.slice(0, 4).flatMap((agent) => connection.history(agent.id).slice(0, 4)),
        };
      });
      const { agents = [], requests = [], attention, recent = [] } = data ?? {};
      const queued = readQueue();
      const staged = readWorkspace((workspace, jobs) => {
        const documents = workspace.list();
        let preview = null;
        if (selected?.generation === generation && documents.some(({ name }) => name === selected.name)) {
          const doc = workspace.read(selected.name);
          preview = { label: selected.name + ' · version ' + doc.version, body: doc.body };
        }
        return { documents, tasks: jobs.list(), worker: jobs.workerStatus(), held: workspace.isHeld(), preview };
      });
      const { worker, held, preview = null } = staged.data ?? {};
      const stagedJobs = groupJobs(staged.data?.tasks ?? [], workspaceJobStates);
      const queuedJobs = groupJobs(queued.data?.jobs ?? [], queueJobStates);
      const workspaceJobs = [...stagedJobs.pending, ...stagedJobs.history];
      const queueJobs = [...queuedJobs.pending, ...queuedJobs.history];
      const moreJobs = [
        undisplayedJobs(workspaceJobs.length, 'staged'),
        undisplayedJobs(queueJobs.length, 'background'),
      ].filter(Boolean).join(' and ');
      const notices = [message, staged.message, queued.message].filter(Boolean);
      const connectionSections = [
        {
          name: 'Human assistance',
          empty: message ?? (registry ? 'No pending requests.' : 'Select a runtime control directory.'),
          rows: requests.map((request) => ({
            label: request.adapter + ' · ' + request.reason,
            detail: request.state,
            button: 'Review',
            binding: [registryGeneration, request.agent, request.request, request.state],
            action: { command: 'handoff', item: { request, registry } },
          })),
        },
        {
          name: 'Connections',
          empty: message ?? (registry ? 'No recent connections.' : 'Select a runtime control directory.'),
          rows: agents.map((a) => ({
            label: a.adapters + ' · ' + a.id.slice(0, 8),
            detail: a.control + ' · ' + a.heartbeat + ' · ' + Math.round(a.rss / 1048576) + ' MiB',
            button: 'Manage',
            binding: [registryGeneration, a.id],
            action: { command: 'agent', item: { agentId: a.id, registry } },
          })),
        },
      ];
      const workspaceSections = [
        {
          name: 'Jobs',
          empty: staged.message || queued.message
            ? 'Some job data is unavailable.'
            : 'No jobs in the selected resources.',
          summary: moreJobs ? moreJobs + ' in the tree.' : undefined,
          rows: [
            ...workspaceJobs.slice(0, dashboardJobLimit).map((j) => ({
              label: j.id,
              detail: j.state + ' · ' + j.progress + '/' + j.total,
              button: j.state === 'waiting_for_approval' ? 'Review'
                : workspaceJobStates.includes(j.state) ? 'Manage' : undefined,
              binding: [generation, j.id],
              action: { command: 'control', item: { jobId: j.id, generation } },
            })),
            ...queueJobs.slice(0, dashboardJobLimit).map((j) => ({
              label: queued.data.kind + ' · ' + j.id.slice(0, 8),
              detail: j.state,
              button: 'Inspect',
              binding: [queueGeneration, j.id],
              action: { command: 'shellJob', item: { jobId: j.id, queue: shellQueue } },
            })),
          ],
        },
        {
          name: 'Staged documents',
          empty: staged.message ?? 'Select a workspace to inspect its documents.',
          rows: (staged.data?.documents ?? []).map((d) => ({
            label: d.name,
            detail: 'Version ' + d.version,
            button: 'Live preview',
            binding: [generation, d.name],
            action: { preview: { name: d.name, generation } },
          })),
        },
      ];
      const metricSections = [
        {
          name: 'Attention Firewall',
          empty: message ?? (registry ? 'No retained dispatch decisions or handoffs.' : 'Select a runtime control directory.'),
          rows: [
            ...Object.entries(attention?.admissions ?? {}).map(([label, n]) => ({label, detail:n + ' retained operations'})),
            ...Object.entries(attention?.requests ?? {}).map(([state, n]) => ({label:'Assistance · ' + state, detail:n + ' retained requests'})),
          ],
        },
        {
          name: 'Recent operations',
          empty: 'No retained actions in the most recent connections.',
          rows: recent.map((event) => ({
            label: event.adapter + ' · ' + event.intent,
            detail: event.outcome + (event.elapsed === null ? '' : ' · ' + event.elapsed + ' ms'),
          })),
        },
      ];
      return {
        status:
          String(firewallItem().label) +
          (notices.length ? ' · ' + notices.join(' · ') : '') +
          (worker ? ' · staged worker ' + worker.state : '') +
          (staged.data
            ? ' · ' + (held ? 'human owns workspace' : 'agent owns staged workspace')
            : ''),
        sections: message
          ? workspaceSections
          : [...connectionSections, ...workspaceSections, ...metricSections],
        scope: [registryGeneration, generation, queueGeneration],
        ownership: staged.data ? { generation } : undefined,
        preview,
      };
    },
    (action) => vscode.commands.executeCommand('agentlane.' + action.command, action.item),
  );
  context.subscriptions.push(dashboard);
  function refresh() {
    dashboard.refresh();
    const ownership = readWorkspace((workspace) => workspace.isHeld());
    view.message = ownership.message ?? (
      workspaceSelection
        ? ownership.data ? 'Human control · staged edits paused' : 'Agent control · staging enabled'
        : shellQueue
          ? 'Background jobs'
          : pendingQueue
            ? 'Background queue ' + pendingQueue.state
            : pendingRegistry
              ? 'Runtime registry ' + pendingRegistry.state
              : registry
                ? 'Runtime connections'
                : 'Select a workspace or control directory to begin.'
    );
    changed.fire();
  }
  const register = (name, fn) =>
    context.subscriptions.push(
      vscode.commands.registerCommand('agentlane.' + name, async (...args) => {
        try {
          await fn(...args);
        } catch (error) {
          if (['JOB_CHANGED', 'CONNECTION_CONTROL_CHANGED', 'ATTENTION_PAUSE_CHANGED'].includes(error.details?.code))
            refresh();
          await vscode.window.showErrorMessage(
            sqliteBusy(error) ? 'The selected resource is busy. Refresh and try again.' : error.message,
          );
        }
      }),
    );
  register('dashboard', () => dashboard.show());
  register('emergencyPause', () => {
    attentionControl('pause');
    refresh();
  });
  register('emergencyResume', async () => {
    const expectedPause = readActivePause();
    if (expectedPause === null) {
      refresh();
      return;
    }
    const resume = 'Resume background dispatch';
    if (
      (await vscode.window.showQuickPick([resume], {
        placeHolder: 'Allow new work in this AgentLane state directory?',
      })) === resume
    ) {
      attentionControl('resume', undefined, { expectedPause });
      refresh();
    }
  });
  register('selectQueue', async () => {
    const paths = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Inspect background job queue',
    });
    if (!paths?.length) return;
    selectQueue(paths[0].fsPath);
    refresh();
  });
  register('shellJob', async (item) => {
    if (!shellQueue || item?.queue !== shellQueue)
      throw Error('Select a job from the current queue.');
    const observed = operatorResource(shellQueue.current).status(item.jobId);
    const { state } = observed;
    const choices = [
      'Inspect result',
      ...({
        queued: ['pause', 'cancel', 'priority'],
        suspended: ['resume', 'cancel', 'priority'],
        running: ['cancel'],
      }[state] ?? []),
    ];
    const action = await vscode.window.showQuickPick(choices, {
      placeHolder: item.jobId + ' · ' + state,
    });
    if (!action) return;
    if (item.queue !== shellQueue) throw Error('Queue selection changed.');
    if (action === 'Inspect result') {
      const { state: latestState, result } = operatorResource(shellQueue.current).status(item.jobId);
      const content = JSON.stringify({ id: item.jobId, state: latestState, result }, null, 2);
      if (snapshots.size >= 32) throw Error('Close a review before opening another.');
      const uri = vscode.Uri.from({
        scheme,
        path: '/' + require('node:crypto').randomUUID() + '/job-result.json',
      });
      snapshots.set(uri.toString(), content);
      try {
        const document = await vscode.workspace.openTextDocument(uri);
        if (item.queue !== shellQueue) throw Error('Queue selection changed.');
        operatorResource(shellQueue.current);
        await vscode.window.showTextDocument(document, { preview: true });
      } catch (error) {
        snapshots.delete(uri.toString());
        throw error;
      }
      return;
    }
    const priority =
      action === 'priority'
        ? await vscode.window.showQuickPick(Array.from({ length: 11 }, (_, i) => String(i - 5)))
        : undefined;
    if (action === 'priority' && priority === undefined) return;
    if (item.queue !== shellQueue) throw Error('Queue selection changed.');
    const options = action === 'cancel' ? undefined : { expected: observed };
    operatorResource(shellQueue.current).control(
      item.jobId, action, Number(priority), options,
    );
    refresh();
  });
  register('registry', async () => {
    const paths = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Select control directory',
    });
    if (!paths?.length) return;
    selectRegistry(paths[0].fsPath);
    refresh();
  });
  register('handoff', async (item) => {
    if (!registry || item?.registry !== registry)
      throw Error('Select a current assistance request.');
    operatorResource(registry.current);
    const { agent, request, state, adapter } = item.request;
    const choices =
      state === 'waiting'
        ? [
            { label: 'Take control manually', value: 'take' },
            { label: 'Decline request', value: 'decline' },
          ]
        : [{ label: 'Return control to agent', value: 'handback' }];
    const choice = await vscode.window.showQuickPick(choices, {
      placeHolder: adapter + ' · ' + request + ' · No window will be activated',
    });
    if (!choice) return;
    if (item.registry !== registry) throw Error('Control directory changed.');
    operatorResource(registry.current).decideHandoff(agent, request, choice.value, { wait: false });
    refresh();
  });
  register('agent', async (item) => {
    if (!registry || registry !== item?.registry)
      throw Error('Select an active runtime connection.');
    const observed = operatorResource(registry.current).controlObservation(item.agentId, { wait: false });
    if (!observed || !['enabled', 'paused'].includes(observed.control))
      throw Error('The runtime connection has ended.');
    const choices = [
      observed.control === 'enabled' ? 'Pause new operations' : 'Resume operations',
      'Cancel connection',
    ];
    const action = await vscode.window.showQuickPick(choices, {
      placeHolder: item.agentId + ' · ' + observed.control,
    });
    if (!action) return;
    if (registry !== item.registry) throw Error('Control directory changed.');
    operatorResource(registry.current).set(
      item.agentId,
      {
        'Pause new operations': 'paused',
        'Resume operations': 'enabled',
        'Cancel connection': 'cancelled',
      }[action],
      { wait: false, expectedVersion: action === 'Cancel connection' ? undefined : observed.version },
    );
    refresh();
  });
  register('select', async () => {
    const paths = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Inspect AgentLane workspace',
    });
    if (!paths?.length) return;
    selectWorkspace(paths[0].fsPath);
  });
  function prepareWorkspace(next) {
    let nextJobs;
    try {
      nextJobs = new WorkspaceJobs(next);
    } catch (e) {
      next.close();
      throw e;
    }
    return { workspace: next, jobs: nextJobs, close: () => next.close() };
  }
  function replaceWorkspace(value, pending) {
    pendingWorkspace?.close();
    workspaceSelection?.close();
    workspaceSelection = value;
    pendingWorkspace = pending;
    generation++;
    sourceGrant = undefined;
    refresh();
  }
  function selectCreatedWorkspace(directory, next) {
    const value = bindCreatedResource(
      directory,
      'workspace.sqlite',
      prepareWorkspace(next),
      'staged workspace',
    );
    replaceWorkspace(value);
  }
  function selectWorkspace(directory) {
    const { value, pending } = openSelection(
      directory,
      'workspace.sqlite',
      (path) => prepareWorkspace(openWorkspace(path)),
      sqliteBusy,
      'staged workspace',
    );
    replaceWorkspace(value, pending);
  }
  register('stageDebug', async () => {
    const session = vscode.debug.activeDebugSession;
    if (!session) throw Error('Select a paused Node debug session.');
    const parent = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Stage selected debug stack here',
    });
    if (!parent?.length) return;
    if (vscode.debug.activeDebugSession !== session) throw Error('Selected debug session changed.');
    const stack = await debugObservation.snapshot(session);
    if (vscode.debug.activeDebugSession !== session) throw Error('Selected debug session changed.');
    const destination = join(parent[0].fsPath, 'agentlane-' + require('node:crypto').randomUUID());
    selectCreatedWorkspace(
      destination,
      openWorkspace(destination, [
        { name: 'debug-stack.json', body: JSON.stringify(stack, null, 2) },
      ]),
    );
    await vscode.window.showInformationMessage('Staged debug stack in ' + destination);
  });
  register('stageBuffer', async () => {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.uri.scheme !== 'file')
      throw Error('Open a local text file to stage a copy.');
    const parent = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Create private staged copy here',
    });
    if (!parent?.length) return;
    if (document.isClosed || vscode.window.activeTextEditor?.document !== document)
      throw Error('Active document changed. Select the document again.');
    const grant = captureBuffer(document);
    const destination = join(parent[0].fsPath, 'agentlane-' + require('node:crypto').randomUUID());
    selectCreatedWorkspace(destination, openWorkspace(destination, grant.sources));
    sourceGrant = { document, name: grant.name, version: grant.version };
    await vscode.window.showInformationMessage('Staged workspace created in ' + destination);
  });
  register('mergeBuffer', async () => {
    active();
    const originalGrant = sourceGrant, selected=generation;
    if (!originalGrant || vscode.window.activeTextEditor?.document !== originalGrant.document)
      throw Error('Select the original staged editor buffer in this session.');
    const parent = await vscode.window.showOpenDialog({
      canSelectFiles:false,canSelectFolders:true,canSelectMany:false,
      openLabel:'Create separate merge review here',
    });
    if (!parent?.length) return;
    const {mergeText}=await load('workspace-merge.js');
    const { workspace } = check({generation:selected});
    const current=captureBuffer(originalGrant.document);
    const staged=workspace.changes(originalGrant.name);
    const merged=mergeText(current.sources[0].body,staged.original,staged.body);
    if (workspace.read(current.name).version!==staged.version) throw Error('Staged text changed during merge preparation.');
    const destination=join(parent[0].fsPath,'agentlane-'+require('node:crypto').randomUUID());
    const next=openWorkspace(destination,current.sources);
    try {
      if(merged!==current.sources[0].body) next.edit(current.name,1,merged);
    } catch(error) {next.close();throw error;}
    selectCreatedWorkspace(destination, next);
    sourceGrant={document:current.document,name:current.name,version:current.version};
    await showReview(current.name,current.sources[0].body,merged);
  });
  register('applyBuffer', async () => {
    const { workspace } = active();
    const selected = generation;
    const review = reviewBuffer(sourceGrant, workspace);
    const { captured, name } = review;
    if (captured.original === captured.body) return;
    const apply = 'Apply staged text to active buffer';
    if (
      (await vscode.window.showQuickPick([apply], {
        placeHolder: name + ' · staged version ' + captured.version,
      })) !== apply
    )
      return;
    check({ generation: selected });
    await applyReview(review, workspace);
  });
  register('refresh', refresh);
  register('ownership', async (item) => {
    const { workspace } = item ? check(item) : active();
    const selected = generation;
    const { held, epoch } = workspace.ownership();
    const choice = held ? 'Return control to agent' : 'Take over workspace';
    if (
      (await vscode.window.showQuickPick([choice], {
        placeHolder: 'Change staged workspace ownership',
      })) !== choice
    )
      return;
    check({ generation: selected });
    workspace.hold(!held, epoch);
    refresh();
  });
  register('control', async (item) => {
    const { jobs } = check(item);
    const observed = jobs.get(item.jobId);
    const choices = {
      waiting_for_approval: ['review', 'cancel'],
      queued: ['pause', 'cancel', 'priority'],
      running: ['pause', 'cancel', 'priority'],
      suspended: ['resume', 'cancel', 'priority'],
    }[observed.state];
    if (!choices) throw Error('Job is terminal.');
    const action = await vscode.window.showQuickPick(choices, {
      placeHolder: item.jobId + ' · ' + observed.state,
    });
    if (!action) return;
    check(item);
    if (action === 'review') {
      const pending = jobs.review(item.jobId);
      const warnChanged = () =>
        vscode.window.showWarningMessage(
          'The staged document changed. Submit a new proposal for the current version.',
        );
      if (pending.current.version !== pending.expectedVersion) return warnChanged();
      await showReview(pending.name, pending.current.body, pending.proposed);
      check(item);
      if (jobs.review(item.jobId).receipt !== pending.receipt) return warnChanged();
      const choice = await vscode.window.showQuickPick(
        ['Approve this staged edit', 'Decline this staged edit'],
        { placeHolder: item.jobId + ' · ' + pending.name },
      );
      if (!choice) return;
      check(item);
      jobs.decide(item.jobId, pending.receipt, choice.startsWith('Approve'));
      refresh();
      return;
    }
    const priority =
      action === 'priority'
        ? await vscode.window.showQuickPick(Array.from({ length: 11 }, (_, i) => String(i - 5)))
        : undefined;
    if (action === 'priority' && priority === undefined) return;
    check(item);
    const options = action === 'cancel' ? undefined : { expected: observed };
    jobs.control(item.jobId, action, Number(priority), options);
    refresh();
  });
  const snapshots = new Map();
  const scheme = 'agentlane-review';
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(scheme, {
      provideTextDocumentContent(uri) {
        return snapshots.get(uri.toString()) ?? '';
      },
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => snapshots.delete(doc.uri.toString())),
  );
  register('preview', async (item) => {
    const { workspace } = check(item);
    const { original, body } = workspace.changes(item.name);
    await showReview(item.name, original, body);
  });
  async function showReview(name, original, body) {
    if (snapshots.size >= 32) throw Error('Close a review before opening another.');
    const token = require('node:crypto').randomUUID();
    const before = vscode.Uri.from({ scheme, path: '/' + token + '/imported' });
    const after = vscode.Uri.from({ scheme, path: '/' + token + '/staged' });
    snapshots.set(before.toString(), original);
    snapshots.set(after.toString(), body);
    try {
      await vscode.commands.executeCommand(
        'vscode.diff',
        before,
        after,
        name + ' · change review',
        { preview: true },
      );
    } catch (error) {
      snapshots.delete(before.toString());
      snapshots.delete(after.toString());
      throw error;
    }
  }
  const timer = setInterval(() => {
    if (view.visible) refresh();
    else dashboard.refresh();
  }, 3000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
  context.subscriptions.push(view, changed, {
    dispose: () => {
      pendingWorkspace?.close();
      pendingQueue?.close();
      pendingRegistry?.close();
      workspaceSelection?.close();
      registry?.close();
      shellQueue?.close();
    },
  });
  const defaults = [
    [
      'AGENTLANE_CONTROL_DIR',
      (path) => {
        selectRegistry(path);
      },
    ],
    ['AGENTLANE_WORKSPACE_DIR', selectWorkspace],
    [
      'AGENTLANE_JOB_QUEUE',
      (path) => {
        selectQueue(path);
      },
    ],
  ];
  for (const [key, open] of defaults)
    if (process.env[key]) {
      try {
        open(process.env[key]);
      } catch {
        view.description = 'A configured directory is unavailable';
      }
    }
  refresh();
};
