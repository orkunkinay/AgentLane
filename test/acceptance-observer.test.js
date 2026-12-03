import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopAcceptance, observe } from '../experiments/acceptance-observer.mjs';

test('desktop acceptance distinguishes unavailable, failed and measured observations', () => {
  const counts = {
    foregroundAppChanges: 0,
    foregroundWindowChanges: 0,
    pointerChanges: 0,
    clipboardRevisionChanges: 0,
    spaceNotifications: 0,
  };
  assert.equal(desktopAcceptance(null, false), 'NOT_MEASURED');
  assert.equal(desktopAcceptance({}, false), 'OBSERVER_FAILED');
  assert.equal(desktopAcceptance({ failure: 'ended early' }, true), 'OBSERVER_FAILED');
  assert.equal(desktopAcceptance(counts, false), 'MEASURED_NO_TRANSITIONS');
  assert.equal(
    desktopAcceptance({ ...counts, foregroundAppChanges: 1 }, false),
    'CONTAMINATED_OR_INTERFERENCE_NEEDS_REVIEW',
  );
  assert.equal(desktopAcceptance(counts, true), 'CAUSAL_REVIEW_REQUIRED');
});

test('malformed observer output survives as telemetry failure', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agentlane-observer-'));
  const helper = join(root, 'observer');
  const priorObserver = process.env.AGENTLANE_ACCEPTANCE_OBSERVER;
  const priorHeaded = process.env.AGENTLANE_HEADED;
  t.after(() => {
    if (priorObserver === undefined) delete process.env.AGENTLANE_ACCEPTANCE_OBSERVER;
    else process.env.AGENTLANE_ACCEPTANCE_OBSERVER = priorObserver;
    if (priorHeaded === undefined) delete process.env.AGENTLANE_HEADED;
    else process.env.AGENTLANE_HEADED = priorHeaded;
    rmSync(root, { recursive: true, force: true });
  });
  process.env.AGENTLANE_ACCEPTANCE_OBSERVER = helper;
  process.env.AGENTLANE_HEADED = '1';
  writeFileSync(
    helper,
    `#!/usr/bin/env node\nprocess.stdout.write('{"ready":true}\\n{broken\\n');\n`,
    { mode: 0o700 },
  );
  const stop = await observe();
  assert.equal(desktopAcceptance(await stop(), false), 'OBSERVER_FAILED');
  writeFileSync(helper, `#!/usr/bin/env node\nprocess.stdout.write('{broken\\n');\n`);
  await assert.rejects(observe(), /Observer emitted an invalid row/);
});
