import { createHash, webcrypto } from 'node:crypto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { reportContextCodec as c } from './draft-protocol.js';
import {
  reportBindingDetailPath,
  parseReportBindingDetail,
  prepareReportCandidate,
  rebuildReportCandidate,
  parseReportCandidatePending,
  parseReportCandidateReceipt,
  parseReportCandidateMetadata,
  candidateMetadataPath,
  parseCandidateChunk,
  assembleCandidateChunks,
} from './report-candidate-protocol.js';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const hashBytes = async (b) => createHash('sha256').update(b).digest('hex');
const hash = (v) => createHash('sha256').update(c.canonical(v)).digest('hex');
const n = (x) => c.numericToken(String(x), true),
  zero = () => c.numericToken('0');
const scope = {
  origin: 'https://reporter.example.invalid',
  workspace_id: id(1),
  principal_id: id(2),
  customer_id: id(3),
  case_id: id(4),
  snapshot_id: id(5),
  snapshot_content_digest: 'a'.repeat(64),
};
const wire = { workspace_id: id(1), customer_id: id(3), case_id: id(4) };
const template = {
  kind: 'default',
  template_key: 'integrated-exact-full-v2',
  template_sha256: 'b'.repeat(64),
  pack_id: null,
  pack_version: null,
  renderer_version: 'integrated-exact-v2',
};
const clone = (x) => c.raw(c.canonical(x));
function fixture() {
  const snapshot = {
    snapshot_id: id(5),
    content_digest: scope.snapshot_content_digest,
    content: {
      ...wire,
      schema_version: '1.1',
      language: 'vi',
      claims: [{ id: 'c1' }],
      indicators: [],
      citations: [{ id: 'e1', asset_id: id(8), source_type: 'manual_import' }],
      narrative_variants: [{ variant_id: 'v1' }],
    },
  };
  const binding = {
    schema_version: '1.1',
    binding_id: id(6),
    workspace_id: id(1),
    customer_id: id(3),
    report_context_id: id(7),
    report_context_revision: n('9007199254740993'),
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
        supporting_citation_ids: ['e1'],
        reviewer_id: id(9),
        association_decision_id: id(10),
      },
    ],
    selection: [
      {
        snapshot_id: id(5),
        selected_claim_ids: ['c1'],
        selected_indicator_ids: [],
        selected_citation_ids: ['e1'],
        narrative_variant_id: null,
        omissions: [{ kind: 'variant', id: 'v1', reason: 'Explicit omission' }],
      },
    ],
    include_case_appendix: false,
    template_identity: { ...template },
    renderer_contract_version: '1.1',
    language: 'vi',
    attribution_policy_refs: [{ policy_id: 'local', version: n(1) }],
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
  return {
    snapshot,
    row,
    detail: {
      contract_version: 'case-report-binding-detail-v1',
      scope: { ...wire },
      header: row,
      binding,
    },
  };
}
const payload = Uint8Array.from(new TextEncoder().encode('inert candidate test bytes'));
function metadata(f) {
  return {
    artifact_id: id(11),
    requester_id: id(2),
    binding_id: id(6),
    binding_digest: f.row.binding_digest,
    report_context_id: id(7),
    context_revision: n('9007199254740993'),
    inventory_context_digest: 'c'.repeat(64),
    authority_digest: 'd'.repeat(64),
    snapshot_id: id(5),
    snapshot_content_digest: scope.snapshot_content_digest,
    report_type: 'full',
    template_identity: { ...template },
    artifact_sha256: createHash('sha256').update(payload).digest('hex'),
    artifact_size_bytes: n(payload.length),
    manifest_digest: 'e'.repeat(64),
    render_request_digest: 'f'.repeat(64),
    projection_digest: '1'.repeat(64),
    candidate_only: true,
    release_certified: false,
    scope: { ...wire },
    created_at: '2026-11-19T00:00:00Z',
    status: 'available',
    revision: n('9007199254740994'),
    cancel_generation: zero(),
    deletion_epoch: zero(),
    integrity_outcome: 'verified',
    expires_at: '2026-11-20T00:00:00Z',
  };
}
function headers(m, type = 'application/json') {
  return {
    'cache-control': 'private, no-store',
    'content-type': type,
    etag: `"integrated-exact-v2.${c.integer(m.revision, true)}.${m.artifact_sha256}"`,
  };
}
async function ready() {
  const f = fixture(),
    d = await parseReportBindingDetail(c.canonical(f.detail), scope, f.row, f.snapshot),
    m = metadata(f);
  return { ...f, d, m, parsed: parseReportCandidateMetadata(c.canonical(m), scope, d, headers(m)) };
}
function ack(m, request) {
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
  } = m;
  return {
    ...pins,
    scope: { ...wire },
    acknowledgement_id: id(14),
    principal_id: id(2),
    artifact_revision: revision,
    request_id: request,
    acknowledged_at: '2026-11-19T00:01:00Z',
    authorization_deadline: '2026-11-19T00:02:00Z',
    policy_epoch: n(2),
    contract_version: 'artifact.integrated_exact.preview_ack.v2',
    statement: 'acknowledge-exact-integrated-candidate-v2',
  };
}
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());
it('validates exact closed binding digest and preserves large numeric revision', async () => {
  const f = fixture();
  const d = await parseReportBindingDetail(c.canonical(f.detail), scope, f.row, f.snapshot);
  expect(d.binding.report_context_revision).toBe('9007199254740993');
  expect(reportBindingDetailPath(scope, f.row)).toContain(
    `?binding_digest=${f.row.binding_digest}`,
  );
  for (const change of [
    (v) => v.binding.selection[0].selected_claim_ids.push('extra'),
    (v) => (v.binding.asset_links[0].supporting_citation_ids = []),
    (v) => (v.binding.template_identity.template_key = 'integrated-exact-client_only-v2'),
    (v) => (v.binding.context_approval = {}),
    (v) => (v.binding.include_case_appendix = true),
    (v) => (v.extra = true),
    (v) => (v.binding.authority_digest = '0'.repeat(64)),
  ]) {
    const v = clone(f.detail);
    change(v);
    await expect(
      parseReportBindingDetail(c.canonical(v), scope, f.row, f.snapshot),
    ).rejects.toThrow();
  }
});
it('rejects legacy, mixed-scope, extra body fields and wrong approved snapshot', async () => {
  const f = fixture();
  for (const change of [
    (v) => (v.binding.schema_version = '1.0'),
    (v) => (v.scope.case_id = id(99)),
    (v) => (v.header.binding_digest = '0'.repeat(64)),
    (v) => (v.binding.extra = true),
    (v) => v.binding.asset_links.push(v.binding.asset_links[0]),
  ]) {
    const v = clone(f.detail);
    change(v);
    await expect(
      parseReportBindingDetail(c.canonical(v), scope, f.row, f.snapshot),
    ).rejects.toThrow();
  }
  await expect(
    parseReportBindingDetail(c.canonical(f.detail), scope, f.row, {
      ...f.snapshot,
      content_digest: '0'.repeat(64),
    }),
  ).rejects.toThrow();
});
it('checks all lifecycle identity and scope pins, headers, numeric types and flags', async () => {
  const f = await ready();
  expect(f.parsed.revision_decimal).toBe('9007199254740994');
  expect(f.parsed.artifact_size_bytes).toBe(payload.length);
  expect(candidateMetadataPath(scope, id(11))).toContain(id(11));
  for (const change of [
    (v) => (v.requester_id = id(99)),
    (v) => (v.scope.case_id = id(99)),
    (v) => (v.revision = '1'),
    (v) => (v.release_certified = 0),
    (v) => (v.context_revision = n(1)),
    (v) => (v.template_identity.template_sha256 = '0'.repeat(64)),
    (v) => (v.artifact_size_bytes = n(25 * 1024 * 1024 + 1)),
    (v) => (v.extra = true),
    (v) => (v.created_at = 'bad'),
    (v) => (v.status = 'ready'),
  ]) {
    const v = clone(f.m);
    change(v);
    expect(() => parseReportCandidateMetadata(c.canonical(v), scope, f.d, headers(f.m))).toThrow();
  }
  for (const delta of [
    { 'cache-control': 'private' },
    { etag: 'weak' },
    { 'content-type': 'text/html' },
  ])
    expect(() =>
      parseReportCandidateMetadata(c.canonical(f.m), scope, f.d, { ...headers(f.m), ...delta }),
    ).toThrow();
});
it('creates equal request keys and reconstructs exact register body from bodyless pending', async () => {
  const f = await ready(),
    target = { binding: f.d, metadata: null };
  const r = await prepareReportCandidate(scope, target, 'register', () => id(13), hashBytes);
  expect(r.headers['Idempotency-Key']).toBe(id(13));
  expect(c.raw(r.body).request_id).toBe(id(13));
  expect(await rebuildReportCandidate(r.pending, scope, target, hashBytes)).toEqual(r);
  expect(JSON.stringify(r.pending)).not.toContain('selected_claim_ids');
  expect(
    parseReportCandidatePending(JSON.stringify(r.pending), {
      origin: scope.origin,
      workspace_id: id(1),
      principal_id: id(2),
    }),
  ).toEqual(r.pending);
  expect(() =>
    parseReportCandidatePending(JSON.stringify(r.pending), { ...scope, principal_id: id(99) }),
  ).toThrow();
  const receipt = await parseReportCandidateReceipt(c.canonical(f.m), scope, target, r.pending);
  expect(receipt.status).toBe('available');
});
it('ACK requires branded available metadata and exact If-Match/body pins', async () => {
  const f = await ready(),
    target = { binding: f.d, metadata: f.parsed },
    r = await prepareReportCandidate(scope, target, 'ack', () => id(13), hashBytes);
  expect(r.headers['If-Match']).toBe(headers(f.m).etag);
  expect(r.headers['Idempotency-Key']).toBe(id(13));
  expect(r.body).toContain('"expected_revision":9007199254740994');
  expect((await rebuildReportCandidate(r.pending, scope, target, hashBytes)).body).toBe(r.body);
  await expect(
    prepareReportCandidate(
      scope,
      { binding: f.d, metadata: { ...f.parsed } },
      'ack',
      () => id(13),
      hashBytes,
    ),
  ).rejects.toThrow();
  const m = clone(f.m);
  m.status = 'staging';
  const staging = parseReportCandidateMetadata(c.canonical(m), scope, f.d, headers(m));
  await expect(
    prepareReportCandidate(
      scope,
      { binding: f.d, metadata: staging },
      'ack',
      () => id(13),
      hashBytes,
    ),
  ).rejects.toThrow();
});
it('validates ACK receipt complete immutable pins, actor and observation window', async () => {
  const f = await ready(),
    target = { binding: f.d, metadata: f.parsed },
    r = await prepareReportCandidate(scope, target, 'ack', () => id(13), hashBytes),
    a = ack(f.m, id(13));
  expect(
    (await parseReportCandidateReceipt(c.canonical(a), scope, target, r.pending))
      .artifact_revision_decimal,
  ).toBe('9007199254740994');
  for (const change of [
    (v) => (v.principal_id = id(99)),
    (v) => (v.request_id = 'invalid'),
    (v) => (v.projection_digest = '0'.repeat(64)),
    (v) => (v.artifact_revision = n(1)),
    (v) => (v.authorization_deadline = v.acknowledged_at),
    (v) => (v.release_certified = true),
    (v) => (v.extra = true),
  ]) {
    const v = clone(a);
    change(v);
    await expect(
      parseReportCandidateReceipt(c.canonical(v), scope, target, r.pending),
    ).rejects.toThrow();
  }
});
it('requires exact contiguous chunks and full SHA before returning bytes', async () => {
  const f = await ready();
  const h = {
    ...headers(f.m, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    'content-range': `bytes 0-9/${payload.length}`,
  };
  const first = parseCandidateChunk(payload.slice(0, 10), h, f.parsed, 0, 9),
    second = parseCandidateChunk(
      payload.slice(10),
      { ...h, 'content-range': `bytes 10-${payload.length - 1}/${payload.length}` },
      f.parsed,
      10,
      payload.length - 1,
    );
  expect(await assembleCandidateChunks([first, second], f.parsed, hashBytes)).toEqual(payload);
  await expect(assembleCandidateChunks([second, first], f.parsed, hashBytes)).rejects.toThrow();
  await expect(assembleCandidateChunks([first], f.parsed, hashBytes)).rejects.toThrow();
  for (const delta of [
    { etag: 'bad' },
    { 'content-range': 'bytes 0-10/25' },
    { 'content-type': 'text/html' },
    { 'cache-control': 'private' },
  ])
    expect(() =>
      parseCandidateChunk(payload.slice(0, 10), { ...h, ...delta }, f.parsed, 0, 9),
    ).toThrow();
  first.data[0] ^= 1;
  await expect(assembleCandidateChunks([first, second], f.parsed, hashBytes)).rejects.toThrow();
});
it('rejects copied binding brands, changed pending pins and a different ACK revision', async () => {
  const f = await ready(),
    target = { binding: f.d, metadata: null },
    r = await prepareReportCandidate(scope, target, 'register', () => id(13), hashBytes);
  await expect(
    prepareReportCandidate(
      scope,
      { binding: { ...f.d }, metadata: null },
      'register',
      () => id(13),
      hashBytes,
    ),
  ).rejects.toThrow();
  for (const delta of [
    { body_sha256: '0'.repeat(64) },
    { template_identity_sha256: '0'.repeat(64) },
    { request_id: id(99) },
  ])
    await expect(
      rebuildReportCandidate({ ...r.pending, ...delta }, scope, target, hashBytes),
    ).rejects.toThrow();
  const a = await prepareReportCandidate(
    scope,
    { binding: f.d, metadata: f.parsed },
    'ack',
    () => id(13),
    hashBytes,
  );
  const m = clone(f.m);
  m.revision = n('9007199254740995');
  const newer = parseReportCandidateMetadata(c.canonical(m), scope, f.d, headers(m));
  await expect(
    rebuildReportCandidate(a.pending, scope, { binding: f.d, metadata: newer }, hashBytes),
  ).rejects.toThrow();
});
it('restores direct historical binding detail from exact candidate pending without an index scan', async () => {
  const f = await ready(),
    r = await prepareReportCandidate(
      scope,
      { binding: f.d, metadata: null },
      'register',
      () => id(13),
      hashBytes,
    );
  const v = clone(f.detail);
  v.header.current_context_revision_decimal = '9007199254740995';
  expect(reportBindingDetailPath(scope, r.pending)).toContain(f.row.binding_digest);
  const d = await parseReportBindingDetail(c.canonical(v), scope, r.pending, f.snapshot);
  expect(d.header.current_context_revision_decimal).toBe('9007199254740995');
  for (const delta of [
    { inventory_context_digest: '0'.repeat(64) },
    { context_revision_decimal: '1' },
    { template_identity_sha256: '0'.repeat(64) },
  ])
    await expect(
      parseReportBindingDetail(c.canonical(v), scope, { ...r.pending, ...delta }, f.snapshot),
    ).rejects.toThrow();
});
it('preserves microsecond ACK window ordering and rejects duplicate wire keys', async () => {
  const f = await ready(),
    target = { binding: f.d, metadata: f.parsed },
    r = await prepareReportCandidate(scope, target, 'ack', () => id(13), hashBytes),
    a = ack(f.m, id(13));
  a.acknowledged_at = '2026-11-19T00:01:00.000001Z';
  a.authorization_deadline = '2026-11-19T00:01:00.000002Z';
  await expect(
    parseReportCandidateReceipt(c.canonical(a), scope, target, r.pending),
  ).resolves.toBeTruthy();
  a.authorization_deadline = '2026-11-19T00:01:00.000000Z';
  await expect(
    parseReportCandidateReceipt(c.canonical(a), scope, target, r.pending),
  ).rejects.toThrow();
  expect(() =>
    parseReportCandidateMetadata(
      c.canonical(f.m).replace('"status":"available"', '"status":"available","status":"available"'),
      scope,
      f.d,
      headers(f.m),
    ),
  ).toThrow();
});
it('refuses oversize ranges, mismatched data length, unbranded chunks and invalid pending expansion', async () => {
  const f = await ready(),
    h = {
      ...headers(f.m, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
      'content-range': `bytes 0-${payload.length - 1}/${payload.length}`,
    };
  expect(() => parseCandidateChunk(payload, h, f.parsed, 0, 65536)).toThrow();
  expect(() => parseCandidateChunk(payload.slice(1), h, f.parsed, 0, payload.length - 1)).toThrow();
  const ch = parseCandidateChunk(payload, h, f.parsed, 0, payload.length - 1);
  await expect(assembleCandidateChunks([{ ...ch }], f.parsed, hashBytes)).rejects.toThrow();
  const r = await prepareReportCandidate(
    scope,
    { binding: f.d, metadata: null },
    'register',
    () => id(13),
    hashBytes,
  );
  for (const delta of [
    { body: 'not allowed' },
    { operation: 'export' },
    { artifact_id: id(99) },
    { request_id: 'invalid' },
    { body_sha256: 'X'.repeat(64) },
  ])
    expect(() =>
      parseReportCandidatePending(JSON.stringify({ ...r.pending, ...delta }), scope),
    ).toThrow();
});

it('accepts a historical immutable ACK when the server returns its original request ID', async () => {
  const f = await ready();
  const target = { binding: f.d, metadata: f.parsed };
  const latest = await prepareReportCandidate(scope, target, 'ack', () => id(88), hashBytes);
  const original = ack(f.m, id(13));
  const value = await parseReportCandidateReceipt(
    c.canonical(original),
    scope,
    target,
    latest.pending,
  );
  expect(value.request_id).toBe(id(13));
  expect(value.principal_id).toBe(scope.principal_id);
  expect(value.acknowledgement_id).toBe(original.acknowledgement_id);
});
