import { bytes, strictJSON, uuid } from './protocol.js';
import { reportContextCodec as c } from './draft-protocol.js';
import {
  parseReportBindingDetail,
  verifiedCandidateExportAcknowledgement,
  verifiedCandidateExportSource,
} from './report-candidate-protocol.js';

export const REPORT_EXPORT_STORAGE_KEY = 'report-export-pending-v1';
const pendingKeys = [
  'contract_version',
  'origin',
  'workspace_id',
  'principal_id',
  'customer_id',
  'case_id',
  'snapshot_id',
  'snapshot_content_digest',
  'binding_id',
  'binding_digest',
  'report_context_id',
  'context_revision_decimal',
  'inventory_context_digest',
  'authority_digest',
  'report_type',
  'template_identity_sha256',
  'artifact_id',
  'artifact_revision_decimal',
  'artifact_sha256',
  'artifact_size_bytes_decimal',
  'acknowledgement_id',
  'language',
  'audience',
  'purpose_sha256',
  'retry_of_export_id',
  'request_id',
  'body_sha256',
];
const receiptKeys = [
  'contract_version',
  'export_id',
  'envelope_digest',
  'acknowledgement_id',
  'artifact_id',
  'artifact_revision',
  'artifact_sha256',
  'report_type',
  'render_request_digest',
  'projection_digest',
  'authorization_deadline',
  'candidate_only',
  'release_certified',
];
const types = ['full', 'server_only', 'client_only'];
const views = Object.freeze({
  full: 'integrated-exact-full-v2',
  server_only: 'integrated-exact-server_only-v2',
  client_only: 'integrated-exact-client_only-v2',
});
const need = (value) => {
  if (!value) throw new Error('Invalid integrated export command or receipt.');
};
const digest = c.digest;
const int = (value, positive = true, maximum) => c.integer(value, positive, maximum);

function owner(scope, full = true) {
  need(
    scope &&
      typeof scope.origin === 'string' &&
      uuid(scope.workspace_id) &&
      uuid(scope.principal_id),
  );
  const parsed = new URL(scope.origin);
  need(
    parsed.origin === scope.origin &&
      !parsed.username &&
      !parsed.password &&
      (parsed.protocol === 'https:' ||
        (parsed.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))),
  );
  if (full)
    need(
      uuid(scope.customer_id) &&
        uuid(scope.case_id) &&
        uuid(scope.snapshot_id) &&
        digest(scope.snapshot_content_digest),
    );
  return Object.fromEntries(
    [
      'origin',
      'workspace_id',
      'principal_id',
      ...(full ? ['customer_id', 'case_id', 'snapshot_id', 'snapshot_content_digest'] : []),
    ].map((key) => [key, scope[key]]),
  );
}

function normalizePurpose(value) {
  need(typeof value === 'string' && c.scalar(value));
  const purpose = value.normalize('NFC');
  need(Array.from(purpose).length > 0 && Array.from(purpose).length <= 8000 && !!purpose.trim());
  return purpose;
}

function checkUse(use) {
  c.shape(use, ['audience', 'purpose', 'retry_of_export_id']);
  need(['internal', 'customer'].includes(use.audience));
  const purpose = normalizePurpose(use.purpose);
  need(use.retry_of_export_id === null || uuid(use.retry_of_export_id));
  return { audience: use.audience, purpose, retry_of_export_id: use.retry_of_export_id };
}

function checkedPending(value, scope) {
  const o = owner(scope, false);
  c.shape(value, pendingKeys);
  need(
    value.contract_version === REPORT_EXPORT_STORAGE_KEY &&
      ['origin', 'workspace_id', 'principal_id'].every((key) => value[key] === o[key]),
  );
  for (const key of [
    'customer_id',
    'case_id',
    'snapshot_id',
    'binding_id',
    'report_context_id',
    'artifact_id',
    'acknowledgement_id',
    'request_id',
  ])
    need(uuid(value[key]));
  for (const key of [
    'snapshot_content_digest',
    'binding_digest',
    'inventory_context_digest',
    'authority_digest',
    'template_identity_sha256',
    'artifact_sha256',
    'purpose_sha256',
    'body_sha256',
  ])
    need(digest(value[key]));
  need(
    c.decimal(value.context_revision_decimal, true) &&
      c.decimal(value.artifact_revision_decimal, true) &&
      c.decimal(value.artifact_size_bytes_decimal, true, String(25 * 1024 * 1024)) &&
      types.includes(value.report_type) &&
      ['vi', 'en'].includes(value.language) &&
      ['internal', 'customer'].includes(value.audience) &&
      (value.retry_of_export_id === null || uuid(value.retry_of_export_id)),
  );
  for (const key of ['customer_id', 'case_id', 'snapshot_id', 'snapshot_content_digest'])
    if (scope[key] !== undefined) need(value[key] === scope[key]);
  return c.display(value);
}

