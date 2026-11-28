import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
const input = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
const require = createRequire(path.join(input.dependency_root, '..', 'package.json'));
const { chromium, expect } = require(path.join(input.dependency_root, '@playwright/test'));
const base = new URL(input.origin),
  authorize = new URL(input.authorization_endpoint),
  expected = input.expected;
assert.equal(base.protocol, 'https:');
assert.equal(base.hostname, 'reporter.example.invalid');
assert.match(base.port, /^\d+$/);
assert.ok(authorize.hostname.endsWith('.invalid'));
const browser = await chromium.launch({
  headless: true,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP reporter.example.invalid 127.0.0.1'],
});
let stage = 'browser-start';
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const errors = [],
    violations = [],
    mutations = [],
    reads = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await context.exposeFunction('__reportDraftCsp', (directive) => violations.push(directive));
  await context.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (e) =>
      window.__reportDraftCsp(e.effectiveDirective),
    ),
  );
  const contentPath = `/cases/${expected.case_id}/drafts/${expected.draft_id}`;
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname === contentPath) reads.push(response.status());
  });
  await context.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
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
    if (request.method() === 'POST') {
      mutations.push(url.pathname);
      assert.ok(
        ['/auth/login', '/session/logout'].includes(url.pathname),
        'No review/create/export mutation is allowed in this read journey',
      );
    }
    await route.continue();
  });
  const keyboardActivate = async (locator) => {
    await locator.focus();
    await page.keyboard.press('Enter');
  };
  const caseRow = () =>
    page.getByRole('row').filter({ hasText: expected.case_id }).getByRole('button').first();
  const draftButton = () =>
    page.getByRole('button', { name: `Inspect draft metadata ${expected.draft_id}`, exact: true });
  const content = () => page.getByRole('region', { name: 'Guarded draft content', exact: true });
  const storageText = () =>
    page.evaluate(() =>
      JSON.stringify({ session: { ...sessionStorage }, local: { ...localStorage } }),
    );
  stage = 'primary-login';
  await page.goto(input.origin + '/workspace', { waitUntil: 'networkidle' });
  await keyboardActivate(page.getByRole('button', { name: 'Sign in', exact: true }));
  await page.waitForURL(input.origin + '/workspace');
  await keyboardActivate(caseRow());
  await expect(draftButton()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Case drafts', exact: true })).toContainText(
    expected.analysis_revision_decimal,
  );
  assert.deepEqual(reads, []);
  await keyboardActivate(draftButton());
  await expect(
    page.getByRole('region', { name: 'Guarded draft metadata', exact: true }),
  ).toBeVisible();
  assert.deepEqual(reads, []);
  await keyboardActivate(page.getByRole('button', { name: 'Open draft content', exact: true }));
  await expect(content()).toBeVisible();
  await expect(content().getByRole('region', { name: 'Summary', exact: true })).toContainText(
    expected.summary,
  );
  for (const name of ['Claims', 'Indicators', 'Limitations', 'Provenance citations'])
    await expect(content().getByRole('region', { name, exact: true })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Selected recorded draft', exact: true }),
  ).toContainText(expected.draft_digest);
  assert.equal(await content().locator('a,img,script,iframe').count(), 0);
  assert.ok(!(await storageText()).includes(expected.summary));
  assert.ok(!(await storageText()).includes(expected.draft_digest));
  assert.deepEqual(reads, [200]);
  await page.screenshot({ path: path.join(input.artifacts, 'draft-light.png'), fullPage: true });
  await page.getByRole('button', { name: 'Dark theme', exact: true }).click();
  await page.screenshot({ path: path.join(input.artifacts, 'draft-dark.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await content()
    .getByRole('heading', { name: 'Guarded draft content', exact: true })
    .scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(input.artifacts, 'draft-narrow.png'), fullPage: true });
  const variantText = content().getByText(
    'A URL string was found; runtime behavior remains unconfirmed.',
    { exact: true },
  );
  const variantBox = await variantText.boundingBox();
  assert.ok(
    variantBox && variantBox.width >= 140,
    'Nested narrative must retain readable line width',
  );
  await variantText.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(input.artifacts, 'draft-narrow-detail.png') });
  const width = await page.evaluate(() => ({
    body: document.documentElement.scrollWidth,
    viewport: innerWidth,
  }));
  assert.ok(width.body <= width.viewport + 1, 'No document-level horizontal overflow');
  await keyboardActivate(page.getByRole('button', { name: 'Close draft content', exact: true }));
  await expect(content()).toHaveCount(0);
  await keyboardActivate(page.getByRole('button', { name: 'Open draft content', exact: true }));
  await expect(content()).toBeVisible();
  assert.deepEqual(reads, [200, 200]);
  // A second tab performs actual server logout/login, rotating shared cookies.
  // The original tab must clear already-visible prose without another data read.
  stage = 'secondary-tab-start';
  const other = await context.newPage();
  other.on('pageerror', (error) => errors.push(error.message));
  await other.goto(input.origin + '/workspace', { waitUntil: 'networkidle' });
  stage = 'secondary-logout';
  const otherLogout = other.waitForResponse(
    (response) => new URL(response.url()).pathname === '/session/logout',
  );
  await other.getByRole('button', { name: 'Sign out', exact: true }).press('Enter');
  assert.equal((await otherLogout).status(), 204);
  await expect(other.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
  stage = 'secondary-login';
  const callback = other.waitForResponse(
    (response) => new URL(response.url()).pathname === '/auth/callback',
  );
  await other.getByRole('button', { name: 'Sign in', exact: true }).press('Enter');
  assert.equal((await callback).status(), 303);
  await other.waitForURL(input.origin + '/workspace');
  await expect(other.getByText('Signed in', { exact: true })).toBeVisible();
  stage = 'primary-focus-clear';
  await page.bringToFront();
  await expect(content()).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
  assert.ok(!(await page.locator('body').innerText()).includes(expected.summary));
  assert.deepEqual(reads, [200, 200]);
  stage = 'primary-reconnect';
  await keyboardActivate(page.getByRole('button', { name: 'Reconnect session', exact: true }));
  await expect(caseRow()).toBeVisible();
  await other.close();
  stage = 'reload-and-quarantine';
  await page.reload({ waitUntil: 'networkidle' });
  await keyboardActivate(caseRow());
  await expect(draftButton()).toBeVisible();
  assert.deepEqual(reads, [200, 200]);
  await keyboardActivate(draftButton());
  await expect(
    page.getByRole('region', { name: 'Guarded draft metadata', exact: true }),
  ).toBeVisible();
  await keyboardActivate(page.getByRole('button', { name: 'Open draft content', exact: true }));
  // Fixture quarantines actual custody before this third read; original service denies it.
  await expect(
    page.getByRole('alert').filter({ hasText: 'Draft content is unavailable' }),
  ).toBeVisible();
  await expect(content()).toHaveCount(0);
  assert.deepEqual(reads, [200, 200, 403]);
  assert.ok(!(await page.locator('body').innerText()).includes(expected.summary));
  await expect(draftButton()).toBeVisible();
  stage = 'final-logout';
  const signedOut = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/session/logout',
  );
  await keyboardActivate(page.getByRole('button', { name: 'Sign out', exact: true }));
  assert.equal((await signedOut).status(), 204);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Case drafts', exact: true })).toHaveCount(0);
  // Use Chromium's actual resolver/cookies, not Node's separate request resolver.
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
  assert.ok(!(await storageText()).includes(expected.summary));
  assert.equal(errors.length, 0);
  assert.equal(violations.length, 0);
  const result = {
    passed: true,
    browser: browser.version(),
    actual_compiled_draft_read: true,
    keyboard_case_draft_open_close: true,
    no_automatic_content_fetch: true,
    explicit_content_statuses: reads,
    actual_source_quarantine_denied: true,
    reload_discovery: true,
    logout_cleared: true,
    actual_session_rotation_cleared_visible_prose: true,
    local_cookie_heartbeat_without_network: true,
    narrative_in_storage: false,
    js_errors: errors.length,
    csp_violations: violations.length,
    document_reflow: width,
    nested_narrative_width: variantBox.width,
    mutations,
    actual_windows_service: false,
    mvp_ready: false,
  };
  await fs.writeFile(
    path.join(input.artifacts, 'browser-result.json'),
    JSON.stringify(result, null, 2) + '\n',
  );
  await context.close();
} catch (error) {
  // Framework request errors may embed cookies. Retain only a bounded safe kind.
  await fs.writeFile(
    path.join(input.artifacts, 'browser-failure.json'),
    JSON.stringify({
      passed: false,
      error_type: String(error?.name || 'Error').slice(0, 80),
      stage,
      mvp_ready: false,
    }) + '\n',
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
