import { ControlRegistry } from '../src/control-registry.js';

// Trusted local operator command. Parse the entire invocation before opening
// SQLite, including in init mode. A trailing token must never change scope.
const states = { pause: 'paused', resume: 'enabled', cancel: 'cancelled' };
const decisions = ['take', 'handback', 'decline'];
const singleton = ['init', 'list', 'requests', 'attention'];
const targeted = ['history', 'observe'];
const version = /^[0-9A-F]{32}$/;
function parse(args) {
  const [action, directory, id, request, value] = args;
  if (!directory || directory.startsWith('-')) return;
  if (singleton.includes(action) && args.length === 2) return { action, directory };
  if (!id || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/.test(id)) return;
  if (targeted.includes(action) && args.length === 3) return { action, directory, id };
  if (decisions.includes(action)) {
    // The runtime allows request IDs beginning with a hyphen. Require
    // an explicit terminator to distinguish these from misplaced flags.
    const selected =
      args.length === 4 && !request.startsWith('-')
        ? request
        : args.length === 5 && request === '--'
          ? value
          : undefined;
    if (selected && /^[a-zA-Z0-9_-]{1,64}$/.test(selected))
      return { action, directory, id, request: selected };
  }
  if (Object.hasOwn(states, action)) {
    if (args.length === 3) return { action, directory, id };
    if (
      args.length === 5 &&
      request === '--if-version' &&
      (value === 'legacy' || version.test(value))
    )
      return { action, directory, id, expectedVersion: value === 'legacy' ? null : value };
  }
}
function fail(code) {
  process.exitCode = 1;
  console.error(JSON.stringify({ ok: false, code }));
}
function run(options) {
  if (!options) return fail('INVALID_COMMAND');
  const { action, directory, id, request, expectedVersion } = options;
  let registry;
  let failure = action === 'init' ? 'INITIALIZATION_UNCONFIRMED' : 'REGISTRY_UNAVAILABLE';
  try {
    registry = new ControlRegistry(directory, action === 'init');
    let reply;
    if (action === 'list' || action === 'init') reply = registry.list();
    else if (action === 'attention') reply = registry.attentionSummary();
    else if (action === 'requests') reply = registry.pendingHandoffs();
    else if (action === 'history') reply = registry.history(id);
    else if (action === 'observe') {
      const seen = registry.controlObservation(id);
      if (!seen) return fail('CONNECTION_UNAVAILABLE');
      reply = { id, control: seen.control, version: seen.version ?? 'legacy' };
    } else {
      // Reading the reply can fail after a committed operator decision.
      failure = 'CONTROL_OUTCOME_UNKNOWN';
      if (Object.hasOwn(states, action)) registry.set(id, states[action], { expectedVersion });
      else registry.decideHandoff(id, request, action);
      reply = registry.list().filter((row) => row.id === id);
    }
    console.log(JSON.stringify(reply, null, 2));
  } catch (error) {
    const code = error?.details?.code;
    fail(
      ['CONNECTION_CONTROL_CHANGED', 'CONNECTION_UNAVAILABLE', 'HANDOFF_CHANGED'].includes(code)
        ? code
        : failure,
    );
  } finally {
    registry?.close();
  }
}
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(
    JSON.stringify({
      directory: 'owner-only control registry',
      commands: Object.fromEntries([
        ...singleton.map((name) => [name, ['directory']]),
        ...targeted.map((name) => [name, ['directory', 'connection']]),
        ...Object.keys(states).map((name) => [
          name,
          ['directory', 'connection', '[--if-version version]'],
        ]),
        ...decisions.map((name) => [name, ['directory', 'connection', '[--]', 'request']]),
      ]),
      mutates: ['init', ...Object.keys(states), ...decisions],
      version:
        'Use the version returned by observe. On an uncertain outcome inspect before acting again.',
    }),
  );
} else run(parse(args));
