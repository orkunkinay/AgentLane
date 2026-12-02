import { ControlRegistry } from '../src/control-registry.js';
const [action, directory, id, request] = process.argv.slice(2);
if (!directory)
  throw Error('Use init, list, history, pause, resume or cancel with a control directory.');
const registry = new ControlRegistry(directory, action === 'init');
try {
  const states = { pause: 'paused', resume: 'enabled', cancel: 'cancelled' };
  if (Object.hasOwn(states, action)) registry.set(id, states[action]);
  else if (['take', 'handback', 'decline'].includes(action))
    registry.decideHandoff(id, request, action);
  else if (!['init', 'list', 'history', 'requests', 'attention'].includes(action))
    throw Error('Invalid control command.');
  console.log(
    JSON.stringify(
      action === 'attention'
        ? registry.attentionSummary()
        : action === 'history'
          ? registry.history(id)
          : action === 'requests'
            ? registry.pendingHandoffs()
            : registry.list(),
      null,
      2,
    ),
  );
} finally {
  registry.close();
}
