// Run against installed Google Chrome, using two disposable profiles and local test accounts.
// Credential values enter Chrome through its UI. No profile files or credential values are read back.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const testAccounts = new Map([
  ['first@example.test', randomUUID()],
  ['second@example.test', randomUUID()],
]);
const server = createServer(async (request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  if (request.method === 'POST') {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 2048) return response.end('<h1>Unsupported request</h1>');
    }
    const form = new URLSearchParams(body);
    const expected = testAccounts.get(form.get('username'));
    return response.end(
      expected && expected === form.get('password')
        ? '<h1>Controlled account authenticated</h1>'
        : '<h1>Sign-in refused</h1>',
    );
  }
  response.end(`<!doctype html><h1>Disposable sign-in</h1><form method="post">
    <label>Email <input name="username" type="email" autocomplete="username" required></label>
    <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
    <button>Sign in</button></form>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;

async function observe(count) {
  const profile = await mkdtemp(join(tmpdir(), 'al-chrome-passwords-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      chromiumSandbox: true,
      channel: 'chrome',
      headless: !process.argv.includes('--headed'),
    });
    const page = context.pages()[0];
    page.setDefaultTimeout(8000);
    await page.goto('chrome://password-manager/passwords');
    const add = page.getByRole('button', { name: 'Add', exact: true });
    for (const [username, password] of [...testAccounts].slice(0, count)) {
      await add.click();
      const dialog = page.locator('add-password-dialog');
      await dialog.locator('input[placeholder="example.com"]').fill(origin);
      await dialog.locator('input[type=text]').nth(1).fill(username);
      await dialog.locator('input[type=password]').fill(password);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
    }
    const listed = await page.getByText('127.0.0.1', { exact: false }).count();
    assert.equal(listed > 0, count > 0, 'Chrome Password Manager registered the test site');
    await page.goto(origin);
    const username = page.getByRole('textbox', { name: 'Email' });
    await username.click();
    const rendered = [
      await username.ariaSnapshot(),
      ...(await page.getByRole('option').allTextContents()),
    ].join('\n');
    const renderedTestIdentities = [...testAccounts.keys()].filter((id) =>
      rendered.includes(id),
    ).length;
    const filled = await page
      .locator('input')
      .evaluateAll((inputs) => inputs.map((input) => input.matches(':autofill')));
    let authenticated = false;
    if (count === 1 && filled.every(Boolean)) {
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      authenticated =
        (await page.getByRole('heading').textContent()) === 'Controlled account authenticated';
    }
    if (count === 1) assert(authenticated, 'Chrome-filled single test account should sign in');
    if (count === 2)
      assert(renderedTestIdentities < count, 'Page observation cannot enumerate the test set');
    return {
      storedIdentities: count,
      browser: context.browser().version(),
      savedIdentitiesVisibleInRenderedPage: renderedTestIdentities,
      bothFieldsAutofilled: filled.every(Boolean),
      authenticatedThroughSavedCredential: authenticated,
    };
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

try {
  for (const count of [0, 1, 2]) console.log(JSON.stringify(await observe(count)));
} finally {
  await new Promise((resolve) => server.close(resolve));
}