export function parseReportExportPending(raw, authScope) {
  return checkedPending(strictJSON(raw, 16384), authScope);
}

export function reportExportRecoveryBindingPath(pending, scope) {
  const p = checkedPending(pending, scope);
  need(p.case_id === scope.case_id && p.snapshot_id === scope.snapshot_id);
  return `/cases/${p.case_id}/reporting/report-bindings/${p.binding_id}?binding_digest=${p.binding_digest}`;
}

export async function parseReportExportRecoveryBindingDetail(
  raw,
  scope,
  pending,
  snapshot,
  hashBytes = c.sha256,
) {
  const p = checkedPending(pending, scope);
  need(p.case_id === scope.case_id && p.snapshot_id === scope.snapshot_id);
  const decoded = c.raw(raw);
  c.shape(decoded, ['contract_version', 'scope', 'header', 'binding']);
  const header = decoded.header;
  need(header && header.binding_id === p.binding_id && header.binding_digest === p.binding_digest);
  const detail = await parseReportBindingDetail(raw, scope, header, snapshot);
  const binding = detail.binding;
  need(
    binding.report_context_id === p.report_context_id &&
      binding.report_context_revision === p.context_revision_decimal &&
      binding.inventory_context_digest === p.inventory_context_digest &&
      binding.authority_digest === p.authority_digest &&
      binding.report_type === p.report_type &&
      binding.language === p.language &&
      (await hashBytes(new TextEncoder().encode(c.canonical(binding.template_identity)))) ===
        p.template_identity_sha256,
  );
  return detail;
}

