// A static preview must never serve the checkout root, even on loopback.
// The preview and release archive use the same fixed public assets.
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { regularReleaseFile } from './release-artifacts.mjs';
import { scanReleaseBytes } from './release-check.mjs';

export const sitePaths = Object.freeze(
  [
    '.nojekyll',
    'index.html',
    'docs/index.html',
    'privacy/index.html',
    'llms.txt',
    'docs/platform/capabilities.json',
    'docs/platform/policy.schema.json',
    'assets/app.js',
    'assets/style.css',
    'assets/og.png',
    'assets/apple-touch-icon.png',
    'assets/favicon-32.png',
    'assets/logo.png',
    'assets/fonts/InstrumentSerif-normal-400.woff2',
    'assets/fonts/InstrumentSerif-OFL.txt',
    'assets/fonts/JetBrainsMono-OFL.txt',
    'assets/fonts/PROVENANCE.md',
    'assets/fonts/InstrumentSerif-italic-400.woff2',
    'assets/fonts/JetBrainsMono-var.woff2',
    'assets/img/agent-window.png',
    'assets/img/agent-workspace.png',
    'assets/img/human-workspace.png',
    'assets/img/lane-setup.png',
    'docs/images/agent-window.png',
    'docs/images/browser-reliability.svg',
    'docs/images/chrome-extensions.png',
    'docs/images/control-center.png',
    'docs/images/coordination.svg',
    'docs/images/how-agentlane-works.svg',
    'docs/images/isolated-terminal.png',
    'docs/images/lane-setup-any.png',
    'docs/images/lane-setup-sdk.png',
    'docs/images/lane-setup.png',
    'docs/images/store-first-task.png',
  ].sort(),
);
const types = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
  '.md': 'text/plain',
};
const root = fileURLToPath(new URL('../', import.meta.url));
async function publicSnapshot(directory) {
  const snapshot = new Map();
  for (const name of sitePaths) {
    await regularReleaseFile(directory, name);
    const path = join(directory, name);
    const info = await lstat(path);
    if (info.nlink !== 1 || info.size > 16 * 1024 * 1024) throw Error('Invalid public asset');
    const data = await readFile(path);
    scanReleaseBytes(data, name);
    snapshot.set(name, data);
  }
  return snapshot;
}

export async function previewSite({ port = 0, directory = root } = {}) {
  const snapshot = await publicSnapshot(directory);
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 10000, headersTimeout: 5000 },
    (request, response) => {
      const finish = (code) => response.writeHead(code).end();
      const activePort = request.socket.localPort;
      if (!['127.0.0.1:' + activePort, 'localhost:' + activePort].includes(request.headers.host))
        return finish(403);
      if (!['GET', 'HEAD'].includes(request.method)) return finish(405);
      const path = request.url.split('?')[0];
      if (path === '/docs' || path === '/privacy') {
        response.writeHead(308, { location: path + '/' }).end();
        return;
      }
      // Match the original request, without decoding user-supplied filesystem paths.
      const key = path.slice(1) + (path.endsWith('/') ? 'index.html' : '');
      const bytes = snapshot.get(key);
      if (!path.startsWith('/') || !bytes || key === '.nojekyll') return finish(404);
      const type = types[extname(key)] ?? 'application/octet-stream';
      response.writeHead(200, {
        'Content-Type': type + (type.startsWith('text/') ? '; charset=utf-8' : ''),
        'Content-Length': bytes.length,
        'Cache-Control': 'no-store',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'self' 'sha256-Du+OJKJSbdUgz5nrHeWWINvez6XKDDU/tyj/5c2uvwo='; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
      });
      response.end(request.method === 'HEAD' ? undefined : bytes);
    },
  );
  server.maxConnections = 32;
  await new Promise((accept, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', accept),
  );
  return server;
}

export async function archiveSite(output = join(root, 'artifacts/public-site')) {
  const snapshot = await publicSnapshot(root);
  const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid site version');
  await mkdir(output, { recursive: true });
  const stage = await mkdtemp(join(resolve(output), '.site-'));
  const name = 'agentlane-site-' + version + '.zip';
  const packed = join(stage, name);
  try {
    const epoch = new Date('2026-01-01T00:00:00Z');
    for (const [file, bytes] of snapshot) {
      const path = join(stage, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { flag: 'wx' });
      await chmod(path, 0o644);
      await utimes(path, epoch, epoch);
    }
    execFileSync('zip', ['-q', '-X', packed, ...sitePaths], {
      cwd: stage,
      env: { PATH: process.env.PATH, TZ: 'UTC' },
    });
    const paths = execFileSync('unzip', ['-Z1', packed], { encoding: 'utf8' }).trim().split('\n');
    if (JSON.stringify(paths) !== JSON.stringify(sitePaths)) throw Error('Unexpected site files');
    for (const [file, bytes] of snapshot) {
      const entry = execFileSync('unzip', ['-p', packed, file], { maxBuffer: 16 * 1024 * 1024 });
      if (!entry.equals(bytes)) throw Error('Site archive contents differ');
    }
    const sha256 = createHash('sha256')
      .update(await readFile(packed))
      .digest('hex');
    await writeFile(packed + '.sha256', sha256 + '  ' + name + '\n');
    const archive = join(resolve(output), name);
    await rename(packed, archive);
    await rename(packed + '.sha256', archive + '.sha256');
    return { archive, sha256, files: sitePaths.length };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 2) {
    const server = await previewSite({ port: 4173 });
    console.log('Local AgentLane preview at http://127.0.0.1:' + server.address().port + '/');
  } else if (process.argv.length === 3 && process.argv[2] === '--archive') {
    console.log(JSON.stringify(await archiveSite()));
  } else throw Error('Unknown preview option');
}
