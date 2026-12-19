// Measure independent renderer edit round trips during complete, disposable integration workloads.
import { chromium } from 'playwright';
import { cpus, release, totalmem } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const [socket, image] = process.argv.slice(2);
if (!socket || !image)
  throw Error('Supply the authorized local Docker socket and immutable test image.');
const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
const records = [];
try {
  const page = await browser.newPage();
  await page.setContent('<input>');
  await page.locator('input').focus();
  const workloads = [
    ['browser', 'experiments/companion-targets.mjs'],
    ['terminal', 'experiments/pty-recovery.mjs', socket, image],
    ['mixed', 'experiments/runtime.mjs', socket, image],
  ];
  // Matched durations and reversed order within each workload. Warm the input path before each phase.
  for (const [name, script, ...args] of workloads) {
    let duration = 3000;
    for (const loaded of [true, false, false, true]) {
      await page.keyboard.insertText('w');
      await page.locator('input').fill('');
      const start = performance.now(),
        samples = [];
      const child = loaded
        ? spawn(process.execPath, [script, ...args], {
            stdio: ['ignore', 'ignore', 'inherit'],
            timeout: 60000,
            env: { ...process.env, AGENTLANE_PTY_CRASH: '1' },
          })
        : null;
      const finished = child ? once(child, 'close') : undefined;
      try {
        do {
          const before = performance.now();
          await page.keyboard.insertText('x');
          assert.equal(await page.locator('input').inputValue(), 'x'.repeat(samples.length + 1));
          samples.push(performance.now() - before);
          await delay(30);
        } while (
          child
            ? child.exitCode === null && child.signalCode === null
            : performance.now() - start < duration
        );
        if (child) {
          assert.deepEqual(await finished, [0, null], name + ' workload failed');
          duration = performance.now() - start;
        }
        records.push({ name, loaded, durationMs: performance.now() - start, samples });
      } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
          await finished;
        }
      }
    }
  }
  console.log(
    JSON.stringify(
      {
        cpu: cpus()[0].model,
        cores: cpus().length,
        memory: totalmem(),
        kernel: release(),
        node: process.version,
        browser: browser.version(),
        metric:
          'headless CDP text insertion through verified renderer readback in independent Chromium',
        records,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
}
