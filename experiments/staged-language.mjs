import { Workspace } from '../src/workspace.js';
import { queryLanguage } from '../src/staged-language.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
const root = mkdtempSync(join(tmpdir(), 'language-'));
const main = "import { times } from './math';\nconst value: string = times(2);";
const ws = new Workspace(join(root, 'stage'), [
  { name: 'main.ts', body: main },
  { name: 'math.ts', body: 'export function times(n:number){return n*2;}' },
]);
try {
  const query = async (action, extra) =>
    (await queryLanguage(ws, { name: 'main.ts', action, ...extra })).result;
  assert.ok((await query('diagnostics')).some((x) => x.code === 2322));
  assert.ok(
    (await query('definition', { offset: main.lastIndexOf('times') })).some(
      (x) => x.name === 'math.ts',
    ),
  );
  assert.ok(
    (await query('references', { offset: main.lastIndexOf('times') })).some(
      (x) => x.name === 'main.ts',
    ),
  );
  assert.ok((await query('symbols', { search: 'times' })).some((x) => x.symbol === 'times'));
  const hover = await query('hover', { offset: main.lastIndexOf('times') });
  assert.match(hover.type, /times/);
  const rename = (
    await queryLanguage(ws, {
      name: 'math.ts',
      action: 'renameLocations',
      offset: ws.read('math.ts').body.indexOf('times'),
    })
  ).result;
  assert.deepEqual(new Set(rename.map((r) => r.name)), new Set(['main.ts', 'math.ts']));
  for (const item of rename)
    assert.equal(ws.read(item.name).body.slice(item.start, item.start + item.length), 'times');
  console.log(
    'Verified cross-document definition, references, symbol search and semantic diagnostic against staged source.',
  );
} finally {
  ws.close();
  rmSync(root, { recursive: true, force: true });
}
