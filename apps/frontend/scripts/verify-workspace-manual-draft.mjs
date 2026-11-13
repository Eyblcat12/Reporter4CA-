import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const input = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
const expected = input.expected;
const require = createRequire(path.join(input.dependency_root, '..', 'package.json'));
const { chromium, expect } = require(path.join(input.dependency_root, '@playwright/test'));
const origin = new URL(input.origin);
const idp = new URL(input.authorization_endpoint);
assert.equal(origin.hostname, 'reporter.example.invalid');
assert.equal(origin.protocol, 'https:');
assert.ok(idp.hostname.endsWith('.invalid'));
const browser = await chromium.launch({
  headless: true,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP reporter.example.invalid 127.0.0.1'],
});
let stage = 'start';
let currentPage = null;
let routeFailure = null;
let previewReads = 0;
const observedStatus = {
  workspace: null,
  callback: null,
  session: null,
  cases: null,
  units: null,
  evidence: null,
  preview: null,
};
const firstPointer = '/data/attributes/names/1';
const firstLiteral = 'e\u0301.exe';
const summary = 'The retained manually supplied report lists a filename.';
const editedSummary = 'The retained filename observation was reviewed for reporting.';
const selectionPath = '/cases/' + expected.case_id + '/drafts';
try {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  currentPage = page;
  const errors = [];
  const csp = [];
  const selections = [];
  const receipts = [];
  let accepted = null;
  const watchedPaths = new Map([
    ['/workspace', 'workspace'],
    ['/auth/callback', 'callback'],
    ['/session', 'session'],
    ['/workspace/cases', 'cases'],
    ['/cases/' + expected.case_id + '/subjects/analysis-units', 'units'],
    ['/cases/' + expected.case_id + '/evidence/custody', 'evidence'],
    [
      '/cases/' +
        expected.case_id +
        '/analysis-units/' +
        expected.analysis_unit_id +
        '/evidence/' +
        expected.evidence_id +
        '/citation-source',
      'preview',
    ],
  ]);
  page.on('response', (response) => {
    const url = new URL(response.url());
    const key = watchedPaths.get(url.pathname);
    if (url.origin === origin.origin && key && response.request().method() === 'GET')
      observedStatus[key] = response.status();
  });
  const storage = async () =>
    page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }));
  const pendingKey = 'report-manual-draft-pending-v1';
  page.on('pageerror', (error) => errors.push(error.name));
  await context.exposeFunction('__offlineCsp', (directive) => csp.push(directive));
  await context.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (event) =>
      window.__offlineCsp(event.effectiveDirective),
    ),
  );
  await context.route('**/*', async (route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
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
      if (request.method() === 'GET' && url.pathname.endsWith('/citation-source')) previewReads++;
      if (
        request.method() === 'POST' &&
        (url.pathname === selectionPath ||
          url.pathname.endsWith('/submissions') ||
          url.pathname.endsWith('/decisions'))
      ) {
        const target = new URL(request.url());
        target.hostname = '127.0.0.1';
        const response = await route.fetch({
          maxRedirects: 0,
          maxRetries: 0,
          url: target.href,
          headers: { ...request.headers(), host: origin.host },
        });
        assert.equal(response.status(), 200);
        const value = await response.json();
        if (url.pathname === selectionPath) {
          selections.push({
            body: request.postData(),
            key: await request.headerValue('idempotency-key'),
            request: await request.headerValue('x-request-id'),
          });
          receipts.push(value);
          if (selections.length === 1) {
            // The server committed a valid response. Drop only its delivery to the browser.
            await route.abort('failed');
            return;
          }
        } else if (url.pathname.endsWith('/decisions')) {
          accepted = value;
        }
        await route.fulfill({ response });
        return;
      }
      if (request.method() === 'POST')
        assert.ok(['/auth/login', '/session/logout'].includes(url.pathname));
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
  const panel = () => page.getByRole('region', { name: 'Manual analysis draft', exact: true });
  const actions = () => page.getByRole('region', { name: 'Draft review action', exact: true });
  const caseRow = () =>
    page.getByRole('row').filter({ hasText: expected.case_id }).getByRole('button').first();
  const login = async (journey) => {
    observedStatus.callback = null;
    stage = journey + '-sign-in-button';
    await press(page.getByRole('button', { name: 'Sign in', exact: true }));
    stage = journey + '-login-callback';
    await expect.poll(() => observedStatus.callback).not.toBeNull();
    assert.equal(observedStatus.callback, 303);
    stage = journey + '-signed-in';
    await expect(page.getByText('Signed in', { exact: true })).toBeVisible();
    stage = journey + '-case-list';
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
  const openPreview = async (journey) => {
    observedStatus.preview = null;
    stage = journey + '-load-source';
    await press(
      panel().getByRole('button', { name: 'Load selected citation source', exact: true }),
    );
    await expect.poll(() => observedStatus.preview).not.toBeNull();
    assert.equal(observedStatus.preview, 200);
    await expect(
      panel().getByRole('region', { name: 'Manual draft sources', exact: true }),
    ).toContainText(expected.source_name + ' · ' + expected.evidence_id);
  };
  const openSource = async (journey) => {
    stage = journey + '-open-case';
    await press(caseRow());
    stage = journey + '-select-unit';
    const unit = page.getByRole('button', {
      name: 'Select analysis unit ' + expected.analysis_unit_id,
      exact: true,
    });
    await press(unit);
    await expect(page.getByRole('row', { selected: true }).filter({ has: unit })).toBeVisible();
    stage = journey + '-select-evidence';
    const evidence = page.getByRole('button', {
      name: 'Inspect evidence metadata ' + expected.evidence_id + ': ' + expected.source_name,
      exact: true,
    });
    await press(evidence);
    await expect(page.getByRole('row', { selected: true }).filter({ has: evidence })).toBeVisible();
    await openPreview(journey);
  };
  const section = (name) =>
    panel()
      .locator('details')
      .filter({
        has: page.locator('summary').filter({ hasText: new RegExp('^' + name + '$') }),
      })
      .first();
  const openSection = async (name) => {
    const detail = section(name);
    if (!(await detail.evaluate((element) => element.open)))
      await detail.locator(':scope > summary').click();
  };
  const text = (name) => panel().getByRole('textbox', { name, exact: true });
  const combo = (name) => panel().getByRole('combobox', { name, exact: true });
  const fillFirst = async () => {
    stage = 'first-manual-basis';
    await press(panel().getByRole('button', { name: 'Start first manual draft', exact: true }));
    await combo('Draft language').selectOption('en');
    stage = 'first-manual-citation';
    await press(panel().getByRole('button', { name: 'Add citation', exact: true }));
    await expect(text('Citation 1 ID')).toHaveValue('citation-1');
    await combo('Citation 1 source').selectOption(expected.evidence_id);
    await combo('Citation 1 locator kind').selectOption('json_pointer_exact');
    await text('Citation 1 locator value').fill(firstPointer);
    stage = 'first-manual-claim';
    await press(panel().getByRole('button', { name: 'Add claim', exact: true }));
    await expect(text('Claim 1 ID')).toHaveValue('claim-1');
    await text('Claim 1 Text').fill('The manually supplied report contains this filename.');
    await combo('Claim 1 Kind').selectOption('direct_observation');
    await combo('Claim 1 Confidence').selectOption('unknown');
    await text('Claim 1 Supporting citation IDs').fill('citation-1');
    stage = 'first-manual-summary';
    await text('Summary text').fill(summary);
    await text('Summary claim IDs').fill('claim-1');
    await text('Summary citation IDs').fill('citation-1');
    await openSection('Scope explanation');
    await text('Scope explanation').fill('Manual inspection of a user supplied report only.');
    for (const name of ['Behaviors', 'Conclusion', 'Recommendations']) {
      stage = 'first-manual-' + name.toLowerCase();
      await openSection(name);
      await combo(name + ' status').selectOption('not_assessed');
      await text(name + ' non-assessment reason').fill(
        'This manual source does not assess this section.',
      );
    }
    await openSection('Limitations');
    await press(panel().getByRole('button', { name: 'Add limitation', exact: true }));
    await text('Limitation 1 text').fill(
      'Manual report authenticity and completeness are unverified.',
    );
    stage = 'first-manual-indicator';
    await openSection('Indicators');
    await press(panel().getByRole('button', { name: 'Add indicator', exact: true }));
    await expect(text('Indicator 1 ID')).toHaveValue('indicator-1');
    await combo('Indicator 1 type').selectOption('filename');
    await text('Indicator 1 original value').fill(firstLiteral);
    await combo('Indicator 1 role').selectOption('artifact');
    await combo('Indicator 1 disposition').selectOption('unconfirmed');
    await text('Indicator 1 citation IDs').fill('citation-1');
    await text('Indicator 1 exact original citation IDs').fill('citation-1');
  };
  const selectDraft = async (draft) => {
    await press(page.getByRole('button', { name: 'Inspect draft metadata ' + draft, exact: true }));
    await expect(
      page.getByRole('region', { name: 'Guarded draft metadata', exact: true }),
    ).toBeVisible();
    await press(page.getByRole('button', { name: 'Open draft content', exact: true }));
    await expect(
      page.getByRole('heading', { name: 'Guarded draft content', exact: true }),
    ).toBeVisible();
  };
  const saveConsent = 'I confirm this analysis, sources and draft basis.';
  const replayConsent = 'I confirm replay of the exact original manual draft.';

  stage = 'analyst-workspace';
  await page.goto(input.origin + '/workspace', { waitUntil: 'networkidle' });
  await login('analyst');
  await openSource('analyst');
  assert.equal(previewReads, 1);
  await fillFirst();
  await panel().getByRole('checkbox', { name: saveConsent, exact: true }).check();
  stage = 'committed-first-response-lost';
  await press(panel().getByRole('button', { name: 'Save manual draft', exact: true }));
  await expect.poll(() => receipts.length).toBe(1);
  await expect(
    panel().getByRole('heading', { name: 'Manual draft awaiting confirmation', exact: true }),
  ).toBeVisible();
  await expect(
    panel().getByRole('button', { name: 'Replay original manual draft', exact: true }),
  ).toBeDisabled();
  await expect(panel().getByRole('checkbox', { name: replayConsent, exact: true })).toBeEnabled();
  const first = receipts[0];
  assert.equal(first.analysis_revision, 1);
  assert.equal(first.state, 'proposed');
  const saved = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), pendingKey);
  assert.equal(saved.request_id, selections[0].request);
  assert.equal(saved.idempotency_key, selections[0].key);
  assert.equal(saved.base.revision, '0');
  assert.ok(!(await storage()).includes(summary));
  assert.ok(!(await storage()).includes(firstLiteral));
  assert.ok(!(await storage()).includes(firstPointer));

  stage = 'exact-manual-replay-after-reload';
  await page.reload({ waitUntil: 'networkidle' });
  await expect(
    panel().getByRole('heading', { name: 'Manual draft awaiting confirmation', exact: true }),
  ).toBeVisible();
  assert.equal(selections.length, 1);
  await openSource('replay');
  await fillFirst();
  await panel().getByRole('checkbox', { name: replayConsent, exact: true }).check();
  await press(panel().getByRole('button', { name: 'Replay original manual draft', exact: true }));
  await expect(panel()).toContainText(first.draft_id);
  await expect(panel()).toContainText('was saved');
  assert.deepEqual(selections[1], selections[0]);
  assert.deepEqual(receipts[1], receipts[0]);
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), pendingKey), null);
  stage = 'edit-exact-guarded-base';
  await selectDraft(first.draft_id);
  await press(panel().getByRole('button', { name: 'Edit selected draft', exact: true }));
  await openSection('Summary');
  await panel().getByRole('checkbox', { name: 'Change summary', exact: true }).check();
  await text('Summary text').fill(editedSummary);
  await panel().getByRole('checkbox', { name: saveConsent, exact: true }).check();
  await press(panel().getByRole('button', { name: 'Save manual draft', exact: true }));
  await expect.poll(() => receipts.length).toBe(3);
  const second = receipts[2];
  await expect(panel()).toContainText(second.draft_id);
  assert.equal(second.analysis_revision, 2);
  assert.notEqual(second.draft_id, first.draft_id);
  const before = JSON.parse(selections[0].body);
  const changed = JSON.parse(selections[2].body);
  assert.equal(changed.base_revision, 1);
  assert.equal(changed.content.summary.text, editedSummary);
  assert.equal(before.content.summary.text, summary);
  delete before.content.summary;
  delete before.content.analysis_revision;
  delete changed.content.summary;
  delete changed.content.analysis_revision;
  assert.deepEqual(changed.content, before.content);
  await page.setViewportSize({ width: 390, height: 844 });
  await panel().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(input.artifacts, 'manual-narrow.png') });
  const reflow = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: innerWidth,
  }));
  assert.ok(reflow.width <= reflow.viewport + 1);
  await page.setViewportSize({ width: 1440, height: 1000 });

  stage = 'review-offline-draft';
  await selectDraft(second.draft_id);
  await actions().getByLabel('Draft action', { exact: true }).selectOption('submit');
  await actions().getByRole('checkbox').check();
  await press(actions().getByRole('button', { name: 'Send draft action', exact: true }));
  await expect(
    actions().getByRole('region', { name: 'Confirmed draft action', exact: true }),
  ).toContainText('in_review');
  await logout();
  await login('reviewer');
  const person = await page.evaluate(
    async () =>
      (await (await fetch('/session', { credentials: 'same-origin', cache: 'no-store' })).json())
        .principal_id,
  );
  assert.equal(person, expected.reviewer_principal_id);
  assert.notEqual(person, expected.author_principal_id);
  await press(caseRow());
  await selectDraft(second.draft_id);
  await actions().getByLabel('Draft action', { exact: true }).selectOption('accept');
  await actions().getByLabel('Review audience', { exact: true }).selectOption('customer');
  await actions().getByRole('checkbox').check();
  await press(actions().getByRole('button', { name: 'Send draft action', exact: true }));
  await expect(
    actions().getByRole('region', { name: 'Confirmed draft action', exact: true }),
  ).toContainText('accepted');
  assert.ok(accepted?.snapshot_id && accepted?.content_digest);
  await expect(actions()).toContainText(accepted.snapshot_id);
  await logout();
  await expect(panel()).toHaveCount(0);
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), pendingKey), null);
  assert.equal(
    await page.evaluate(async () => (await fetch('/session', { cache: 'no-store' })).status),
    401,
  );
  assert.equal(errors.length, 0);
  assert.equal(csp.length, 0);
  assert.equal(routeFailure, null);
  assert.ok(!(await storage()).includes(summary));
  const result = {
    passed: true,
    browser: browser.version(),
    actual_compiled_manual_authoring: true,
    lost_manual_save_replayed_same_request: true,
    preview_reads: previewReads,
    selection_attempts: selections.length,
    first_draft_id: first.draft_id,
    first_draft_digest: first.draft_digest,
    appended_draft_id: second.draft_id,
    appended_draft_digest: second.draft_digest,
    reviewer_principal_id: person,
    accepted_snapshot_id: accepted.snapshot_id,
    accepted_content_digest: accepted.content_digest,
    exact_occurrences_verified: 1,
    untouched_fields_preserved: true,
    private_manual_material_in_storage: false,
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
  if (currentPage)
    await currentPage
      .screenshot({ path: path.join(input.artifacts, 'browser-failure.png') })
      .catch(() => {});
  await fs.writeFile(
    path.join(input.artifacts, 'browser-failure.json'),
    JSON.stringify({
      passed: false,
      error_type: String(error?.name || 'Error').slice(0, 80),
      stage,
      failure_line: String(error?.message || '')
        .split('\n')[0]
        .replace(/https?:\/\/\S+/g, '[url]')
        .slice(0, 240),
      observed_status: observedStatus,
      preview_reads: previewReads,
      route_failure: routeFailure,
      mvp_ready: false,
    }) + '\n',
  );
  process.exitCode = 1;
} finally {
  await browser.close();
}
