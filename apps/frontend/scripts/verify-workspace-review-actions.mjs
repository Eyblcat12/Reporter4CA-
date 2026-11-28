import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
const input = JSON.parse(await fs.readFile(process.argv[2], 'utf8')),
  expected = input.expected;
const require = createRequire(path.join(input.dependency_root, '..', 'package.json'));
const { chromium, expect } = require(path.join(input.dependency_root, '@playwright/test'));
const origin = new URL(input.origin),
  idp = new URL(input.authorization_endpoint);
assert.equal(origin.hostname, 'reporter.example.invalid');
assert.equal(origin.protocol, 'https:');
assert.ok(idp.hostname.endsWith('.invalid'));
const browser = await chromium.launch({
  headless: true,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP reporter.example.invalid 127.0.0.1'],
});
let stage = 'start',
  routeFailure = null;
try {
  const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 1000 },
    }),
    page = await context.newPage();
  const errors = [],
    csp = [],
    submits = [],
    decisions = [];
  let firstLostCommitted = false,
    secondContentGets = 0;
  let accepted = null,
    rejected = null;
  page.on('pageerror', (error) => errors.push(error.name));
  await context.exposeFunction('__reviewCsp', (directive) => csp.push(directive));
  await context.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (event) =>
      window.__reviewCsp(event.effectiveDirective),
    ),
  );
  await context.route('**/*', async (route) => {
    try {
      const request = route.request(),
        url = new URL(request.url());
      if (
        request.method() === 'GET' &&
        url.pathname === `/cases/${expected.case_id}/drafts/${expected.second_draft_id}`
      )
        secondContentGets++;
      const fetchLocal = () => {
        const target = new URL(request.url());
        target.hostname = '127.0.0.1';
        return route.fetch({
          maxRedirects: 0,
          maxRetries: 0,
          url: target.href,
          headers: { ...request.headers(), host: origin.host },
        });
      };
      if (url.origin === idp.origin && url.pathname === idp.pathname) {
        const state = url.searchParams.get('state');
        assert.match(state, /^[A-Za-z0-9_-]{43}$/);
        assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(url.searchParams.get('redirect_uri'), input.origin + '/auth/callback');
        await route.fulfill({
          status: 303,
          headers: {
            location: input.origin + '/auth/callback?state=' + state + '&code=inert-browser-code',
          },
          body: '',
        });
        return;
      }
      if (url.origin !== origin.origin) {
        await route.abort();
        return;
      }
      if (request.method() === 'POST' && url.pathname.endsWith('/submissions')) {
        submits.push({
          body: request.postData(),
          key: await request.headerValue('idempotency-key'),
          request: await request.headerValue('x-request-id'),
        });
        const response = await fetchLocal();
        assert.equal(response.status(), 200);
        if (submits.length === 1) {
          await route.abort('failed');
          firstLostCommitted = true;
        } else await route.fulfill({ response });
        return;
      }
      if (request.method() === 'POST' && url.pathname.endsWith('/decisions')) {
        const command = JSON.parse(request.postData());
        decisions.push(command);
        const response = await fetchLocal();
        assert.equal(response.status(), 200);
        const value = await response.json();
        if (command.decision === 'accepted') accepted = value;
        else rejected = value;
        await route.fulfill({ response });
        return;
      }
      if (request.method() === 'POST')
        assert.ok(
          ['/auth/login', '/session/logout'].includes(url.pathname),
          'Unexpected write in review journey',
        );
      await route.continue();
    } catch (error) {
      routeFailure = { error_type: String(error?.name || 'Error').slice(0, 80) };
      await route.abort('failed').catch(() => {});
    }
  });
  const press = async (locator) => {
    await expect(locator).toBeEnabled();
    await locator.focus();
    await locator.press('Enter');
  };
  const caseRow = () =>
    page.getByRole('row').filter({ hasText: expected.case_id }).getByRole('button').first();
  const actions = () => page.getByRole('region', { name: 'Draft review action', exact: true });
  const selectDraft = async (draft, content) => {
    await press(page.getByRole('button', { name: `Inspect draft metadata ${draft}`, exact: true }));
    await expect(
      page.getByRole('region', { name: 'Guarded draft metadata', exact: true }),
    ).toBeVisible();
    if (content) {
      await press(page.getByRole('button', { name: 'Open draft content', exact: true }));
      await expect(
        page.getByRole('heading', { name: 'Guarded draft content', exact: true }),
      ).toBeVisible();
    }
  };
  const login = async () => {
    const callback = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/auth/callback',
    );
    await press(page.getByRole('button', { name: 'Sign in', exact: true }));
    assert.equal((await callback).status(), 303);
    await expect(page.getByText('Signed in', { exact: true })).toBeVisible();
    await expect(caseRow()).toBeVisible();
  };
  const logout = async () => {
    const response = page.waitForResponse(
      (value) => new URL(value.url()).pathname === '/session/logout',
    );
    await press(page.getByRole('button', { name: 'Sign out', exact: true }));
    assert.equal((await response).status(), 204);
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
  };
  stage = 'author-submit-lost-response';
  await page.goto(input.origin + '/workspace', { waitUntil: 'networkidle' });
  await login();
  await press(caseRow());
  await selectDraft(expected.draft_id, true);
  await actions().getByLabel('Draft action', { exact: true }).selectOption('submit');
  await actions().getByRole('checkbox').check();
  await press(actions().getByRole('button', { name: 'Send draft action', exact: true }));
  await expect(
    actions().getByRole('heading', { name: 'Unconfirmed original draft action', exact: true }),
  ).toBeVisible();
  await expect.poll(() => firstLostCommitted).toBe(true);
  await expect(
    actions().getByRole('button', { name: 'Replay original draft action', exact: true }),
  ).toBeVisible();
  const pending = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem('report-draft-action-pending-v1')),
  );
  assert.equal(pending.operation, 'submit');
  assert.equal(pending.draft_id, expected.draft_id);
  assert.equal(Object.hasOwn(pending, 'body'), false);
  assert.equal(Object.hasOwn(pending, 'reason'), false);
  stage = 'same-submit-replay-after-reload';
  await page.reload({ waitUntil: 'networkidle' });
  await expect(
    actions().getByRole('heading', { name: 'Unconfirmed original draft action', exact: true }),
  ).toBeVisible();
  assert.equal(submits.length, 1);
  await press(caseRow());
  await actions().getByRole('checkbox').check();
  await press(actions().getByRole('button', { name: 'Replay original draft action', exact: true }));
  await expect(
    actions().getByRole('region', { name: 'Confirmed draft action', exact: true }),
  ).toContainText('in_review');
  assert.equal(submits.length, 2);
  assert.deepEqual(submits[0], submits[1]);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-draft-action-pending-v1')),
    null,
  );
  stage = 'known-contributor-ui-denial';
  await selectDraft(expected.draft_id, true);
  await actions().getByLabel('Draft action', { exact: true }).selectOption('accept');
  await actions().getByLabel('Review audience', { exact: true }).selectOption('customer');
  await actions().getByRole('checkbox').check();
  await expect(
    actions().getByRole('button', { name: 'Send draft action', exact: true }),
  ).toBeDisabled();
  assert.equal(decisions.length, 0);
  stage = 'different-human-login';
  await logout();
  await login();
  const person = await page.evaluate(
    async () =>
      (await (await fetch('/session', { credentials: 'same-origin', cache: 'no-store' })).json())
        .principal_id,
  );
  assert.equal(person, expected.reviewer_principal_id);
  assert.notEqual(person, expected.author_principal_id);
  await press(caseRow());
  await selectDraft(expected.draft_id, true);
  stage = 'independent-accept';
  await actions().getByLabel('Draft action', { exact: true }).selectOption('accept');
  await actions().getByLabel('Review audience', { exact: true }).selectOption('customer');
  await actions().getByRole('checkbox').check();
  await press(actions().getByRole('button', { name: 'Send draft action', exact: true }));
  await expect(
    actions().getByRole('region', { name: 'Confirmed draft action', exact: true }),
  ).toContainText('accepted');
  assert.ok(accepted?.snapshot_id && accepted?.content_digest);
  await expect(actions()).toContainText(accepted.snapshot_id);
  await page.screenshot({
    path: path.join(input.artifacts, 'review-accepted-light.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Dark theme', exact: true }).click();
  await actions().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(input.artifacts, 'review-accepted-dark.png') });
  stage = 'independent-metadata-reject';
  assert.equal(secondContentGets, 0);
  await selectDraft(expected.second_draft_id, false);
  await actions().getByLabel('Draft action', { exact: true }).selectOption('reject');
  await actions().getByLabel('Review audience', { exact: true }).selectOption('customer');
  const reason = 'Synthetic insufficient source support';
  await actions().getByLabel('Reason for rejection', { exact: true }).fill(reason);
  await actions().getByRole('checkbox').check();
  await press(actions().getByRole('button', { name: 'Send draft action', exact: true }));
  await expect(
    actions().getByRole('region', { name: 'Confirmed draft action', exact: true }),
  ).toContainText('rejected');
  assert.equal(rejected?.snapshot_id, null);
  assert.equal(rejected?.content_digest, null);
  assert.equal(decisions.length, 2);
  assert.equal(secondContentGets, 0);
  assert.equal(routeFailure, null);
  assert.ok(
    !(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }))).includes(
      reason,
    ),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await actions().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(input.artifacts, 'review-narrow.png') });
  const reflow = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
  }));
  assert.ok(reflow.width <= reflow.viewport + 1);
  stage = 'final-logout';
  await logout();
  await expect(page.getByRole('heading', { name: 'Draft review action', exact: true })).toHaveCount(
    0,
  );
  assert.equal(
    await page.evaluate(
      async () =>
        (await fetch('/session', { credentials: 'same-origin', cache: 'no-store' })).status,
    ),
    401,
  );
  assert.equal(errors.length, 0);
  assert.equal(csp.length, 0);
  const result = {
    passed: true,
    browser: browser.version(),
    actual_compiled_review_actions: true,
    lost_submit_replayed_same_request: true,
    submit_attempts: submits.length,
    decision_attempts: decisions.length,
    known_contributor_ui_blocked: true,
    reviewer_principal_id: person,
    accepted_snapshot_id: accepted.snapshot_id,
    accepted_content_digest: accepted.content_digest,
    metadata_rejection_without_content: true,
    second_draft_content_gets: secondContentGets,
    reason_in_storage: false,
    logout_cleared: true,
    js_errors: errors.length,
    csp_violations: csp.length,
    document_reflow: reflow,
    actual_windows_service: false,
    mvp_ready: false,
  };
  await fs.writeFile(
    path.join(input.artifacts, 'browser-result.json'),
    JSON.stringify(result, null, 2) + '\n',
  );
  await context.close();
} catch (error) {
  await fs.writeFile(
    path.join(input.artifacts, 'browser-failure.json'),
    JSON.stringify({
      passed: false,
      error_type: String(error?.name || 'Error').slice(0, 80),
      stage,
      route_failure: routeFailure,
      mvp_ready: false,
    }) + '\n',
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
