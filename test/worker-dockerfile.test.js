import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const docker = await readFile('deploy/worker/Dockerfile', 'utf8');
const ignore = await readFile('deploy/worker/Dockerfile.dockerignore', 'utf8');
const stages = new Map(
  docker
    .split(/(?=^FROM )/m)
    .filter(Boolean)
    .map((text) => [text.match(/^FROM \S+ AS (\S+)/)[1], text]),
);
const shared = [
  'egress',
  'fields',
  'fleet',
  'operator-file',
  'pressure',
  'private-egress',
  'sqlite-files',
  'worker',
].map((name) => `src/platform/${name}.js`);
const copyLines = (stage) =>
  stages
    .get(stage)
    .split('\n')
    .filter((line) => line.startsWith('COPY '));

test('worker source layers follow package installation and exact lock validation', () => {
  assert.match(stages.get('shared-source'), /^FROM scratch AS shared-source\nWORKDIR \/app\n/);
  assert.deepEqual(copyLines('shared-source'), [`COPY ${shared.join(' ')} ./src/platform/`]);
  assert.ok(!stages.get('common').includes('src/platform'));
  for (const stage of ['egress', 'runtime']) {
    const text = stages.get(stage);
    const copy = `COPY --from=shared-source ${shared.map((path) => '/app/' + path).join(' ')} ./src/platform/`;
    assert.ok(text.includes(copy));
    assert.ok(text.indexOf(copy) > text.indexOf('diff -u /tmp/expected /tmp/installed'));
    assert.ok(text.indexOf(copy) < text.indexOf('USER 1000:1000'));
    assert.equal(text.match(/COPY --from=shared-source/g).length, 1);
    assert.match(text, /apk info -v \| LC_ALL=C sort/);
  }
  assert.match(stages.get('runtime'), /xargs apk add --no-cache < \/tmp\/selection/);
  assert.match(stages.get('common'), /chmod 0700 \/state \/run\/agentlane/);
  assert.match(
    stages.get('runtime'),
    /USER 1000:1000\nRUN node scripts\/prepare-isolated.mjs --check/,
  );
});

test('image inputs retain literal allowlists and egress excludes browser-only sources', async () => {
  assert.equal(ignore.split('\n')[0], '**');
  for (const [stage, text] of stages) {
    for (const line of copyLines(stage)) {
      const parts = line.split(/\s+/).slice(1);
      const from = parts[0].startsWith('--from=') ? parts.shift() : null;
      const sources = parts.slice(0, -1);
      assert.ok(
        sources.every((path) => !/[?*\[\]]/.test(path) && path !== '.'),
        line,
      );
      if (!from)
        for (const source of sources) assert.ok(ignore.split('\n').includes('!' + source), source);
    }
    if (['egress', 'common', 'shared-source'].includes(stage))
      assert.ok(
        !/playwright-core|artifacts\/isolated|extension\/semantic|src\/platform\/isolated\.js|scripts\/fleet\.mjs/.test(
          text,
        ),
      );
  }
  // All shared files are needed by the gateway's static configuration imports.
  const required = new Set();
  async function visit(path) {
    if (required.has(path)) return;
    required.add(path);
    const text = await readFile(path, 'utf8');
    for (const match of text.matchAll(
      /(?:import[\s\S]*?from|export[^;]*?from)\s*['"]\.\/([^'"]+)['"]/g,
    ))
      await visit('src/platform/' + match[1]);
  }
  for (const name of ['egress', 'operator-file', 'private-egress', 'worker'])
    await visit('src/platform/' + name + '.js');
  assert.deepEqual([...required].sort(), shared.toSorted());
});
