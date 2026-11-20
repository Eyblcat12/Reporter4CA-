import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reportContextCodec as c } from './draft-protocol.js';
import {
  prepareReportCandidate,
  parseReportCandidateMetadata,
  parseReportCandidateReceipt,
  parseReportBindingDetail,
  verifiedCandidateExportAcknowledgement,
} from './report-candidate-protocol.js';
import {
  prepareReportExport,
  rebuildReportExport,
  parseReportExportPending,
  parseReportExportReceipt,
  reportExportRecoveryBindingPath,
  parseReportExportRecoveryBindingDetail,
} from './report-export-admission-protocol.js';

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const hashBytes = async (bytes) => createHash('sha256').update(bytes).digest('hex');
const hash = (value) => createHash('sha256').update(c.canonical(value)).digest('hex');
const numeric = (value) => c.numericToken(String(value), true);
const scope = {
  origin: 'https://reporter.example.invalid',
  workspace_id: id(1),
  principal_id: id(2),
  customer_id: id(3),
  case_id: id(4),
  snapshot_id: id(5),
  snapshot_content_digest: 'a'.repeat(64),
};
const wireScope = { workspace_id: id(1), customer_id: id(3), case_id: id(4) };
const identity = {
  kind: 'default',
  template_key: 'integrated-exact-full-v2',
  template_sha256: 'b'.repeat(64),
  pack_id: null,
  pack_version: null,
  renderer_version: 'integrated-exact-v2',
};
const payload = new TextEncoder().encode('export admission fixture bytes');

function fixture() {
  const snapshot = {
    snapshot_id: id(5),
    content_digest: scope.snapshot_content_digest,
    content: {
      ...wireScope,
      schema_version: '1.1',
      language: 'vi',
      claims: [{ id: 'claim' }],
      indicators: [],
      citations: [{ id: 'citation', asset_id: id(8), source_type: 'manual_import' }],
      narrative_variants: [{ variant_id: 'variant' }],
    },
  };
  const binding = {
    schema_version: '1.1',
    binding_id: id(6),
    workspace_id: id(1),
    customer_id: id(3),
    report_context_id: id(7),
    report_context_revision: numeric('9007199254740993'),
    snapshot_refs: [
      { snapshot_id: id(5), case_id: id(4), content_digest: scope.snapshot_content_digest },
    ],
    output_mode: 'integrated',
    audience: 'internal',
    report_type: 'full',
    asset_links: [
      {
        snapshot_id: id(5),
        asset_id: id(8),
        relation: 'confirmed_on',
        supporting_citation_ids: ['citation'],
        reviewer_id: id(9),
        association_decision_id: id(10),
      },
    ],
    selection: [
      {
        snapshot_id: id(5),
        selected_claim_ids: ['claim'],
        selected_indicator_ids: [],
        selected_citation_ids: ['citation'],
        narrative_variant_id: null,
        omissions: [{ kind: 'variant', id: 'variant', reason: 'Explicit omission' }],
      },
    ],
    include_case_appendix: false,
    template_identity: identity,
    renderer_contract_version: '1.1',
    language: 'vi',
    attribution_policy_refs: [{ policy_id: 'local', version: numeric(1) }],
    context_narratives: [],
    context_approval: null,
    binding_contract_version: 'integrated-exact-binding-v2',
    inventory_context_digest: 'c'.repeat(64),
    authority_digest: 'd'.repeat(64),
  };
  const row = {
    binding_id: id(6),
    report_context_id: id(7),
    revision_decimal: '1',
    report_context_revision_decimal: '9007199254740993',
    current_context_revision_decimal: '9007199254740993',
    binding_digest: hash(binding),
    recorded_status: 'proposed',
    snapshot_id: id(5),
    content_digest: scope.snapshot_content_digest,
    schema_version: '1.1',
    binding_contract_version: 'integrated-exact-binding-v2',
    report_type: 'full',
  };
  const detail = {
    contract_version: 'case-report-binding-detail-v1',
    scope: wireScope,
    header: row,
    binding,
  };
  const metadata = {
    artifact_id: id(11),
    requester_id: id(2),
    binding_id: id(6),
    binding_digest: row.binding_digest,
    report_context_id: id(7),
    context_revision: numeric('9007199254740993'),
    inventory_context_digest: binding.inventory_context_digest,
    authority_digest: binding.authority_digest,
    snapshot_id: id(5),
    snapshot_content_digest: scope.snapshot_content_digest,
    report_type: 'full',
    template_identity: identity,
    artifact_sha256: createHash('sha256').update(payload).digest('hex'),
    artifact_size_bytes: numeric(payload.length),
    manifest_digest: 'e'.repeat(64),
    render_request_digest: 'f'.repeat(64),
    projection_digest: '1'.repeat(64),
    candidate_only: true,
    release_certified: false,
    scope: wireScope,
    created_at: '2026-11-19T00:00:00Z',
    status: 'available',
    revision: numeric('9007199254740994'),
    cancel_generation: c.numericToken('0'),
    deletion_epoch: c.numericToken('0'),
    integrity_outcome: 'verified',
    expires_at: '2026-11-20T00:00:00Z',
  };
  return { snapshot, binding, row, detail, metadata };
}

