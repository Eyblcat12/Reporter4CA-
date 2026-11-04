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
    commands = [],
    allCsp = [];
  const subjectCommands = { samples: [], 'analysis-units': [] };
  let sampleId, unitId, caseReceipt;
  page.on('pageerror', (error) => errors.push(error.message));
  await page.exposeFunction('__reportWorkspaceCsp', (directive) => allCsp.push(directive));
  await page.addInitScript(() => {
    window.__workspaceCsp = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__workspaceCsp.push(event.effectiveDirective);
      window.__reportWorkspaceCsp(event.effectiveDirective);
    });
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
    const subjectMatch = /^\/cases\/[0-9a-f-]{36}\/(samples|analysis-units)$/.exec(url.pathname);
    if ((url.pathname === '/cases' || subjectMatch) && route.request().method() === 'POST') {
      const request = route.request();
      const attempts = subjectMatch ? subjectCommands[subjectMatch[1]] : commands;
      attempts.push({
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
      if (!subjectMatch) caseReceipt = await response.json();
      if (subjectMatch) {
        const receipt = await response.json();
        if (subjectMatch[1] === 'samples') {
          assert.equal(receipt.identity_status, 'user_asserted');
          sampleId = receipt.sample_id;
        } else {
          assert.equal(receipt.primary_sample_id, sampleId);
          unitId = receipt.analysis_unit_id;
        }
      }
      if (attempts.length === 1) await route.abort('failed');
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
  await page.getByLabel('SHA-256', { exact: true }).fill('b'.repeat(64));
  await page.getByLabel('Size in bytes (optional)', { exact: true }).fill('1234');
  await page
    .getByLabel('Sample name (optional)', { exact: true })
    .fill('Synthetic browser specimen');
  await page.getByRole('button', { name: 'Register sample', exact: true }).click();
  await page.getByRole('button', { name: 'Replay saved subject command', exact: true }).click();
  await page
    .getByRole('region', { name: 'Selected sample', exact: true })
    .getByText(sampleId, { exact: true })
    .waitFor();
  assert.equal(subjectCommands.samples.length, 2);
  assert.deepEqual(subjectCommands.samples[0], subjectCommands.samples[1]);
  assert.equal(subjectCommands['analysis-units'].length, 0);
  await page.getByRole('button', { name: 'Create analysis unit', exact: true }).click();
  await page.getByRole('button', { name: 'Replay saved subject command', exact: true }).click();
  await page
    .getByRole('region', { name: 'Selected analysis unit', exact: true })
    .getByText(unitId, { exact: true })
    .waitFor();
  assert.equal(subjectCommands['analysis-units'].length, 2);
  assert.deepEqual(subjectCommands['analysis-units'][0], subjectCommands['analysis-units'][1]);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-subject-pending-v1')),
    null,
  );
  // Explicit qualification fixture capture: this known synthetic source policy is
  // not an operator source-choice UI and grants nothing for a real source.
  assert.ok(caseReceipt.sources.length > 0);
  const inertCapture = await page.evaluate(
    async ({ caseId, policyId }) => {
      const csrf = document.cookie
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('__Host-analysis_csrf='))
        ?.split('=')[1];
      if (!csrf) throw new Error('Missing synthetic fixture CSRF');
      const response = await fetch(`/cases/${caseId}/evidence/manual-imports`, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Request-ID': crypto.randomUUID(),
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          metadata: {
            source_name: 'Synthetic retained browser evidence',
            origin: 'analyst_file',
            import_label: 'Owned benign qualification fixture',
            original_source_name: null,
            subject_sha256: null,
            rights_policy_ref: { policy_id: policyId, version: 1 },
            attribution: null,
          },
          media_type: 'text/plain',
          body_base64: btoa('Synthetic inert browser evidence bytes'),
        }),
      });
      if (response.status !== 200) throw new Error('Synthetic fixture capture failed');
      return await response.json();
    },
    { caseId: caseReceipt.case_id, policyId: caseReceipt.sources[0].policy_id },
  );
  assert.equal(inertCapture.availability, 'available');
  await page.getByRole('button', { name: 'Refresh evidence', exact: true }).click();
  await page
    .getByRole('button', {
      name: new RegExp(`^Inspect evidence metadata ${inertCapture.evidence_id}:`),
    })
    .click();
  await page
    .getByRole('region', { name: 'Recorded evidence metadata', exact: true })
    .getByText(inertCapture.artifact_sha256, { exact: true })
    .waitFor();
  // A fresh controller must discover persisted subjects and evidence from scoped GET pages.

  await page.reload({ waitUntil: 'networkidle' });
  await listedCase.click();
  await page.getByRole('button', { name: `Select sample ${sampleId}`, exact: true }).click();
  await page.getByRole('button', { name: `Select analysis unit ${unitId}`, exact: true }).click();
  const selectedUnit = page.getByRole('region', { name: 'Selected analysis unit', exact: true });
  await selectedUnit.getByText(unitId, { exact: true }).waitFor();
  await selectedUnit.getByText('Synthetic browser specimen', { exact: true }).waitFor();
  assert.equal(
    await selectedUnit.getByText('Confirmed by server receipt', { exact: true }).count(),
    0,
  );
  const evidence = page.getByRole('region', { name: 'Case evidence', exact: true });
  await evidence
    .getByRole('button', {
      name: new RegExp(`^Inspect evidence metadata ${inertCapture.evidence_id}:`),
    })
    .click();
  const metadata = page.getByRole('region', { name: 'Recorded evidence metadata', exact: true });
  await metadata.getByText(inertCapture.artifact_sha256, { exact: true }).waitFor();
  await metadata.getByText('Synthetic retained browser evidence', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await page.screenshot({
    path: path.join(input.artifacts, 'workspace-light.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Dark theme', exact: true }).click();
  await page.screenshot({ path: path.join(input.artifacts, 'workspace-dark.png'), fullPage: true });
  assert.deepEqual(await page.evaluate(() => window.__workspaceCsp), []);
  assert.deepEqual(errors, []);
  await page.setViewportSize({ width: 390, height: 844 });
  const inspectEvidence = evidence.getByRole('button', {
    name: new RegExp(`^Inspect evidence metadata ${inertCapture.evidence_id}:`),
  });
  await inspectEvidence.focus();
  assert.equal(await inspectEvidence.evaluate((node) => node === document.activeElement), true);
  await inspectEvidence.press('Enter');
  await metadata.getByText(inertCapture.artifact_sha256, { exact: true }).waitFor();
  await metadata.scrollIntoViewIfNeeded();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
    true,
  );
  await page.screenshot({ path: path.join(input.artifacts, 'workspace-evidence-narrow.png') });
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
  assert.equal(await page.getByRole('region', { name: 'Case subjects', exact: true }).count(), 0);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-subject-pending-v1')),
    null,
  );
  assert.equal(await page.getByRole('region', { name: 'Case evidence', exact: true }).count(), 0);
  const finalCsp = await page.evaluate(() => window.__workspaceCsp);
  assert.deepEqual(finalCsp, []);
  assert.deepEqual(allCsp, []);
  assert.deepEqual(errors, []);
  result = {
    passed: true,
    browser: await browser.version(),
    lost_acknowledgment_replayed_same_command: true,
    post_attempts: commands.length,
    js_errors: errors.length,
    csp_violations: allCsp.length,
    csp_scope: 'all_observed_documents_in_journey',
    listed_case_selected: true,
    sample_and_unit_lost_ack_replayed_same_command: true,
    sample_post_attempts: subjectCommands.samples.length,
    unit_post_attempts: subjectCommands['analysis-units'].length,
    explicit_unit_creation_only: true,
    refreshed_subject_pages_selected: true,
    actual_inert_fixture_capture: true,
    refreshed_custody_metadata_selected: true,
    no_evidence_session_storage: true,
    evidence_keyboard_selection: true,
    narrow_viewport_document_overflow: false,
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
