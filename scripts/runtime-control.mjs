import { ControlRegistry } from '../src/control-registry.js';
const [action, directory, id] = process.argv.slice(2);
if (!directory)
  throw Error('Use init, list, history, pause, resume or cancel with a control directory.');
const registry = new ControlRegistry(directory, action === 'init');
try {
  const states = { pause: 'paused', resume: 'enabled', cancel: 'cancelled' };
  if (Object.hasOwn(states, action)) registry.set(id, states[action]);
  else if (!['init', 'list', 'history'].includes(action)) throw Error('Invalid control command.');
  console.log(
    JSON.stringify(action === 'history' ? registry.history(id) : registry.list(), null, 2),
  );
} finally {
  registry.close();
}
