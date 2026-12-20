import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { issueGrant, claimGrant } from '../src/platform/grants.js';
import { readSemantic } from '../extension/scoped.js';
test('broker semantic projection defaults only to granted roles and denies widened or empty reads', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'projection-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = randomUUID(),
    origin = 'https://fixture.invalid',
    url = origin + '/';
  const policy = {
    tenant: 't',
    user: 'u',
    agent: 'a',
    objective: 'test',
    origin,
    urls: [url],
    readRoles: ['heading', 'text'],
    expiresAt: Date.now() + 60000,
  };
  const lease = claimGrant(dir, env, issueGrant(dir, env, policy));
  lease.allow('open', { url });
  assert.deepEqual(lease.allow('semantic', {}), { roles: ['heading', 'text'] });
  assert.deepEqual(lease.allow('semantic', { roles: ['heading'] }), { roles: ['heading'] });
  for (const roles of [[], ['heading', 'heading'], ['textbox'], ['invalid']])
    assert.throws(() => lease.allow('semantic', { roles }));
  const blank = claimGrant(dir, env, issueGrant(dir, env, { ...policy, readRoles: [] }));
  blank.allow('open', { url });
  assert.throws(() => blank.allow('semantic', {}));
  assert.doesNotThrow(() => blank.allow('close', {}));
});
test('extension filters requested roles before execution and after its control return fence', async () => {
  const owner = {
    session: 's',
    navigationRevision: 1,
    surfaceId: 'surface',
    controlEpoch: 0,
    scope: {
      origin: 'https://fixture.invalid',
      urls: ['https://fixture.invalid/'],
      readRoles: ['heading', 'text'],
    },
  };
  let payload,
    checks = 0;
  const lane = {
    assertLane: async () => checks++,
    owned: async () => checks++,
    assertOwner: () => checks++,
    command: async (_, method, args) => {
      if (method === 'Page.getFrameTree')
        return { frameTree: { frame: { id: 'f', url: 'https://fixture.invalid/' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      payload = args.arguments[0].value;
      return {
        result: {
          value: {
            origin: owner.scope.origin,
            items: [
              { role: 'heading', name: 'Allowed' },
              { role: 'text', name: 'PRIVATE' },
            ],
          },
        },
      };
    },
  };
  const result = await readSemantic(lane, owner, { mode: 'read', roles: ['heading'] }, 1);
  assert.deepEqual(payload.roles, ['heading']);
  assert.equal(result.items.length, 1);
  assert(checks >= 3);
  await assert.rejects(readSemantic(lane, owner, { mode: 'read', roles: ['textbox'] }, 1));
});
