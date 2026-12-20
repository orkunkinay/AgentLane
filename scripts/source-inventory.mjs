// Shared, bounded proof schema. Paths are portable ASCII with exact case.
export const sourceLimits = Object.freeze({
  files: 4096,
  directories: 4096,
  depth: 16,
  member: 16 * 1024 * 1024,
  total: 128 * 1024 * 1024,
  proof: 2 * 1024 * 1024,
});
export const generatedSourceFiles = Object.freeze(['THIRD-PARTY-NOTICES.txt', 'sbom.cdx.json']);
export const proofName = 'source-provenance.json';
const object = (value, keys) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join('\0') === [...keys].sort().join('\0');
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export function sourceName(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    value.split('/').length <= sourceLimits.depth &&
    value
      .split('/')
      .every(
        (part) =>
          part.length <= 255 &&
          /^[A-Za-z0-9._@+-]+$/.test(part) &&
          part !== '.' &&
          part !== '..' &&
          !part.startsWith('-') &&
          !part.endsWith('.') &&
          !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  );
}
export function sourceInventory(proof, acceptsSource) {
  if (
    !object(proof, ['format', 'files', 'generated', 'sourceCommit', 'sourceDirty', 'lockSha256']) ||
    proof.format !== 2 ||
    typeof proof.sourceCommit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(proof.sourceCommit) ||
    proof.sourceDirty !== false ||
    !sha(proof.lockSha256) ||
    !Array.isArray(proof.files) ||
    !proof.files.length ||
    !Array.isArray(proof.generated) ||
    proof.generated.length !== 2 ||
    proof.files.length + proof.generated.length + 1 > sourceLimits.files
  )
    throw Error('Invalid source provenance');
  const files = new Map(),
    directories = new Set(['']),
    aliases = new Map();
  const remember = (path) => {
    const alias = path.toLowerCase();
    if (aliases.has(alias) && aliases.get(alias) !== path) throw Error('Source case alias');
    aliases.set(alias, path);
  };
  let total = 0,
    names = proofName.length;
  for (const [entries, generated] of [
    [proof.files, false],
    [proof.generated, true],
  ])
    for (const item of entries) {
      if (
        !object(item, ['path', 'bytes', 'sha256']) ||
        !sourceName(item.path) ||
        item.path === proofName ||
        (generated
          ? !generatedSourceFiles.includes(item.path)
          : !acceptsSource(item.path) || generatedSourceFiles.includes(item.path)) ||
        files.has(item.path) ||
        !Number.isSafeInteger(item.bytes) ||
        item.bytes < 0 ||
        item.bytes > sourceLimits.member ||
        !sha(item.sha256)
      )
        throw Error('Invalid source inventory');
      total += item.bytes;
      names += item.path.length;
      if (total > sourceLimits.total || names > 1024 * 1024)
        throw Error('Source inventory exceeds bounds');
      remember(item.path);
      files.set(item.path, item);
      const parts = item.path.split('/');
      for (let index = 1; index < parts.length; index++) {
        const path = parts.slice(0, index).join('/');
        remember(path);
        directories.add(path);
        if (directories.size > sourceLimits.directories)
          throw Error('Source directories exceed bounds');
      }
    }
  if (
    !generatedSourceFiles.every((path) => files.has(path)) ||
    !files.has('package.json') ||
    !files.has('package-lock.json')
  )
    throw Error('Incomplete source inventory');
  remember(proofName);
  for (const path of directories)
    if (files.has(path)) throw Error('Source file/directory collision');
  const children = new Map([...directories].map((path) => [path, new Map()]));
  for (const path of [...files.keys(), proofName, ...[...directories].filter(Boolean)]) {
    const parts = path.split('/'),
      name = parts.pop(),
      parent = parts.join('/');
    children.get(parent).set(name, directories.has(path) ? 'directory' : 'file');
  }
  return { files, directories, children, total };
}
