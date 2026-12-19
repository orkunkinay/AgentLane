import { readFile, readdir, mkdir, writeFile, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
const secretRules = [
  ['private-key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{60,})/],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['provider-key', /\bsk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{32,}/],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{24,}/],
  ['gitlab-token', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['npm-token', /\bnpm_[A-Za-z0-9]{36}/],
  ['google-key', /\bAIza[A-Za-z0-9_-]{35}/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}/],
];
function entropy(value) {
  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) || 0) + 1);
  return [...counts.values()].reduce(
    (total, count) => total - (count / value.length) * Math.log2(count / value.length),
    0,
  );
}
export function secretFindings(text) {
  const normalized = String(text).replace(/\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (_all, u, x) =>
    String.fromCharCode(parseInt(u || x, 16)),
  );
  const findings = new Set(
    secretRules.filter(([, rule]) => rule.test(normalized)).map(([id]) => id),
  );
  for (const match of normalized.matchAll(
    /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|secret|token|password|authorization)\b["']?\s*[:=]\s*["']([A-Za-z0-9/+_.=-]{20,})["']/gi,
  )) {
    if (entropy(match[1]) >= 4.2) findings.add('credential-assignment');
  }
  // Inspect bounded literal base64 payloads without decoding arbitrary files or executing code.
  for (const match of normalized.matchAll(/["']([A-Za-z0-9+/]{40,4096}={0,2})["']/g)) {
    const decoded = Buffer.from(match[1], 'base64').toString('utf8');
    if (secretRules.some(([, rule]) => rule.test(decoded))) findings.add('encoded-credential');
  }
  return [...findings].sort();
}
export function scanSecret(text) {
  return secretFindings(text).length > 0;
}
export function scanReleaseBytes(bytes, name = '') {
  if (bytes.length > 16 * 1024 * 1024) throw Error('Secret scan input exceeds bound');
  let expanded = bytes;
  if (name.endsWith('.gz')) expanded = gunzipSync(bytes, { maxOutputLength: 16 * 1024 * 1024 });
  const rules = secretFindings(expanded.toString('utf8'));
  if (rules.length)
    throw Error('Potential credential detected by release scan (' + rules.join(', ') + ')');
  return expanded.length;
}
export function scanArchive(path) {
  const members = execFileSync('unzip', ['-Z1', path], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: 10000,
  })
    .trim()
    .split('\n');
  if (!members.length || members.length > 4096 || new Set(members).size !== members.length)
    throw Error('Invalid archive scan members');
  let bytes = 0;
  for (const name of members) {
    if (
      name.startsWith('-') ||
      /[?*\[\]]/.test(name) ||
      name.startsWith('/') ||
      name.split('/').some((part) => !part || part === '..' || part === '.') ||
      /[\\\r\n\0]/.test(name)
    )
      throw Error('Invalid archive member');
    let content;
    try {
      content = execFileSync('unzip', ['-p', path, name], {
        maxBuffer: 16 * 1024 * 1024,
        timeout: 10000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      throw Error('Cannot read archive member within scan bounds');
    }
    bytes += scanReleaseBytes(content, name);
    if (bytes > 128 * 1024 * 1024) throw Error('Archive scan exceeds total bound');
  }
  return { filesScanned: members.length, bytesScanned: bytes };
}
export async function releaseCheck(root = '.') {
  const metadata = async (path) => {
    const bytes = await readFile(join(root, path));
    scanReleaseBytes(bytes, path);
    return JSON.parse(bytes);
  };
  const pkg = await metadata('package.json');
  const lock = await metadata('package-lock.json');
  if (lock.version !== pkg.version || lock.packages[''].version !== pkg.version)
    throw Error('Release version mismatch');
  const manifest = await metadata('extension/manifest.json');
  if (manifest.version !== pkg.version) throw Error('Extension version mismatch');
  const components = [];
  for (const [path, item] of Object.entries(lock.packages)) {
    if (!path) continue;
    if (
      !/^sha512-/.test(item.integrity || '') ||
      !item.resolved?.startsWith('https://registry.npmjs.org/')
    )
      throw Error('Unpinned dependency artifact');
    components.push({
      name: path.split('node_modules/').at(-1),
      version: item.version,
      license: item.license,
      integrity: item.integrity,
    });
  }
  for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (
      !/^\d+\.\d+\.\d+$/.test(version) ||
      lock.packages['node_modules/' + name]?.version !== version
    )
      throw Error('Direct dependency is not exactly pinned');
  }
  let files = 0;
  const roots = [
    'src',
    'extension',
    'scripts',
    'test',
    'experiments',
    'examples',
    'docs',
    'assets',
    'privacy',
    'native',
    'integrations',
    'skills',
    'deploy',
    '.github',
  ];
  async function scanDirectory(dir) {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      if (['node_modules', 'artifacts', '.git', '__pycache__'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await scanDirectory(path);
      else if (entry.isFile()) {
        scanReleaseBytes(await readFile(join(root, path)), entry.name);
        files++;
      } else throw Error('Unsupported filesystem entry in release scan');
    }
  }
  for (const dir of roots) {
    let info;
    try {
      info = await lstat(join(root, dir));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (!info.isDirectory() || info.isSymbolicLink())
      throw Error('Release scan root must be a regular directory');
    await scanDirectory(dir);
  }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (
      entry.isFile() &&
      /^(?:README|SECURITY|CONTRIBUTING|CHANGELOG|AGENTS|LICENSE|llms|package|tsconfig|index|\.prettier|\.gitignore|\.nojekyll)/.test(
        entry.name,
      )
    ) {
      scanReleaseBytes(await readFile(join(root, entry.name)), entry.name);
      files++;
    }
  }
  return {
    format: 'agentlane-dependency-inventory-1',
    version: pkg.version,
    lockSha256: createHash('sha256')
      .update(await readFile(join(root, 'package-lock.json')))
      .digest('hex'),
    filesScanned: files,
    components,
  };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--archive') {
    if (process.argv.length !== 4) throw Error('Supply exactly one archive path');
    const result = scanArchive(resolve(process.argv[3]));
    console.log(`Offline archive scan passed for ${result.filesScanned} members.`);
  } else {
    const report = await releaseCheck();
    const output = resolve(process.env.AGENTLANE_RELEASE_OUTPUT || 'artifacts/release');
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'dependencies.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(
      `Release source checks passed, ${report.components.length} dependency artifacts and ${report.filesScanned} source files.`,
    );
  }
}
