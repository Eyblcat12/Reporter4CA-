import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

// Fixed synthetic qualification entry, not a product login client or live IdP probe.
const input = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
const require = createRequire(path.join(input.dependency_root, '..', 'package.json'));
const { chromium } = require(path.join(input.dependency_root, '@playwright/test'));
const base = new URL(input.origin),
  authorize = new URL(input.authorization_endpoint);
assert.equal(base.protocol, 'https:');
assert.equal(base.hostname, 'reporter.example.invalid');
assert.match(base.port, /^\d+$/);
assert.ok(authorize.hostname.endsWith('.invalid'));
const browser = await chromium.launch({
  headless: true,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP reporter.example.invalid 127.0.0.1'],
});
let result;
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const errors = [],
    commands = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.__workspaceCsp = [];
    document.addEventListener('securitypolicyviolation', (event) =>
      window.__workspaceCsp.push(event.effectiveDirective),
    );
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === authorize.origin && url.pathname === authorize.pathname) {
      assert.equal(url.searchParams.get('redirect_uri'), input.origin + '/auth/callback');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
      const state = url.searchParams.get('state');
      assert.match(state, /^[A-Za-z0-9_-]{43}$/);
      await route.fulfill({
        status: 303,
        headers: {
          location: input.origin + '/auth/callback?state=' + state + '&code=inert-browser-code',
        },
        body: '',
      });
      return;
    }
    if (url.origin !== base.origin) {
      await route.abort();
      return;
    }
    if (url.pathname === '/cases' && route.request().method() === 'POST') {
      const request = route.request();
      commands.push({
        body: request.postData(),
        key: request.headers()['idempotency-key'],
        id: request.headers()['x-request-id'],
      });
      const target = new URL(request.url());
      target.hostname = '127.0.0.1';
      const response = await route.fetch({
        maxRedirects: 0,
        maxRetries: 0,
        url: target.href,
        headers: { ...request.headers(), host: base.host },
      });
      assert.equal(response.status(), 201);
      if (commands.length === 1) await route.abort('failed');
      else await route.fulfill({ response });
      return;
    }
    await route.continue();
  });
  await page.goto(input.origin + '/workspace', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL(input.origin + '/workspace');
  await page.locator('#profile option:not([value=""])').first().waitFor({ state: 'attached' });
  const grant = await page.locator('#profile option:not([value=""])').first().getAttribute('value');
  await page.locator('#profile').selectOption(grant);
  await page.getByLabel('Tên case', { exact: true }).fill('Synthetic browser recovery case');
  await page.getByRole('button', { name: 'Tạo case', exact: true }).click();
  await page
    .getByRole('button', { name: 'Replay saved command', exact: true })
    .waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Replay saved command', exact: true }).click();
  await page
    .getByText('Case creation confirmed. The returned case is selected.', { exact: true })
    .waitFor();
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], commands[1]);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-workspace-pending-v1')),
    null,
  );
  const listedCase = page.getByRole('button', {
    name: 'Synthetic browser recovery case',
    exact: true,
  });
  await listedCase.waitFor();
  await listedCase.click();
  await page.getByText('Case selected.', { exact: true }).waitFor();
  await page
    .getByRole('heading', { name: 'Synthetic browser recovery case', exact: true })
    .waitFor();
  await page.screenshot({
    path: path.join(input.artifacts, 'workspace-light.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Dark theme', exact: true }).click();
  await page.screenshot({ path: path.join(input.artifacts, 'workspace-dark.png'), fullPage: true });
  assert.deepEqual(await page.evaluate(() => window.__workspaceCsp), []);
  assert.deepEqual(errors, []);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByText('Signed out. Pending recovery was cleared.', { exact: true }).waitFor();
  const sessionStatus = await page.evaluate(
    async () =>
      (
        await fetch('/session', {
          credentials: 'same-origin',
          redirect: 'error',
          cache: 'no-store',
        })
      ).status,
  );
  assert.equal(sessionStatus, 401);
  await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.getByText('Synthetic browser recovery case', { exact: true }).count(), 0);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-workspace-pending-v1')),
    null,
  );
  const finalCsp = await page.evaluate(() => window.__workspaceCsp);
  assert.deepEqual(finalCsp, []);
  assert.deepEqual(errors, []);
  result = {
    passed: true,
    browser: await browser.version(),
    lost_acknowledgment_replayed_same_command: true,
    post_attempts: commands.length,
    js_errors: errors.length,
    csp_violations: finalCsp.length,
    listed_case_selected: true,
    logout_session_status: sessionStatus,
    signed_callback_workspace_navigation: true,
    logout_cleared_visible_case: true,
    external_idp: false,
    synthetic_idp_redirect_intercepted: true,
  };
  await context.close();
} finally {
  await browser.close();
}
await fs.writeFile(
  path.join(input.artifacts, 'browser-result.json'),
  JSON.stringify(result, null, 2) + '\n',
  { flag: 'wx' },
);
console.log(JSON.stringify(result));
