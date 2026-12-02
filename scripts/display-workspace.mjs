import { issueDisplay, attachDisplay } from '../src/display-lease.js';
import { VirtualDisplay } from '../src/virtual-display.js';
import { openEngine } from '../src/isolated-shell.js';
const [command, path, socket, image] = process.argv.slice(2);
if (!['create', 'destroy'].includes(command) || !path?.startsWith('/') || !socket || !image)
  throw Error('Supply create|destroy, absolute lease file, socket and pinned display image ID.');
const engine = await openEngine(socket, image);
if (command === 'create') await issueDisplay(path, engine, image, socket);
else {
  const display = new VirtualDisplay(engine, image);
  const lock = await attachDisplay(path, display, socket);
  try {
    await display.close();
  } finally {
    lock.close();
  }
}
