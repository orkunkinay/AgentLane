// An isolated, loopback-only Ollama child. Only public benchmark weights go in
// the ignored cache. Do not connect to, load, unload or change the user's server.
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { mkdtemp, mkdir, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
const weights = {
  'qwen3:0.6b': '7df6b6e09427a769808717c0a93cadc4ae99ed4eb8bf5ca557c90846becea435',
  'smollm2:360m': '297281b699fc51376006233ca400cd664c4f7b80ed88a47ef084f1e4b089803b',
};
export const fixtures = Object.keys(weights);

export async function withLocalModels(fn, { download = false } = {}) {
  const dir = resolve('artifacts/platform-research/fixture-models');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077)
    throw Error('Private model directory required');
  const home = await mkdtemp(join(tmpdir(), 'al-inference-'));
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  await new Promise((r) => server.close(r));
  const child = spawn('ollama', ['serve'], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: home,
      OLLAMA_HOST: host,
      OLLAMA_MODELS: dir,
      OLLAMA_NO_CLOUD: '1',
      OLLAMA_NUM_PARALLEL: '1',
      OLLAMA_MAX_LOADED_MODELS: '1',
      OLLAMA_KEEP_ALIVE: '30s',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const finished = once(child, 'exit').catch(() => {});
  let started = false;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => {
    if (text.includes('Listening on ' + host)) started = true;
  });
  const api = async (route, body, signal = AbortSignal.timeout(60000)) => {
    if (child.exitCode !== null || child.signalCode !== null)
      throw Error('Local inference process closed');
    const response = await fetch('http://' + host + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    if (!response.ok) throw Error('Fixture inference failed (' + response.status + ')');
    return response.json();
  };
  try {
    for (let i = 0; i < 100 && !started && child.exitCode === null; i++) await delay(100);
    if (!started) throw Error('Disposable Ollama server did not start');
    const version = await api('version');
    if (download)
      for (const model of fixtures) {
        console.log('Preparing ' + model);
        const pulled = await api('pull', { model, stream: false }, AbortSignal.timeout(600000));
        if (pulled.status !== 'success') throw Error('Weight download incomplete');
      }
    const { models } = await api('tags');
    const pinned = fixtures.map((name) => models.find((m) => m.name === name));
    if (
      pinned.some(
        (m) => !m || m.size < 100000000 || m.size > 1000000000 || m.remote_model || m.remote_host,
      )
    )
      throw Error('Run node experiments/comparison/sandbox-models.mjs --download first');
    if (pinned.some((m) => m.digest !== weights[m.name]))
      throw Error('The benchmark weights differ from the recorded versions');
    const ids = pinned.map(({ name, digest, size }) => ({ name, digest, size }));
    return await fn({ api, models: ids, version: version.version });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await finished;
    await rm(home, { recursive: true, force: true });
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname && process.argv[2] === '--download')
  await withLocalModels(
    async ({ version, models }) => console.log(JSON.stringify({ version, models })),
    { download: true },
  );