function candidateHeaders(m) {
  return {
    'cache-control': 'private, no-store',
    'content-type': 'application/json',
    etag: `"integrated-exact-v2.${c.integer(m.revision, true)}.${m.artifact_sha256}"`,
  };
}
function acknowledgement(metadata, requestId) {
  const {
    requester_id: _r,
    created_at: _c,
    status: _s,
    revision,
    scope: _scope,
    cancel_generation: _g,
    deletion_epoch: _d,
    integrity_outcome: _i,
    expires_at: _e,
    ...pins
  } = metadata;
  return {
    ...pins,
    scope: wireScope,
    acknowledgement_id: id(14),
    principal_id: id(2),
    artifact_revision: revision,
    request_id: requestId,
    acknowledged_at: '2026-11-19T00:01:00Z',
    authorization_deadline: '2026-11-19T00:02:00Z',
    policy_epoch: numeric(2),
    contract_version: 'artifact.integrated_exact.preview_ack.v2',
    statement: 'acknowledge-exact-integrated-candidate-v2',
  };
}
async function ready() {
  const f = fixture();
  f.detail = await parseReportBindingDetail(c.canonical(f.detail), scope, f.row, f.snapshot);
  f.metadata = parseReportCandidateMetadata(
    c.canonical(f.metadata),
    scope,
    f.detail,
    candidateHeaders(f.metadata),
  );
  const ackCommand = await prepareReportCandidate(
    scope,
    { binding: f.detail, metadata: f.metadata },
    'ack',
    () => id(13),
    hashBytes,
  );
  f.acknowledgement = await parseReportCandidateReceipt(
    c.canonical(acknowledgement(fixture().metadata, id(13))),
    scope,
    { binding: f.detail, metadata: f.metadata },
    ackCommand.pending,
  );
  return f;
}
const use = {
  audience: 'internal',
  purpose: '  Preserve exact purpose  ',
  retry_of_export_id: null,
};
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());

it('requires a branded current ACK and emits closed, bodyless, lossless pending', async () => {
  const f = await ready();
  const target = { binding: f.detail, metadata: f.metadata, acknowledgement: f.acknowledgement };
  const result = await prepareReportExport(scope, target, use, () => id(15), hashBytes);
  expect(result.path).toBe(`/cases/${id(4)}/integrated-exact-artifacts/${id(11)}/export-requests`);
  expect(result.headers['X-Request-ID']).toBe(result.headers['Idempotency-Key']);
  expect(result.headers['If-Match']).toBe(
    `"integrated-exact-v2.9007199254740994.${f.metadata.artifact_sha256}"`,
  );
  expect(result.body).toContain('9007199254740994');
  expect(result.body).toContain('  Preserve exact purpose  ');
  expect(result.body).toContain('"release_certified":false');
  expect(result.pending.purpose_sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(result.pending)).not.toContain('Preserve exact purpose');
  expect(parseReportExportPending(JSON.stringify(result.pending), scope)).toEqual(result.pending);
  await expect(
    prepareReportExport(
      scope,
      { ...target, acknowledgement: { ...f.acknowledgement } },
      use,
      () => id(15),
      hashBytes,
    ),
  ).rejects.toThrow();
});

