import { constants } from 'node:fs';
import { cp, lstat, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';

// Fixture code must still be trusted. A plain recursive cp preserves symlinks,
// so a later write to an instrumented file could modify the original checkout.
async function regularEntry(path) {
  const entry = await lstat(path);
  if (!entry.isFile() && !entry.isDirectory())
    throw Error('Fixture sources must contain only regular files and directories.');
  return true;
}

async function copyTree(source, destination) {
  if (!(await lstat(source)).isDirectory()) throw Error('Expected a fixture source directory.');
  await mkdir(destination, { mode: 0o700 });
  await cp(source, destination, {
    recursive: true,
    force: false,
    filter: regularEntry,
  });
}

export async function copyFixtureSources(
  source,
  destination,
  extension = join(source, 'extension'),
) {
  await copyTree(extension, join(destination, 'extension'));
  await copyTree(join(source, 'src'), join(destination, 'src'));
  await cp(join(source, 'package.json'), join(destination, 'package.json'), {
    force: false,
    errorOnExist: true,
    filter: regularEntry,
  });
}

export async function stageExtension(bundle, destination, instrumentation) {
  await copyTree(bundle, destination);
  const worker = await open(
    join(destination, 'worker.js'),
    constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await worker.stat();
    if (!info.isFile() || info.nlink !== 1) throw Error('Expected a private worker copy.');
    await worker.writeFile(instrumentation);
  } finally {
    await worker.close();
  }
}
