import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, open, readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { extensionFiles } from '../scripts/extension-files.mjs';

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

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Identify the copied bytes before Chrome creates metadata or a test hook
// changes worker.js. Never publish arbitrary bundle paths or manifest text.
async function extensionEvidence(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
  const rows = [];
  for (const name of files) rows.push([name, sha256(await readFile(join(directory, name)))]);
  const members = rows.filter(([name]) => extensionFiles.includes(name));
  const { version } = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
  return {
    version:
      typeof version === 'string' && /^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(version) ? version : null,
    treeSha256: sha256(JSON.stringify(rows)),
    memberHashes: Object.fromEntries(members),
    additionalFiles: rows.length - members.length,
  };
}

export async function stageExtension(
  bundle,
  destination,
  instrumentation,
  { record = false } = {},
) {
  await copyTree(bundle, destination);
  const evidence = record ? await extensionEvidence(destination) : undefined;
  const workerPath = join(destination, 'worker.js');
  const worker = await open(
    workerPath,
    constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await worker.stat();
    if (!info.isFile() || info.nlink !== 1) throw Error('Expected a private worker copy.');
    await worker.writeFile(instrumentation);
  } finally {
    await worker.close();
  }
  if (evidence) evidence.instrumentedWorkerSha256 = sha256(await readFile(workerPath));
  return evidence;
}
