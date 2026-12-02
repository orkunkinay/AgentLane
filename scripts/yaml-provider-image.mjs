// Package only the operator-selected extension's regular JavaScript distribution files.
import {
  mkdirSync,
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openEngine } from '../src/isolated-shell.js';
import { containerId } from '../src/container-ownership.js';
const [socket, base, extension, ...extra] = process.argv.slice(2);
if (extra.length || !extension)
  throw Error(
    'Supply the engine socket, immutable Node image ID and operator-selected Red Hat YAML installation directory.',
  );
const manifest = JSON.parse(readFileSync(join(extension, 'package.json'), 'utf8'));
if (manifest.publisher !== 'redhat' || manifest.name !== 'vscode-yaml')
  throw Error('Select the Red Hat YAML extension.');
const { control } = await openEngine(socket, base);
const stage = mkdtempSync(join(tmpdir(), 'agentlane-provider-'));
let id;
try {
  const payload = join(stage, 'payload');
  mkdirSync(payload);
  chmodSync(payload, 0o755);
  const dist = join(extension, 'dist');
  let size = 0;
  const names = readdirSync(dist).filter((n) => /^[a-zA-Z0-9_.-]+\.js$/.test(n));
  if (!names.includes('languageserver.js') || names.length > 64)
    throw Error('Unsupported provider layout.');
  for (const name of names) {
    const p = join(dist, name),
      stat = lstatSync(p);
    size += stat.size;
    if (!stat.isFile() || size > 16 * 1024 * 1024) throw Error('Unsupported provider package.');
    copyFileSync(p, join(payload, name));
    chmodSync(join(payload, name), 0o644);
  }
  const messages = join(dist, 'l10n', 'bundle.l10n.json'),
    stat = lstatSync(messages);
  if (!stat.isFile() || stat.size > 1048576) throw Error('Unsupported localization file.');
  copyFileSync(messages, join(payload, 'bundle.l10n.json'));
  chmodSync(join(payload, 'bundle.l10n.json'), 0o644);
  id = containerId((await control(['create', base])).stdout);
  await control(['cp', payload + '/.', id + ':/opt/agentlane-yaml']);
  const image = (await control(['commit', id])).stdout.trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(image)) throw Error('Engine returned an unexpected image ID.');
  console.log(image);
} finally {
  try {
    if (id) await control(['rm', '-v', id]);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
