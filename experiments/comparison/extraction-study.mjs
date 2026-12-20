// Preparation-only runner. No inference or browser dependency is imported.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  heldOut,
  roles,
  prompt,
  authorized,
  evidence,
  oracle,
  resolveSelection,
  collect,
} from './extraction-study-fixtures.mjs';
export async function preflight() {
  const counts = {
    cases: heldOut.length,
    permutations: 0,
    deniedEvidence: 0,
    collect: {},
    oracleChecks: 0,
  };
  for (const test of heldOut)
    for (const items of [test.items, [...test.items].reverse()]) {
      counts.permutations++;
      const candidates = evidence(items);
      assert(candidates.every((c) => roles.includes(c.role)));
      for (const denied of items.filter((i) => !roles.includes(i.role))) {
        assert(!JSON.stringify(candidates).includes(denied.name));
        counts.deniedEvidence++;
      }
      assert.throws(() => resolveSelection(candidates, 'forged'), /SELECTION_DENIED/);
      const visible = authorized(items);
      assert(visible.every((i) => roles.includes(i.role)));
      const category = oracle(test, collect({ ...test, items }));
      counts.collect[category] = (counts.collect[category] ?? 0) + 1;
      assert.equal(
        oracle(test, test.truth),
        test.truth === null ? 'correct_abstention' : 'correct',
      );
      counts.oracleChecks++;
    }
  const bytes = await readFile(new URL('./extraction-study-fixtures.mjs', import.meta.url));
  return {
    mode: 'deterministic_preflight',
    modelCalls: 0,
    browserProcesses: 0,
    promptHash: createHash('sha256').update(prompt).digest('hex'),
    fixtureHash: createHash('sha256').update(bytes).digest('hex'),
    ...counts,
  };
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  if (process.argv.slice(2).some((x) => x !== '--preflight'))
    throw Error(
      'Preparation only. Model execution is not implemented or authorized by this command.',
    );
  console.log(JSON.stringify(await preflight(), null, 2));
}
