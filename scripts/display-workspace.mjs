import { issueDisplay, destroyDisplay } from '../src/display-lease.js';
import { openEngine } from '../src/isolated-shell.js';
const [command, path, socket, image] = process.argv.slice(2);
if (!['create', 'destroy'].includes(command) || !path?.startsWith('/') || !socket || !image)
  throw Error('Supply create|destroy, absolute lease file, socket and pinned display image ID.');
const engine = await openEngine(socket, image);
if (command === 'create') await issueDisplay(path, engine, image, socket);
else await destroyDisplay(path, engine, image, socket);