async function command(scope, target, use, requestId, hashBytes, expectedPending = null) {
  const o = owner(scope);
  c.shape(target, ['binding', 'metadata', 'acknowledgement']);
  const selected = checkUse(use);
  const sourceText = verifiedCandidateExportSource(scope, target.binding, target.metadata);
  const source = c.raw(sourceText);
  c.shape(source, ['metadata', 'language']);
  const m = source.metadata;
  const language = source.language;
  need(language === target.binding.binding.language && types.includes(m.report_type));
  const acknowledgementId =
    expectedPending && (target.acknowledgement === null || target.acknowledgement === undefined)
      ? expectedPending.acknowledgement_id
      : verifiedCandidateExportAcknowledgement(scope, target.metadata, target.acknowledgement);
  if (expectedPending) need(acknowledgementId === expectedPending.acknowledgement_id);
  need(uuid(requestId));

  const templateIdentity = m.template_identity;
  need(templateIdentity.template_key === views[m.report_type]);
  const pins = {
    contract_version: 'integrated-exact-export-pins-v2',
    scope: { workspace_id: o.workspace_id, customer_id: o.customer_id, case_id: o.case_id },
    acknowledgement_id: acknowledgementId,
    acknowledgement_contract: 'artifact.integrated_exact.preview_ack.v2',
    artifact_id: m.artifact_id,
    artifact_revision: c.numericToken(int(m.revision, true), true),
    artifact_sha256: m.artifact_sha256,
    artifact_size_bytes: c.numericToken(int(m.artifact_size_bytes, true), true),
    manifest_digest: m.manifest_digest,
    binding_id: m.binding_id,
    binding_digest: m.binding_digest,
    report_context_id: m.report_context_id,
    context_revision: c.numericToken(int(m.context_revision, true), true),
    inventory_context_digest: m.inventory_context_digest,
    authority_digest: m.authority_digest,
    snapshot_id: m.snapshot_id,
    snapshot_content_digest: m.snapshot_content_digest,
    template_identity: templateIdentity,
    report_type: m.report_type,
    render_request_digest: m.render_request_digest,
    projection_digest: m.projection_digest,
    mode: 'integrated',
    render_mode: 'native',
    language,
    candidate_only: true,
    release_certified: false,
  };
  const bodyValue = {
    contract_version: 'integrated-exact-export-command-v2',
    pins,
    audience: selected.audience,
    purpose: selected.purpose,
    statement: 'export-exact-acknowledged-integrated-v2',
    retry_of_export_id: selected.retry_of_export_id,
  };
  const body = c.canonical(bodyValue);
  need(bytes(body) <= 65536);
  const purposeSha256 = await hashBytes(
    new TextEncoder().encode(
      c.canonical({
        contract_version: 'integrated-exact-export-purpose-v2',
        purpose: selected.purpose,
      }),
    ),
  );
  const pendingValue = {
    contract_version: REPORT_EXPORT_STORAGE_KEY,
    ...o,
    binding_id: m.binding_id,
    binding_digest: m.binding_digest,
    report_context_id: m.report_context_id,
    context_revision_decimal: int(m.context_revision, true),
    inventory_context_digest: m.inventory_context_digest,
    authority_digest: m.authority_digest,
    report_type: m.report_type,
    template_identity_sha256: await hashBytes(
      new TextEncoder().encode(c.canonical(templateIdentity)),
    ),
    artifact_id: m.artifact_id,
    artifact_revision_decimal: int(m.revision, true),
    artifact_sha256: m.artifact_sha256,
    artifact_size_bytes_decimal: int(m.artifact_size_bytes, true, String(25 * 1024 * 1024)),
    acknowledgement_id: acknowledgementId,
    language,
    audience: selected.audience,
    purpose_sha256: purposeSha256,
    retry_of_export_id: selected.retry_of_export_id,
    request_id: requestId,
    body_sha256: await hashBytes(new TextEncoder().encode(body)),
  };
  const pending = checkedPending(pendingValue, o);
  if (expectedPending) {
    need(c.canonical(pending) === c.canonical(expectedPending));
  }
  const etag = `"integrated-exact-v2.${int(m.revision, true)}.${m.artifact_sha256}"`;
  return Object.freeze({
    pending,
    body,
    path: `/cases/${o.case_id}/integrated-exact-artifacts/${m.artifact_id}/export-requests`,
    headers: Object.freeze({
      'Content-Type': 'application/json',
      'X-Request-ID': requestId,
      'Idempotency-Key': requestId,
      'If-Match': etag,
    }),
  });
}

export async function prepareReportExport(scope, target, use, randomUUID, hashBytes = c.sha256) {
  const requestId = randomUUID();
  need(uuid(requestId));
  return command(scope, target, use, requestId, hashBytes);
}

export async function rebuildReportExport(pending, scope, target, use, hashBytes = c.sha256) {
  const checked = checkedPending(pending, scope);
  return command(scope, target, use, checked.request_id, hashBytes, checked);
}

export async function parseReportExportReceipt(
  raw,
  scope,
  target,
  pending,
  use,
  hashBytes = c.sha256,
) {
  const checked = checkedPending(pending, scope);
  await rebuildReportExport(checked, scope, target, use, hashBytes);
  const metadata = c.raw(
    verifiedCandidateExportSource(scope, target.binding, target.metadata),
  ).metadata;
  const value = c.raw(raw);
  c.shape(value, receiptKeys);
  need(
    value.contract_version === 'integrated-exact-export-admission-receipt-v2' &&
      uuid(value.export_id) &&
      digest(value.envelope_digest) &&
      value.acknowledgement_id === checked.acknowledgement_id &&
      value.artifact_id === checked.artifact_id &&
      int(value.artifact_revision) === checked.artifact_revision_decimal &&
      value.artifact_sha256 === checked.artifact_sha256 &&
      value.report_type === checked.report_type &&
      value.render_request_digest === metadata.render_request_digest &&
      value.projection_digest === metadata.projection_digest &&
      c.utc(value.authorization_deadline) &&
      value.candidate_only === true &&
      value.release_certified === false,
  );
  return Object.freeze({
    ...c.display(value),
    artifact_revision_decimal: int(value.artifact_revision),
  });
}
