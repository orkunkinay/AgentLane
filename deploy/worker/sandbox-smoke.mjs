import { chromium } from 'playwright';
import { engineVersion, isolatedEngine } from '../../src/platform/engine.js';
if (!process.getuid || process.getuid() === 0) throw Error('Chromium must run as a non-root user');
const browser = await chromium.launch({
  headless: true,
  chromiumSandbox: true,
  executablePath: await isolatedEngine(),
});
try {
  if (browser.version() !== engineVersion) throw Error('Unqualified browser version');
  const page = await browser.newPage();
  await page.setContent(
    '<!doctype html><title>synthetic fixture</title><p>AgentLane sandbox smoke</p>',
  );
  if ((await page.title()) !== 'synthetic fixture') throw Error('Browser fixture failed');
  console.log(JSON.stringify({ event: 'sandbox_fixture_passed', browser: browser.version() }));
} finally {
  await browser.close();
}
