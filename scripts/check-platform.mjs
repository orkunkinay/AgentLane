import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { capabilities, grantSchema } from '../src/platform/catalog.js';
import { executionSession } from '../src/platform/session.js';

const read = async (name) => readFile(name, 'utf8');
const json = async (name) => JSON.parse(await read(name));
const inventory = await json('docs/platform/inventory.json');
assert.equal(inventory.schemaVersion, 1);
assert.match(inventory.baseline, /^[a-f0-9]{40}$/);
const byId = new Map(inventory.items.map((row) => [row.id, row]));
assert.equal(byId.size, inventory.items.length, 'Duplicate inventory ID');
const visited = new Set(),
  pending = new Set(),
  sections = new Set();
function verify(id) {
  if (visited.has(id)) return;
  assert(!pending.has(id), 'Cyclic inventory dependency');
  pending.add(id);
  const row = byId.get(id);
  assert(row, 'Missing inventory dependency ' + id);
  assert.match(id, /^[A-Z]+-\d{2,3}$/);
  assert(row.scope.length > 0);
  for (const n of row.scope) {
    assert(Number.isInteger(n) && n >= 1 && n <= 24);
    sections.add(n);
  }
  assert(typeof row.acceptance === 'string' && row.acceptance.length > 20);
  assert(typeof row.limitations === 'string' && row.limitations.length > 0);
  assert(['planned', 'partial', 'verified', 'blocked', 'alternative'].includes(row.status));
  assert(
    Array.isArray(row.tests) && Array.isArray(row.benchmarks) && Array.isArray(row.dependencies),
  );
  if (row.status === 'verified') assert(row.tests.length, 'Missing evidence for ' + id);
  for (const dependency of row.dependencies) verify(dependency);
  visited.add(id);
  pending.delete(id);
}
for (const [id, row] of byId) {
  verify(id);
  for (const file of [...row.tests, ...row.benchmarks]) {
    assert(
      /^[a-zA-Z0-9_.-][a-zA-Z0-9._/-]*$/.test(file) &&
        !file.includes('..') &&
        !file.startsWith('artifacts/'),
    );
    assert((await stat(file)).isFile(), 'Invalid evidence path ' + file);
  }
}
assert.equal(sections.size, 24, 'All project sections need explicit coverage');
const catalog = capabilities();
assert.deepEqual(await json('docs/platform/capabilities.json'), catalog);
assert.deepEqual(await json('docs/platform/policy.schema.json'), grantSchema());
const { operations } = catalog;
const session = executionSession({
  boundary: 'catalog-only',
  backend: { close: async () => {} },
  policy: {
    tenant: 't',
    user: 'u',
    agent: 'reader',
    objective: 'catalog',
    origin: 'https://fixture.invalid',
    urls: ['https://fixture.invalid/'],
    expiresAt: Date.now() + 60000,
  },
});
try {
  assert.deepEqual(Object.keys(session).sort(), operations.map((o) => o.name).sort());
} finally {
  await session.close();
}
const declarations = await read('src/platform/index.d.ts');
const sdkPath = join('docs/platform', catalog.docs);
const guide = await read(sdkPath);
for (const op of operations) {
  assert(
    new RegExp('\\b' + op.name + '(?:<[^>]+>)?\\(').test(declarations),
    'Missing SDK type for ' + op.name,
  );
  assert(guide.includes(op.name + '('), 'Missing guide entry for ' + op.name);
}
for (const path of [sdkPath, 'docs/platform/STAGEHAND.md', 'docs/platform/CHECKPOINT.md']) {
  const links = [...(await read(path)).matchAll(/\]\(([^)\s#]+)(?:#[^\s)]*)?\)/g)];
  for (const [, name] of links) {
    if (/^https?:/.test(name)) continue;
    const target = join(dirname(path), name);
    assert(!target.startsWith('../') && (await stat(target)).isFile(), path + ' links to ' + name);
  }
}
const mcp = await read('src/mcp.js');
assert.deepEqual(
  [...mcp.matchAll(/^\s*'(lane_[a-z]+)',\s*$/gm)].map((match) => match[1]).sort(),
  [...catalog.mcp].sort(),
);
console.log(
  'Verified ' +
    byId.size +
    ' inventory records, ' +
    operations.length +
    ' scoped SDK methods and ' +
    catalog.mcp.length +
    ' MCP tool names.',
);
