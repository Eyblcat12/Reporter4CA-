import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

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
  const manualCommands = [],
    manualReceipts = [];
  const inertCanary = 'SYNTHETIC_BROWSER_MANUAL_BYTES_CANARY';
  const inertBytes = Buffer.from(
    `Synthetic inert browser evidence bytes\r\n${inertCanary} e\u0301\r\n`,
    'utf8',
  );
  const inertSha256 = createHash('sha256').update(inertBytes).digest('hex');
  const inertFile = {
    name: 'owned-inert-browser-evidence.txt',
    mimeType: 'application/octet-stream',
    buffer: inertBytes,
  };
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
    const manualMatch = /^\/cases\/[0-9a-f-]{36}\/evidence\/manual-imports-v2$/.test(url.pathname);
    if (
      (url.pathname === '/cases' || subjectMatch || manualMatch) &&
      route.request().method() === 'POST'
    ) {
      const request = route.request();
      const attempts = manualMatch
        ? manualCommands
        : subjectMatch
          ? subjectCommands[subjectMatch[1]]
          : commands;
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
      assert.equal(response.status(), manualMatch ? 200 : 201);
      if (!subjectMatch && !manualMatch) caseReceipt = await response.json();
      if (manualMatch) {
        const receipt = await response.json();
        assert.equal(receipt.availability, 'available');
        assert.equal(receipt.artifact_sha256, inertSha256);
        manualReceipts.push(receipt);
      }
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
  // Choose the known synthetic source through the compiled UI. All observed
  // terms and source permission remain server-owned; the browser declares only
  // this fixture's manual source claims and explicit human applicability.
  assert.ok(caseReceipt.sources.length > 0);
  const policyId = caseReceipt.sources[0].policy_id;
  const observedTermsResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.origin === base.origin &&
      url.pathname === `/cases/${caseReceipt.case_id}/evidence/manual-bases` &&
      response.request().method() === 'GET' &&
      response.status() === 200
    );
  });
  await page.getByRole('button', { name: 'Refresh source terms', exact: true }).click();
  const observedTerms = await (await observedTermsResponse).json();
  const chosenTerms = observedTerms.items.find((item) => item.policy_id === policyId);
  assert.ok(chosenTerms?.controls);
  const expectedPins = {
    policy_id: chosenTerms.policy_id,
    policy_version_decimal: chosenTerms.policy_version_decimal,
    policy_digest: chosenTerms.policy_digest,
    controls_id: chosenTerms.controls.controls_id,
    controls_version_decimal: chosenTerms.controls.version_decimal,
    controls_digest: chosenTerms.controls.body_digest,
  };
  const basisChoice = page.getByRole('radio', {
    name: `${policyId} · version ${chosenTerms.policy_version_decimal}`,
    exact: true,
  });
  await basisChoice.waitFor({ state: 'visible' });
  assert.equal(await basisChoice.isChecked(), false);
  await page.getByText(`Full terms for ${policyId}`, { exact: true }).click();
  const fullTerms = page
    .locator('details')
    .filter({ has: page.getByText(`Full terms for ${policyId}`, { exact: true }) });
  for (const value of Object.values(expectedPins))
    assert.ok((await fullTerms.innerText()).includes(value));
  assert.equal(
    await fullTerms.getByRole('region', { name: 'Raw retention terms', exact: true }).isVisible(),
    true,
  );
  assert.equal(
    await fullTerms
      .getByRole('region', { name: 'Derived retention terms', exact: true })
      .isVisible(),
    true,
  );
  await basisChoice.focus();
  await basisChoice.press('Space');
  assert.equal(await basisChoice.isChecked(), true);
  const applicability = page.getByRole('checkbox', {
    name: 'I have reviewed the selected terms and confirm this basis applies to my declared manual source.',
    exact: true,
  });
  assert.equal(await applicability.isChecked(), false);
  assert.equal(await page.getByLabel('File media type', { exact: true }).inputValue(), '');
  const expectedMetadata = {
    source_name: 'Synthetic retained browser evidence',
    origin: 'analyst_file',
    import_label: 'Owned benign qualification fixture',
    original_source_name: 'Synthetic offline text export',
    subject_sha256: 'b'.repeat(64),
    attribution: 'Synthetic analyst source declaration',
  };
  await page.getByLabel('Source name', { exact: true }).fill(expectedMetadata.source_name);
  await page.getByLabel('Manual origin', { exact: true }).selectOption(expectedMetadata.origin);
  await page.getByLabel('Import label', { exact: true }).fill(expectedMetadata.import_label);
  await page
    .getByLabel('Original source name (optional)', { exact: true })
    .fill(expectedMetadata.original_source_name);
  await page
    .getByLabel('Asserted subject SHA-256 (optional)', { exact: true })
    .fill(expectedMetadata.subject_sha256);
  await page
    .getByLabel('Attribution (optional)', { exact: true })
    .fill(expectedMetadata.attribution);
  await page.getByLabel('File media type', { exact: true }).selectOption('text/plain');
  await page.getByLabel('Inert source file', { exact: true }).setInputFiles(inertFile);
  assert.equal(manualCommands.length, 0);
  assert.equal(
    await page.getByRole('button', { name: 'Import manual evidence', exact: true }).isDisabled(),
    true,
  );
  await applicability.focus();
  await applicability.press('Space');
  await page.getByRole('button', { name: 'Import manual evidence', exact: true }).click();
  await page
    .getByText(
      'Confirmation is uncertain. Reselect the exact original file and explicitly retry the saved intent.',
      { exact: true },
    )
    .waitFor();
  assert.equal(manualCommands.length, 1);
  assert.equal(manualReceipts.length, 1);
  const originalManualCommand = JSON.parse(manualCommands[0].body);
  assert.deepEqual(Object.keys(originalManualCommand).sort(), [
    'basis',
    'body_base64',
    'contract_version',
    'media_type',
    'metadata',
  ]);
  assert.equal(originalManualCommand.contract_version, 'manual-evidence-capture-v2');
  assert.equal(originalManualCommand.media_type, 'text/plain');
  assert.deepEqual(originalManualCommand.metadata, expectedMetadata);
  assert.deepEqual(originalManualCommand.basis, expectedPins);
  assert.deepEqual(Buffer.from(originalManualCommand.body_base64, 'base64'), inertBytes);
  const savedManualRaw = await page.evaluate(() =>
    sessionStorage.getItem('report-manual-evidence-pending-v1'),
  );
  assert.equal(typeof savedManualRaw, 'string');
  const savedManual = JSON.parse(savedManualRaw);
  assert.equal(savedManual.case_id, caseReceipt.case_id);
  assert.equal(savedManual.artifact_sha256, inertSha256);
  assert.equal(savedManual.artifact_size_bytes_decimal, String(inertBytes.byteLength));
  assert.equal(savedManual.request_id, manualCommands[0].id);
  assert.equal(savedManual.idempotency_key, manualCommands[0].key);
  assert.deepEqual(JSON.parse(savedManual.command), {
    contract_version: 'manual-evidence-capture-v2',
    metadata: expectedMetadata,
    basis: expectedPins,
    media_type: 'text/plain',
  });
  assert.equal(savedManualRaw.includes('body_base64'), false);
  assert.equal(savedManualRaw.includes(inertCanary), false);
  assert.equal(savedManualRaw.includes(inertBytes.toString('base64')), false);
  assert.equal(await page.evaluate(() => sessionStorage.length), 1);
  await page.reload({ waitUntil: 'networkidle' });
  const manualRecovery = page.getByRole('region', {
    name: 'Manual import awaiting confirmation',
    exact: true,
  });
  await manualRecovery.waitFor({ state: 'visible' });
  for (const value of [caseReceipt.case_id, inertSha256, ...Object.values(expectedPins)])
    assert.ok((await manualRecovery.innerText()).includes(value));
  const replayFile = page.getByLabel('Reselect original file', { exact: true });
  const replayManual = page.getByRole('button', {
    name: 'Replay saved manual import',
    exact: true,
  });
  assert.equal(await replayFile.inputValue(), '');
  assert.equal(await replayManual.isDisabled(), true);
  assert.equal(
    await page.getByRole('region', { name: 'Current source terms', exact: true }).count(),
    0,
  );
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-manual-evidence-pending-v1')),
    savedManualRaw,
  );
  await listedCase.click();
  await page.getByText('Case selected.', { exact: true }).waitFor();
  assert.equal(await replayFile.inputValue(), '');
  assert.equal(await replayManual.isDisabled(), true);
  // A same-sized, different inert file is refused before any network mutation.
  const wrongBytes = Buffer.from(inertBytes);
  wrongBytes[0] ^= 1;
  await replayFile.setInputFiles({
    ...inertFile,
    name: 'wrong-inert-source.txt',
    buffer: wrongBytes,
  });
  await replayManual.click();
  await page
    .getByText('Select the exact original file: its SHA-256 and byte size must match.', {
      exact: true,
    })
    .waitFor();
  assert.equal(manualCommands.length, 1);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-manual-evidence-pending-v1')),
    savedManualRaw,
  );
  assert.equal(await replayFile.inputValue(), '');
  await replayFile.setInputFiles(inertFile);
  await replayManual.click();
  await page.getByText('Evidence import confirmed by the server.', { exact: true }).waitFor();
  assert.equal(manualCommands.length, 2);
  assert.deepEqual(manualCommands[0], manualCommands[1]);
  assert.equal(manualReceipts.length, 2);
  assert.deepEqual(manualReceipts[0], manualReceipts[1]);
  const inertCapture = manualReceipts[1];
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-manual-evidence-pending-v1')),
    null,
  );
  assert.equal(
    await page
      .getByRole('region', { name: 'Manual import awaiting confirmation', exact: true })
      .count(),
    0,
  );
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
  await metadata.getByText('Manual import', { exact: true }).waitFor();
  await metadata.getByText('Analyst file', { exact: true }).waitFor();
  assert.equal((await page.locator('body').innerText()).includes(inertCanary), false);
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
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem('report-manual-evidence-pending-v1')),
    null,
  );
  assert.equal(
    await page.getByRole('region', { name: 'Manual evidence import', exact: true }).count(),
    0,
  );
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
    actual_inert_manual_ui_capture: true,
    explicit_reviewed_source_terms_choice: true,
    manual_applicability_keyboard_confirmed: true,
    manual_lost_ack_replayed_same_frozen_command: true,
    manual_post_attempts: manualCommands.length,
    manual_file_reselected_after_reload: true,
    manual_wrong_file_refused_without_post: true,
    manual_recovery_storage_bodyless: true,
    manual_capture_identity_count: new Set(manualReceipts.map((receipt) => receipt.evidence_id))
      .size,
    manual_capture_identity_and_expiry_preserved: true,
    refreshed_custody_metadata_selected: true,
    no_evidence_session_storage: true,
    evidence_keyboard_selection: true,
    narrow_viewport_document_overflow: false,
    logout_session_status: sessionStatus,
    signed_callback_workspace_navigation: true,
    logout_cleared_visible_case: true,
    logout_cleared_manual_recovery_and_panel: true,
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
