import { startFixture } from './fixture.mjs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { writeFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
if (process.env.CI) throw new Error('Unset CI so Stagehand retains Chromium sandbox');
const prefix = resolve(
  process.env.STAGEHAND_PREFIX || 'artifacts/platform-research/stagehand/installed',
);
const { Stagehand, localBrowser } = await import(
  pathToFileURL(`${prefix}/node_modules/@browserbasehq/stagehand/dist/index.mjs`)
);
const { z } = await import(pathToFileURL(`${prefix}/node_modules/zod/index.js`));
const fixture = await startFixture();
const report = {
  version: '4.5.0',
  inference: 'deterministic fixture callback; no real model',
  node: process.version,
  trials: [],
  modelCalls: 0,
  success: false,
};
let browser, stagehand;
const started = performance.now();
try {
  browser = await localBrowser.launch({
    headless: true,
    executablePath: process.env.AGENTLANE_TEST_CHROME,
    chromiumSandbox: true,
  });
  stagehand = await Stagehand.create({
    browser,
    logging: { level: 'off' },
    model: {
      generate: async (params) => {
        report.modelCalls++;
        const text = params.messages
          .flatMap((m) => (Array.isArray(m.content) ? m.content : [m.content]))
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n');
        const name = params.responseFormat?.name;
        let structuredContent;
        if (name === 'Act' || name === 'Observation') {
          const line = text.split('\n').find((l) => l.includes('Submit') && /\[\d+-\d+\]/.test(l));
          const elementId = line?.match(/\[(\d+-\d+)\]/)?.[1];
          if (!elementId) throw Error('Submit ID absent from snapshot');
          const action = {
            elementId,
            description: 'Submit button',
            method: 'click',
            arguments: [],
          };
          structuredContent = name === 'Act' ? { action, twoStep: false } : { elements: [action] };
        } else if (name === 'Metadata')
          structuredContent = { progress: 'Extracted fixture heading', completed: true };
        else {
          assert.ok(text.includes('Synthetic catalog'));
          structuredContent = { heading: 'Synthetic catalog' };
        }
        return {
          role: 'assistant',
          content: { type: 'text', text: 'fixture response' },
          outputFormat: 'json_schema',
          structuredContent,
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        };
      },
    },
  });
  report.setupMs = performance.now() - started;
  const page = await browser.context.newPage(fixture.origin);
  for (let trial = 0; trial < 6; trial++) {
    const start = performance.now();
    await page.goto(`${fixture.origin}/?moved=${trial % 2}`);
    await page.locator('#name').fill('AgentLane fixture');
    const mode = ['deterministic', 'act', 'observe-replay'][trial % 3];
    if (mode === 'deterministic') await page.locator('#submit').click();
    else if (mode === 'act') assert.equal((await stagehand.act('Click Submit')).data.success, true);
    else {
      const actions = await stagehand.observe('Find Submit button');
      assert.ok(actions.data.length);
      assert.equal((await stagehand.act(actions.data[0])).data.success, true);
    }
    const until = Date.now() + 3000;
    while (fixture.receipts.length < trial + 1 && Date.now() < until)
      await new Promise((r) => setTimeout(r, 10));
    assert.equal(fixture.receipts.length, trial + 1);
    const extracted = await stagehand.extract(
      'Extract the heading',
      z.object({ heading: z.string() }),
    );
    assert.equal(extracted.data.heading, 'Synthetic catalog');
    report.trials.push({
      trial,
      mode,
      moved: trial % 2 === 1,
      ms: performance.now() - start,
      receipts: fixture.receipts.length,
      extraction: true,
    });
  }
  assert.equal(fixture.receipts.length, 6);
  report.success = true;
} catch (error) {
  report.error = { name: error.name, trial: report.trials.length };
  console.error(error);
  process.exitCode = 1;
} finally {
  await stagehand?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await fixture.close();
  const { userCPUTime, systemCPUTime, maxRSS } = process.resourceUsage();
  report.driver = { cpuMs: (userCPUTime + systemCPUTime) / 1000, peakRssKiB: maxRSS };
  report.totalMs = performance.now() - started;
  await mkdir('artifacts/platform-research/stagehand', { recursive: true });
  await writeFile(
    'artifacts/platform-research/stagehand/comparison.json',
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
}