it('reconstructs the same command from bodyless pending and rejects changed scope or use', async () => {
  const f = await ready();
  const target = { binding: f.detail, metadata: f.metadata, acknowledgement: f.acknowledgement };
  const prepared = await prepareReportExport(scope, target, use, () => id(15), hashBytes);
  const replayTarget = { binding: f.detail, metadata: f.metadata, acknowledgement: null };
  const rebuilt = await rebuildReportExport(prepared.pending, scope, replayTarget, use, hashBytes);
  expect(rebuilt.body).toBe(prepared.body);
  expect((await rebuildReportExport(prepared.pending, scope, target, use, hashBytes)).body).toBe(
    prepared.body,
  );
  await expect(
    rebuildReportExport(
      prepared.pending,
      scope,
      { ...target, acknowledgement: Object.freeze({ ...f.acknowledgement }) },
      use,
      hashBytes,
    ),
  ).rejects.toThrow();
  await expect(
    rebuildReportExport(
      prepared.pending,
      scope,
      replayTarget,
      { ...use, purpose: 'changed' },
      hashBytes,
    ),
  ).rejects.toThrow();
  await expect(
    rebuildReportExport(
      prepared.pending,
      { ...scope, principal_id: id(20) },
      replayTarget,
      use,
      hashBytes,
    ),
  ).rejects.toThrow();
  await expect(
    rebuildReportExport(
      prepared.pending,
      scope,
      { binding: f.detail, metadata: { ...f.metadata }, acknowledgement: null },
      use,
      hashBytes,
    ),
  ).rejects.toThrow();
});

it('restores guarded binding detail by exact export pins and validates closed receipt pins', async () => {
  const f = await ready();
  const target = { binding: f.detail, metadata: f.metadata, acknowledgement: f.acknowledgement };
  const prepared = await prepareReportExport(scope, target, use, () => id(15), hashBytes);
  expect(reportExportRecoveryBindingPath(prepared.pending, scope)).toBe(
    `/cases/${id(4)}/reporting/report-bindings/${id(6)}?binding_digest=${f.row.binding_digest}`,
  );
  const restored = await parseReportExportRecoveryBindingDetail(
    c.canonical(fixture().detail),
    scope,
    prepared.pending,
    f.snapshot,
    hashBytes,
  );
  expect(restored.header.binding_id).toBe(id(6));
  for (const mutate of [
    (v) => {
      v.header.binding_id = id(99);
    },
    (v) => {
      v.binding.report_context_id = id(99);
    },
    (v) => {
      v.binding.template_identity.template_sha256 = '9'.repeat(64);
    },
  ]) {
    const bad = fixture().detail;
    mutate(bad);
    await expect(
      parseReportExportRecoveryBindingDetail(
        c.canonical(bad),
        scope,
        prepared.pending,
        f.snapshot,
        hashBytes,
      ),
    ).rejects.toThrow();
  }
  const m = fixture().metadata;
  const receipt = {
    contract_version: 'integrated-exact-export-admission-receipt-v2',
    export_id: id(16),
    envelope_digest: '2'.repeat(64),
    acknowledgement_id: id(14),
    artifact_id: id(11),
    artifact_revision: m.revision,
    artifact_sha256: m.artifact_sha256,
    report_type: 'full',
    render_request_digest: m.render_request_digest,
    projection_digest: m.projection_digest,
    authorization_deadline: '2026-11-19T00:02:00Z',
    candidate_only: true,
    release_certified: false,
  };
  const parsed = await parseReportExportReceipt(
    c.canonical(receipt),
    scope,
    target,
    prepared.pending,
    use,
    hashBytes,
  );
  expect(parsed.export_id).toBe(id(16));
  expect(parsed.artifact_revision_decimal).toBe('9007199254740994');
  receipt.release_certified = true;
  await expect(
    parseReportExportReceipt(c.canonical(receipt), scope, target, prepared.pending, use, hashBytes),
  ).rejects.toThrow();
});

it('keeps the public ACK pin helper self-contained for metadata ownership and availability', async () => {
  const f = await ready();
  expect(verifiedCandidateExportAcknowledgement(scope, f.metadata, f.acknowledgement)).toBe(id(14));
  expect(() =>
    verifiedCandidateExportAcknowledgement(
      { ...scope, snapshot_id: id(55) },
      f.metadata,
      f.acknowledgement,
    ),
  ).toThrow();
  const restricted = fixture();
  restricted.detail = f.detail;
  restricted.metadata.status = 'restricted';
  const restrictedMetadata = parseReportCandidateMetadata(
    c.canonical(restricted.metadata),
    scope,
    f.detail,
    candidateHeaders(restricted.metadata),
  );
  expect(() =>
    verifiedCandidateExportAcknowledgement(scope, restrictedMetadata, f.acknowledgement),
  ).toThrow();
});
