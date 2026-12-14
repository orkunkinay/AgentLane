import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ExecutionQueue } from '../src/execution-queue.js';
import { executeControl } from '../src/managed-resources.js';

const [linuxConfig, codexPath, claudePath, out] = process.argv.slice(2);
if (!out || process.platform !== 'linux')
  throw Error('Run on a disposable Linux guest with limits, CLI binaries and a new output file.');
if (process.env.AGENTLANE_DISPOSABLE_GUEST !== '1')
  throw Error('Use a disposable guest without production provider authentication.');
const root = mkdtempSync(join(tmpdir(), 'agentlane-provider-fixture-'));
const marker = 'fixture verified';
const requests = { codex: 0, claude: 0, other: 0 };
const server = createServer(async (req, res) => {
  for await (const chunk of req) void chunk;
  let events;
  const id = 'fixture_' + randomUUID();
  if (req.url === '/v1/responses' && req.method === 'POST') {
    requests.codex++;
    const part = { type: 'output_text', text: marker, annotations: [] };
    const item = {
      id: 'msg_fixture',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [part],
    };
    const response = {
      id,
      object: 'response',
      status: 'completed',
      model: 'gpt-5.4',
      output: [item],
      usage: {
        input_tokens: 10,
        output_tokens: 2,
        total_tokens: 12,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 },
      },
    };
    events = [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { ...item, status: 'in_progress', content: [] },
      },
      {
        type: 'response.content_part.added',
        output_index: 0,
        item_id: item.id,
        content_index: 0,
        part: { ...part, text: '' },
      },
      {
        type: 'response.output_text.delta',
        output_index: 0,
        item_id: item.id,
        content_index: 0,
        delta: marker,
      },
      {
        type: 'response.output_text.done',
        output_index: 0,
        item_id: item.id,
        content_index: 0,
        text: marker,
      },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response },
    ];
  } else if (
    req.url?.startsWith('/v1/messages') &&
    req.method === 'POST' &&
    !req.url.includes('count_tokens')
  ) {
    requests.claude++;
    events = [
      {
        type: 'message_start',
        message: {
          id,
          type: 'message',
          role: 'assistant',
          model: 'claude-haiku-4-5',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: marker } },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 2 },
      },
      { type: 'message_stop' },
    ];
  } else {
    requests.other++;
    res.writeHead(404).end();
    return;
  }
  await delay(420);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  events.forEach((event, i) =>
    res.write(
      'event: ' +
        event.type +
        '\ndata: ' +
        JSON.stringify({ ...event, sequence_number: i }) +
        '\n\n',
    ),
  );
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
function wrapped(binary, name, env) {
  const path = join(root, name);
  writeFileSync(
    path,
    '#!/bin/sh\nexec /usr/bin/env ' +
      Object.entries(env)
        .map(([k, v]) => quote(k + '=' + v))
        .join(' ') +
      ' ' +
      quote(binary) +
      ' "$@"\n',
    { mode: 0o700 },
  );
  return path;
}
const codex = realpathSync(codexPath),
  claude = realpathSync(claudePath);
const profiles = {
  codex: {
    command: wrapped(codex, 'codex-fixture', { CODEX_DISABLE_TELEMETRY: '1' }),
    cwd: root,
    mode: 'codex',
    args: [
      '--skip-git-repo-check',
      '--ephemeral',
      '-m',
      'gpt-5.4',
      '-c',
      'model_provider="fixture"',
      '-c',
      'model_providers.fixture={name="Fixture",base_url="' +
        origin +
        '/v1",wire_api="responses",requires_openai_auth=false}',
    ],
  },
  claude: {
    command: wrapped(claude, 'claude-fixture', {
      ANTHROPIC_BASE_URL: origin,
      ANTHROPIC_API_KEY: 'fixture-only',
      DISABLE_NONESSENTIAL_TRAFFIC: '1',
    }),
    cwd: root,
    mode: 'claude',
    args: ['--model', 'claude-haiku-4-5', '--no-session-persistence'],
  },
};
const cli = (...args) =>
  executeControl(process.execPath, ['scripts/managed.mjs', ...args], {
    timeout: 10000,
    maxBuffer: 65536,
  });
const results = [];
try {
  for (const max of [1, 2]) {
    const directory = join(root, 'queue-' + max);
    const config = join(root, 'config-' + max);
    const tasksFile = join(root, 'batch-' + max);
    const tasks = Array.from({ length: 4 }, (_, i) => ({
      id: randomUUID(),
      profile: i % 2 ? 'claude' : 'codex',
      input: 'Reply with exactly fixture verified.',
      stdoutSha256: createHash('sha256')
        .update(marker + '\n')
        .digest('hex'),
    }));
    const before = { ...requests };
    const linux = JSON.parse(readFileSync(linuxConfig, 'utf8'));
    writeFileSync(
      config,
      JSON.stringify({
        profiles,
        linux,
        admission: { max, reserveBytes: 64 * 1024 ** 2, launchIntervalMs: 100, windowMs: 350 },
      }),
      { mode: 0o600 },
    );
    writeFileSync(tasksFile, JSON.stringify(tasks), { mode: 0o600 });
    await cli('init', directory, config);
    const queue = ExecutionQueue.openForOperator(directory);
    let child, exit;
    try {
      const start = performance.now();
      await cli('submit', directory, tasksFile);
      child = spawn(process.execPath, ['scripts/managed.mjs', 'run', directory], {
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      exit = once(child, 'exit');
      for (let i = 0; i < 500; i++) {
        const counts = queue.counts();
        if (!counts.queued && !counts.running && !counts.cancelling) break;
        await delay(100);
      }
      const rows = tasks.map(({ id, profile }) => {
        const { state, result } = queue.status(id);
        return { profile, state, verified: result?.verified ?? false, code: result?.code };
      });
      const elapsedMs = Math.round(performance.now() - start);
      results.push({
        max,
        elapsedMs,
        fixtureRequests: Object.fromEntries(
          Object.keys(requests).map((key) => [key, requests[key] - before[key]]),
        ),
        rows,
      });
      console.log(max, elapsedMs, rows.map((r) => r.profile + '=' + r.state).join(' '));
    } finally {
      child?.kill('SIGTERM');
      if (exit) await exit;
      queue.close();
    }
  }
  writeFileSync(
    out,
    JSON.stringify({ fixture: 'loopback responses only', cost: 0, results }, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
} finally {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  if (results.length === 2 && results.every(({ rows }) => rows.every((r) => r.verified)))
    rmSync(root, { recursive: true, force: true });
  else console.error('Retained provider fixture outputs at', root);
}
