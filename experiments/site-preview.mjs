// No extension, permissions, external requests or installed browser profile.
import { strict as assert } from 'node:assert';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { previewSite } from '../scripts/site.mjs';

const output = 'artifacts/platform/site-candidate';
await mkdir(output, { recursive: true });
const server = await previewSite();
const endpoint = 'http://127.0.0.1:' + server.address().port;
const failures = [];
let browser;
try {
  browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  for (const width of [320, 390, 768, 1440]) {
    const reduce = width === 390;
    for (const path of ['/', '/docs/', '/privacy/']) {
      const name = (path.replaceAll('/', '') || 'home') + '-' + width;
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        reducedMotion: reduce ? 'reduce' : 'no-preference',
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(5000);
      const record = (message) => failures.push(name + ' ' + message);
      page.on('pageerror', (error) => record(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') record(message.text());
      });
      page.on('response', (response) => {
        if (!response.ok()) record(response.status() + ' ' + response.url());
      });
      await page.route('**/*', (route) => {
        if (new URL(route.request().url()).origin === endpoint) return route.continue();
        record('External request');
        return route.abort();
      });
      try {
        await page.goto(endpoint + path);
        const issues = await page.evaluate(async () => {
          const images = [...document.images];
          for (const image of images) image.loading = 'eager';
          await Promise.all(images.map((image) => image.decode()));
          await document.fonts.ready;
          const issues = [];
          for (const image of images) {
            if (
              !image.hasAttribute('alt') ||
              !image.hasAttribute('width') ||
              !image.hasAttribute('height')
            )
              issues.push('Missing image metadata for ' + image.getAttribute('src'));
            if (
              image.naturalWidth &&
              Math.abs(
                image.naturalWidth / image.naturalHeight -
                  Number(image.getAttribute('width')) / Number(image.getAttribute('height')),
              ) > 0.01
            )
              issues.push('Aspect ratio mismatch ' + image.getAttribute('src'));
          }
          const top = document.querySelector('.top');
          const mark = top.querySelector('.brand').getBoundingClientRect();
          const links = top.querySelector('nav').getBoundingClientRect();
          if (mark.right > links.left && mark.bottom > links.top)
            issues.push('Overlapping navigation');
          if (top.clientHeight > 72) issues.push('Navigation obscures anchor targets');
          if (document.documentElement.scrollWidth > innerWidth)
            issues.push('Page width ' + document.documentElement.scrollWidth);
          for (const item of document.querySelectorAll('[aria-labelledby],[aria-controls]'))
            for (const attr of ['aria-labelledby', 'aria-controls']) {
              const ids = item.getAttribute(attr);
              if (ids)
                for (const id of ids.split(/\s+/))
                  if (!document.getElementById(id))
                    issues.push('Missing ' + attr + ' target ' + id);
            }
          return issues;
        });
        issues.forEach(record);
        // Playwright's animation suppression forces a restart even on paused elements.
        // Exercise the site's pause control before any screenshot with that option.
        await page.screenshot({ path: join(output, name + '.png') });
        if (path === '/docs/') {
          const installIssues = await page.evaluate(async () => {
            // Intercept both paths before invoking the copy handler. No system clipboard access.
            const copied = [];
            Object.defineProperty(navigator, 'clipboard', {
              value: { writeText: async (text) => copied.push(text) },
            });
            Object.defineProperty(document, 'execCommand', { value: () => false });
            const issues = [];
            const blocks = [...document.querySelectorAll('#install .code')];
            if (blocks.length < 2) issues.push('Missing installation or validation commands');
            for (const block of blocks) {
              const pre = block.querySelector('pre');
              if (pre.scrollWidth > pre.clientWidth) issues.push('Installation command clipped');
              const expected = block.querySelector('code').textContent;
              block.querySelector('button.copy').click();
              if (copied.shift() !== expected) issues.push('Copy differs from displayed command');
            }
            if (
              !blocks[0]
                ?.querySelector('code')
                .textContent.startsWith('git clone https://github.com/orkunkinay/AgentLane.git\n')
            )
              issues.push('Clone command changed across the line break');
            if (blocks[1]?.querySelector('code').textContent !== 'npm run build:native\nnpm test')
              issues.push('Missing macOS validation prerequisites');
            return issues;
          });
          installIssues.forEach(record);
          const access = page.locator('#sdk-consent');
          await access.locator('summary').press('Enter');
          await access.locator('img').waitFor();
          if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
            record('Expanded SDK disclosure overflows');
          await access.screenshot({
            path: join(output, 'access-' + width + '.png'),
            animations: 'disabled',
            style: '.top {position:static !important}',
          });
        }
        if (path === '/') {
          await checkDemo(page, reduce);
          await page.locator('#platform').screenshot({
            path: join(output, 'platform-' + width + '.png'),
            animations: 'disabled',
            style: '.top {position:static !important}',
          });
        }
        console.log(name + ' loaded');
      } catch (error) {
        record(error.message);
      } finally {
        await page.close();
      }
    }
  }
  assert.deepEqual(failures, []);
  console.log('12 local previews passed in Chromium ' + browser.version());
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

async function checkDemo(page, reduce) {
  const field = (id) => page.locator('#' + id);
  const press = (id, key = 'Enter') => field(id).press(key);
  for (const scenario of ['without', 'with']) {
    const toggle = page.locator('[data-set="' + scenario + '"]');
    await toggle.press('Enter');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await field('stage').getAttribute('data-mode'), scenario);
  }
  assert.equal(await field('motion-toggle').isVisible(), !reduce);
  const animationStates = () =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.effect.getTiming().iterations === Infinity)
        .map((a) => a.playState),
    );
  if (!reduce) {
    assert.ok((await animationStates()).includes('running'));
    await press('motion-toggle');
    assert.equal(await field('motion-toggle').textContent(), 'Play');
    assert.ok((await animationStates()).every((state) => state === 'paused'));
    await press('motion-toggle');
    assert.ok((await animationStates()).includes('running'));
  } else assert.ok(!(await animationStates()).includes('running'));
  await press('act-shot');
  await press('vp-field', 'Space');
  await press('act-type');
  assert.match(await field('log').textContent(), /refused: stale frame/);
  assert.equal(await field('vp-text').textContent(), '');
  await press('act-shot');
  await press('act-type');
  await press('act-shot');
  await press('vp-save');
  assert.ok(await field('vp-saved').isVisible());
  assert.equal(await field('vp-saved-text').textContent(), 'independent visual input');
  assert.equal(await field('tok').textContent(), 'frame: none');
  await press('act-reset');
  assert.equal(await field('vp-saved-text').textContent(), '');
  assert.equal(await field('log').textContent(), '');
  const id = field('ext-id');
  const copy = page.locator('[data-target="host-cmd"]');
  for (const [value, valid] of [
    ['invalid', false],
    ['a'.repeat(32), true],
    ['', false],
  ]) {
    await id.fill(value);
    assert.equal(await id.getAttribute('aria-invalid'), String(!valid));
    assert.equal(await copy.isEnabled(), valid);
  }
  for (const [from, key, target] of [
    ['codex', 'End', 'toml'],
    ['toml', 'Home', 'codex'],
    ['codex', 'ArrowRight', 'claude'],
  ]) {
    await press('t-' + from, key);
    assert.equal(await field('t-' + target).getAttribute('aria-selected'), 'true');
    assert.ok(await field('p-' + target).isVisible());
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}
