// Disposable browser and mock site. No personal profile, real page or input.
import assert from 'node:assert/strict';
import { withTestChrome } from '../examples/test-chrome.mjs';
import { mcpVerify } from '../scripts/setup.mjs';

await withTestChrome('<h1>Synthetic setup</h1>', async ({ human }) => {
  const before = human.url();
  const report = await mcpVerify(true, process.env.AGENTLANE_STATE_DIR);
  assert.deepEqual(report, { bridge: true, workspace: 'READY', tools: 8 });
  assert.equal(human.url(), before);
  console.log(JSON.stringify({ ...report, profile: 'disposable', physicalInput: 'unmeasured' }));
});
