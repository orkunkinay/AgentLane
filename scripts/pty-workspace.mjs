import { createPtyLease, recoverPtyLease } from '../src/pty-lease.js';
import { ContainerPty } from '../src/container-pty.js';
import { openEngine } from '../src/isolated-shell.js';
const [mode, path, socket, image, ...extra] = process.argv.slice(2);
if (
  !['create', 'destroy'].includes(mode) ||
  !path?.startsWith('/') ||
  !socket ||
  !image ||
  extra.length
)
  throw Error(
    'Supply create|destroy, an absolute private lease path, engine socket and pinned image ID.',
  );
const pty = new ContainerPty(await openEngine(socket, image), socket, image);
if (mode === 'create') await createPtyLease(path, pty);
else {
  const db = await recoverPtyLease(path, pty);
  try {
    await pty.close();
  } finally {
    db.close();
  }
}
