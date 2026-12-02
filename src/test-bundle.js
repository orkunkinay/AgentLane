// Sent as a fixed program to the trusted Node image. All user-supplied text arrives over stdin.
export function runNodeTests() {
  const fs = require('node:fs');
  const { spawnSync } = require('node:child_process');
  const bundle = JSON.parse(fs.readFileSync(0, 'utf8'));
  for (const file of bundle.files)
    fs.writeFileSync(file.name, file.body, { flag: 'wx', mode: 0o600 });
  const child = spawnSync(process.execPath, ['--test', bundle.entry], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  process.exit(child.status ?? 1);
}
export function testPayload(files, entry) {
  if (!Array.isArray(files) || !files.length || files.length > 16)
    throw Error('Select up to 16 staged files.');
  const names = new Set();
  for (const file of files) {
    if (
      typeof file.name !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(file.name) ||
      names.has(file.name) ||
      typeof file.body !== 'string' ||
      Buffer.byteLength(file.body) > 65536
    )
      throw Error('Invalid test file.');
    names.add(file.name);
  }
  if (!names.has(entry) || !/[.](cjs|mjs|js)$/.test(entry))
    throw Error('Select a staged JavaScript test entry.');
  return JSON.stringify({ files, entry });
}
