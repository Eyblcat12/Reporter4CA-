import { bytes, strictJSON, uuid } from './protocol.js';
import { reportContextCodec as c } from './draft-protocol.js';
import { parseReportBindingPage } from './report-binding-protocol.js';

export const REPORT_CANDIDATE_STORAGE_KEY = 'report-candidate-pending-v1';
const bindings = new WeakMap(),
  metadataValues = new WeakMap(),
  acknowledgements = new WeakMap(),
  chunks = new WeakMap();
const need = (v) => {
  if (!v) throw new Error('Invalid report candidate or recovery.');
};
const scopeKeys = ['workspace_id', 'customer_id', 'case_id'];
const identityKeys = [
  'kind',
  'template_key',
  'template_sha256',
  'pack_id',
  'pack_version',
  'renderer_version',
];
const digestKeys = [
  'binding_digest',
  'inventory_context_digest',
  'authority_digest',
  'snapshot_content_digest',
  'artifact_sha256',
  'manifest_digest',
  'render_request_digest',
  'projection_digest',
];
const idKeys = ['artifact_id', 'requester_id', 'binding_id', 'report_context_id', 'snapshot_id'];
const pinKeys = [
  ...idKeys,
  ...digestKeys,
  'context_revision',
  'template_identity',
  'report_type',
  'artifact_size_bytes',
  'candidate_only',
  'release_certified',
];
const lifecycleKeys = [
  ...pinKeys,
  'scope',
  'created_at',
  'status',
  'revision',
  'cancel_generation',
  'deletion_epoch',
  'integrity_outcome',
  'expires_at',
];
const ackKeys = [
  'acknowledgement_id',
  'scope',
  'principal_id',
  'artifact_id',
  'artifact_revision',
  'artifact_sha256',
  'artifact_size_bytes',
  'manifest_digest',
  'binding_id',
  'binding_digest',
  'report_context_id',
  'context_revision',
  'inventory_context_digest',
  'authority_digest',
  'snapshot_id',
  'snapshot_content_digest',
  'template_identity',
  'report_type',
  'render_request_digest',
  'projection_digest',
  'request_id',
  'acknowledged_at',
  'authorization_deadline',
  'policy_epoch',
  'contract_version',
  'statement',
  'candidate_only',
  'release_certified',
];
const pendingKeys = [
  'contract_version',
  'origin',
  'workspace_id',
  'principal_id',
  'customer_id',
  'case_id',
  'snapshot_id',
  'snapshot_content_digest',
  'operation',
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
  'request_id',
  'body_sha256',
];
const views = ['full', 'server_only', 'client_only'];
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_SIZE = 25 * 1024 * 1024;
const hash = (v, h = c.sha256) => h(new TextEncoder().encode(c.canonical(v)));
const int = (v, positive = true, max) => c.integer(v, positive, max);
function owner(s, full = true) {
  need(s && uuid(s.workspace_id) && uuid(s.principal_id));
  const u = new URL(s.origin);
  need(
    u.origin === s.origin &&
      !u.username &&
      !u.password &&
      (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))),
  );
  if (full)
    need(
      uuid(s.customer_id) &&
        uuid(s.case_id) &&
        uuid(s.snapshot_id) &&
        c.digest(s.snapshot_content_digest),
    );
  return Object.fromEntries(
    [
      'origin',
      'workspace_id',
      'principal_id',
      ...(full ? ['customer_id', 'case_id', 'snapshot_id', 'snapshot_content_digest'] : []),
    ].map((k) => [k, s[k]]),
  );
}
function checkScope(v, s) {
  c.shape(v, scopeKeys);
  c.scopeMatch(v, s);
}
function identity(v, view) {
  c.shape(v, identityKeys);
  need(
    views.includes(view) &&
      v.kind === 'default' &&
      v.template_key === `integrated-exact-${view}-v2` &&
      c.digest(v.template_sha256) &&
      v.pack_id === null &&
      v.pack_version === null &&
      v.renderer_version === 'integrated-exact-v2',
  );
}
function text(v, nonempty = true) {
  return (
    typeof v === 'string' &&
    c.scalar(v) &&
    v === v.normalize('NFC') &&
    Array.from(v).length <= 8000 &&
    bytes(v) <= 32768 &&
    (!nonempty || !!v.trim())
  );
}
function ids(v, min = 0) {
  c.array(v, (x) => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(x), min);
  need(new Set(v).size === v.length);
  return v;
}
function header(row, s) {
  parseReportBindingPage(
    {
      contract_version: 'case-report-binding-index-page-v1',
      scope: Object.fromEntries(scopeKeys.map((k) => [k, s[k]])),
      items: [row],
      next_after: null,
    },
    s,
  );
}
export function reportBindingDetailPath(scope, row) {
  owner(scope);
  if (row?.contract_version === REPORT_CANDIDATE_STORAGE_KEY) checkedPending(row, scope);
  else header(row, scope);
  return `/cases/${scope.case_id}/reporting/report-bindings/${row.binding_id}?binding_digest=${row.binding_digest}`;
}
export async function parseReportBindingDetail(raw, scope, row, snapshot) {
  const o = owner(scope);
  const recovery = row?.contract_version === REPORT_CANDIDATE_STORAGE_KEY;
  if (recovery) checkedPending(row, o);
  else header(row, o);
  const d = c.raw(raw);
  c.shape(d, ['contract_version', 'scope', 'header', 'binding']);
  checkScope(d.scope, o);
  need(d.contract_version === 'case-report-binding-detail-v1');
  header(d.header, o);
  if (recovery) {
    for (const k of [
      'binding_id',
      'binding_digest',
      'report_context_id',
      'report_type',
      'snapshot_id',
    ])
      need(d.header[k] === row[k]);
    need(
      d.header.report_context_revision_decimal === row.context_revision_decimal &&
        d.header.content_digest === row.snapshot_content_digest,
    );
  } else need(c.canonical(d.header) === c.canonical(row));
  const pending = recovery ? row : null;
  row = d.header;
  const b = d.binding;
  c.shape(b, [
    'schema_version',
    'binding_id',
    'workspace_id',
    'customer_id',
    'report_context_id',
    'report_context_revision',
    'snapshot_refs',
    'output_mode',
    'audience',
    'report_type',
    'asset_links',
    'selection',
    'include_case_appendix',
    'template_identity',
    'renderer_contract_version',
    'language',
    'attribution_policy_refs',
    'context_narratives',
    'context_approval',
    'binding_contract_version',
    'inventory_context_digest',
    'authority_digest',
  ]);
  need(
    b.schema_version === '1.1' &&
      b.renderer_contract_version === '1.1' &&
      b.binding_contract_version === 'integrated-exact-binding-v2' &&
      b.output_mode === 'integrated' &&
      b.include_case_appendix === false &&
      b.context_approval === null &&
      ['internal', 'customer'].includes(b.audience) &&
      ['vi', 'en'].includes(b.language),
  );
  need(
    b.binding_id === row.binding_id &&
      b.workspace_id === o.workspace_id &&
      b.customer_id === o.customer_id &&
      b.report_context_id === row.report_context_id &&
      int(b.report_context_revision) === row.report_context_revision_decimal &&
      b.report_type === row.report_type &&
      row.schema_version === '1.1' &&
      c.digest(b.inventory_context_digest) &&
      c.digest(b.authority_digest),
  );
  identity(b.template_identity, b.report_type);
  c.array(b.context_narratives, () => false, 0, 0);
  c.array(
    b.snapshot_refs,
    (r) => {
      c.shape(r, ['snapshot_id', 'case_id', 'content_digest']);
      need(
        r.snapshot_id === o.snapshot_id &&
          r.case_id === o.case_id &&
          r.content_digest === o.snapshot_content_digest,
      );
    },
    1,
    1,
  );
  need(
    row.snapshot_id === o.snapshot_id &&
      row.content_digest === o.snapshot_content_digest &&
      snapshot?.snapshot_id === o.snapshot_id &&
      snapshot.content_digest === o.snapshot_content_digest,
  );
  const content = snapshot.content;
  need(
    content &&
      scopeKeys.every((k) => content[k] === o[k]) &&
      content.schema_version === '1.1' &&
      content.language === b.language,
  );
  const claims = ids(
      content.claims.map((x) => x.id),
      1,
    ),
    indicators = ids(content.indicators.map((x) => x.id)),
    citations = ids(
      content.citations.map((x) => x.id),
      1,
    ),
    variants = ids(content.narrative_variants.map((x) => x.variant_id));
  c.array(
    b.selection,
    (s) => {
      c.shape(s, [
        'snapshot_id',
        'selected_claim_ids',
        'selected_indicator_ids',
        'selected_citation_ids',
        'narrative_variant_id',
        'omissions',
      ]);
      need(s.snapshot_id === o.snapshot_id && s.narrative_variant_id === null);
      for (const [k, v] of [
        ['selected_claim_ids', claims],
        ['selected_indicator_ids', indicators],
        ['selected_citation_ids', citations],
      ])
        need(c.canonical(s[k]) === c.canonical(v));
      c.array(
        s.omissions,
        (x) => {
          c.shape(x, ['kind', 'id', 'reason']);
          need(x.kind === 'variant' && text(x.reason));
        },
        variants.length,
        variants.length,
      );
      need(c.canonical(s.omissions.map((x) => x.id)) === c.canonical(variants));
    },
    1,
    1,
  );
  const assetIds = new Set(),
    decisionIds = new Set();
  c.array(
    b.asset_links,
    (l) => {
      c.shape(l, [
        'snapshot_id',
        'asset_id',
        'relation',
        'supporting_citation_ids',
        'reviewer_id',
        'association_decision_id',
      ]);
      need(
        l.snapshot_id === o.snapshot_id &&
          uuid(l.asset_id) &&
          uuid(l.reviewer_id) &&
          uuid(l.association_decision_id) &&
          !assetIds.has(l.asset_id) &&
          !decisionIds.has(l.association_decision_id) &&
          ['discovered_on', 'suspected_on', 'relevant_to', 'confirmed_on'].includes(l.relation),
      );
      ids(l.supporting_citation_ids);
      need(l.supporting_citation_ids.every((id) => citations.includes(id)));
      if (['discovered_on', 'confirmed_on'].includes(l.relation))
        need(
          l.supporting_citation_ids.length &&
            l.supporting_citation_ids.every((id) => {
              const x = content.citations.find((x) => x.id === id);
              return (
                x.asset_id === l.asset_id &&
                ['local_static', 'manual_import', 'analyst_observation'].includes(x.source_type)
              );
            }),
        );
      assetIds.add(l.asset_id);
      decisionIds.add(l.association_decision_id);
    },
    1,
  );
  const policies = new Set();
  c.array(b.attribution_policy_refs, (p) => {
    c.shape(p, ['policy_id', 'version']);
    ids([p.policy_id], 1);
    const key = p.policy_id + ':' + int(p.version);
    need(!policies.has(key));
    policies.add(key);
  });
  need((await hash(b)) === row.binding_digest);
  if (pending)
    need(
      b.inventory_context_digest === pending.inventory_context_digest &&
        b.authority_digest === pending.authority_digest &&
        (await hash(b.template_identity)) === pending.template_identity_sha256,
    );
  const result = c.display(d);
  bindings.set(result, b);
  return result;
}
function getHeader(headers, name) {
  if (headers && typeof headers.get === 'function') return headers.get(name);
  return headers?.[name] ?? null;
}
function privateHeaders(headers, mime) {
  need(
    getHeader(headers, 'cache-control')
      ?.split(',')
      .map((x) => x.trim().toLowerCase())
      .includes('no-store'),
  );
  need(getHeader(headers, 'content-type')?.split(';')[0].trim().toLowerCase() === mime);
}
function etag(m) {
  return `"integrated-exact-v2.${m.revision_decimal}.${m.artifact_sha256}"`;
}
function bindingRaw(d) {
  const b = bindings.get(d);
  need(b);
  return b;
}
function metadataRaw(m) {
  const v = metadataValues.get(m);
  need(v);
  return v;
}
function metadataCheck(v, scope, detail) {
  const b = bindingRaw(detail);
  c.shape(v, lifecycleKeys);
  checkScope(v.scope, scope);
  for (const k of idKeys) need(uuid(v[k]));
  for (const k of digestKeys) need(c.digest(v[k]));
  need(
    v.requester_id === scope.principal_id &&
      v.binding_id === b.binding_id &&
      v.binding_digest === detail.header.binding_digest &&
      v.report_context_id === b.report_context_id &&
      int(v.context_revision) === int(b.report_context_revision) &&
      v.inventory_context_digest === b.inventory_context_digest &&
      v.authority_digest === b.authority_digest &&
      v.snapshot_id === scope.snapshot_id &&
      v.snapshot_content_digest === scope.snapshot_content_digest &&
      v.report_type === b.report_type &&
      c.canonical(v.template_identity) === c.canonical(b.template_identity) &&
      v.candidate_only === true &&
      v.release_certified === false,
  );
  identity(v.template_identity, v.report_type);
  int(v.revision);
  int(v.cancel_generation, false);
  int(v.deletion_epoch, false);
  const size = Number(int(v.artifact_size_bytes, true, String(MAX_SIZE)));
  need(
    ['staging', 'available', 'restricted', 'missing', 'cancelled', 'expired', 'deleted'].includes(
      v.status,
    ) &&
      ['verified', 'missing', 'corrupt'].includes(v.integrity_outcome) &&
      c.utc(v.created_at) &&
      (v.expires_at === null || c.utc(v.expires_at)),
  );
  const result = {
    ...c.display(v),
    revision_decimal: int(v.revision),
    context_revision_decimal: int(v.context_revision),
    cancel_generation_decimal: int(v.cancel_generation, false),
    deletion_epoch_decimal: int(v.deletion_epoch, false),
    artifact_size_bytes: size,
  };
  for (const k of ['revision', 'context_revision', 'cancel_generation', 'deletion_epoch'])
    delete result[k];
  Object.freeze(result);
  metadataValues.set(result, v);
  return result;
}
export function candidateMetadataPath(scope, id) {
  owner(scope);
  need(uuid(id));
  return `/cases/${scope.case_id}/integrated-exact-artifacts/${id}/metadata`;
}
export function parseReportCandidateMetadata(raw, scope, binding, headers) {
  owner(scope);
  const m = metadataCheck(c.raw(raw), scope, binding);
  privateHeaders(headers, 'application/json');
  need(getHeader(headers, 'etag') === etag(m));
  return m;
}
function checkedPending(p, scope) {
  const o = owner(scope, false);
  c.shape(p, pendingKeys);
  need(
    p.contract_version === REPORT_CANDIDATE_STORAGE_KEY &&
      ['origin', 'workspace_id', 'principal_id'].every((k) => p[k] === o[k]) &&
      ['register', 'ack'].includes(p.operation),
  );
  for (const k of [
    'customer_id',
    'case_id',
    'snapshot_id',
    'binding_id',
    'report_context_id',
    'request_id',
  ])
    need(uuid(p[k]));
  for (const k of [
    'snapshot_content_digest',
    'binding_digest',
    'inventory_context_digest',
    'authority_digest',
    'template_identity_sha256',
    'body_sha256',
  ])
    need(c.digest(p[k]));
  need(c.decimal(p.context_revision_decimal, true) && views.includes(p.report_type));
  for (const k of ['customer_id', 'case_id', 'snapshot_id', 'snapshot_content_digest'])
    if (scope[k] !== undefined) need(p[k] === scope[k]);
  need(
    p.operation === 'register'
      ? p.artifact_id === null && p.artifact_revision_decimal === null && p.artifact_sha256 === null
      : uuid(p.artifact_id) &&
          c.decimal(p.artifact_revision_decimal, true) &&
          c.digest(p.artifact_sha256),
  );
  return c.display(p);
}
export function parseReportCandidatePending(raw, scope) {
  return checkedPending(strictJSON(raw, 16384), scope);
}
const ackMap = {
  artifact_id: 'artifact_id',
  expected_revision: 'revision',
  expected_artifact_sha256: 'artifact_sha256',
  expected_artifact_size_bytes: 'artifact_size_bytes',
  expected_manifest_digest: 'manifest_digest',
  expected_binding_id: 'binding_id',
  expected_binding_digest: 'binding_digest',
  expected_report_context_id: 'report_context_id',
  expected_context_revision: 'context_revision',
  expected_inventory_context_digest: 'inventory_context_digest',
  expected_authority_digest: 'authority_digest',
  expected_snapshot_id: 'snapshot_id',
  expected_snapshot_content_digest: 'snapshot_content_digest',
  expected_template_identity: 'template_identity',
  expected_report_type: 'report_type',
  expected_render_request_digest: 'render_request_digest',
  expected_projection_digest: 'projection_digest',
};
async function command(scope, target, operation, request_id, h) {
  const o = owner(scope);
  c.shape(target, ['binding', 'metadata']);
  const b = bindingRaw(target.binding);
  need(
    target.binding.scope.case_id === o.case_id &&
      target.binding.scope.customer_id === o.customer_id &&
      target.binding.scope.workspace_id === o.workspace_id &&
      b.snapshot_refs[0].snapshot_id === o.snapshot_id &&
      b.snapshot_refs[0].content_digest === o.snapshot_content_digest,
  );
  let body,
    m = null;
  if (operation === 'register') {
    need(target.metadata === null);
    body = c.canonical({
      binding_id: b.binding_id,
      expected_binding_digest: target.binding.header.binding_digest,
      request_id,
      expected_report_type: b.report_type,
      expected_template_identity: b.template_identity,
    });
  } else {
    need(operation === 'ack');
    m = metadataRaw(target.metadata);
    metadataCheck(m, o, target.binding);
    need(m.status === 'available' && m.integrity_outcome === 'verified');
    body = c.canonical({
      ...Object.fromEntries(Object.entries(ackMap).map(([k, v]) => [k, m[v]])),
      statement: 'acknowledge-exact-integrated-candidate-v2',
    });
  }
  need(bytes(body) <= 8192);
  const pins = {
    ...o,
    operation,
    binding_id: b.binding_id,
    binding_digest: target.binding.header.binding_digest,
    report_context_id: b.report_context_id,
    context_revision_decimal: int(b.report_context_revision),
    inventory_context_digest: b.inventory_context_digest,
    authority_digest: b.authority_digest,
    report_type: b.report_type,
    template_identity_sha256: await hash(b.template_identity, h),
    artifact_id: m?.artifact_id ?? null,
    artifact_revision_decimal: m ? int(m.revision) : null,
    artifact_sha256: m?.artifact_sha256 ?? null,
    request_id,
    body_sha256: await h(new TextEncoder().encode(body)),
  };
  const headers = {
    'Content-Type': 'application/json',
    'X-Request-ID': request_id,
    'Idempotency-Key': request_id,
  };
  if (m) headers['If-Match'] = etag(target.metadata);
  const path =
    `/cases/${o.case_id}/integrated-exact-artifacts` +
    (m ? `/${m.artifact_id}/preview-acknowledgements` : '');
  return {
    pending: checkedPending({ contract_version: REPORT_CANDIDATE_STORAGE_KEY, ...pins }, o),
    body,
    headers: Object.freeze(headers),
    path,
  };
}
export async function prepareReportCandidate(
  scope,
  target,
  operation,
  randomUUID,
  hashBytes = c.sha256,
) {
  const id = randomUUID();
  need(uuid(id));
  return Object.freeze(await command(scope, target, operation, id, hashBytes));
}
export async function rebuildReportCandidate(pending, scope, target, hashBytes = c.sha256) {
  const p = checkedPending(pending, scope),
    r = await command(scope, target, p.operation, p.request_id, hashBytes);
  need(c.canonical(r.pending) === c.canonical(p));
  return Object.freeze(r);
}
export async function parseReportCandidateReceipt(raw, scope, target, pending) {
  const p = checkedPending(pending, scope);
  await rebuildReportCandidate(p, scope, target);
  if (p.operation === 'register') return metadataCheck(c.raw(raw), scope, target.binding);
  const v = c.raw(raw),
    m = metadataRaw(target.metadata);
  c.shape(v, ackKeys);
  checkScope(v.scope, scope);
  need(
    v.contract_version === 'artifact.integrated_exact.preview_ack.v2' &&
      v.statement === 'acknowledge-exact-integrated-candidate-v2' &&
      uuid(v.acknowledgement_id) &&
      v.principal_id === scope.principal_id &&
      uuid(v.request_id) &&
      v.candidate_only === true &&
      v.release_certified === false,
  );
  for (const k of pinKeys.filter((k) => k !== 'requester_id'))
    need(c.canonical(v[k]) === c.canonical(m[k]));
  need(
    int(v.artifact_revision) === p.artifact_revision_decimal &&
      c.utc(v.acknowledged_at) &&
      c.utc(v.authorization_deadline) &&
      v.acknowledged_at.replace(/(?:\.(\d+))?Z$/, (_, f = '') => '.' + f.padEnd(6, '0')) <
        v.authorization_deadline.replace(/(?:\.(\d+))?Z$/, (_, f = '') => '.' + f.padEnd(6, '0')),
  );
  int(v.policy_epoch);
  const r = {
    ...c.display(v),
    artifact_revision_decimal: int(v.artifact_revision),
    context_revision_decimal: int(v.context_revision),
    policy_epoch_decimal: int(v.policy_epoch),
    artifact_size_bytes: Number(int(v.artifact_size_bytes, true, String(MAX_SIZE))),
  };
  for (const k of ['artifact_revision', 'context_revision', 'policy_epoch']) delete r[k];
  const result = Object.freeze(r);
  acknowledgements.set(result, v);
  return result;
}

export function verifiedCandidateExportSource(scope, binding, metadata) {
  const o = owner(scope);
  const b = bindingRaw(binding);
  const m = metadataRaw(metadata);
  need(
    binding.scope.workspace_id === o.workspace_id &&
      binding.scope.customer_id === o.customer_id &&
      binding.scope.case_id === o.case_id &&
      b.snapshot_refs[0].snapshot_id === o.snapshot_id &&
      b.snapshot_refs[0].content_digest === o.snapshot_content_digest,
  );
  metadataCheck(m, o, binding);
  need(m.status === 'available' && m.integrity_outcome === 'verified');
  return c.canonical({ metadata: m, language: b.language });
}

export function verifiedCandidateExportAcknowledgement(scope, metadata, acknowledgement) {
  const o = owner(scope);
  const m = metadataRaw(metadata);
  const a = acknowledgements.get(acknowledgement);
  need(a);
  checkScope(m.scope, o);
  need(
    m.requester_id === o.principal_id &&
      m.snapshot_id === o.snapshot_id &&
      m.snapshot_content_digest === o.snapshot_content_digest &&
      m.status === 'available' &&
      m.integrity_outcome === 'verified',
  );
  checkScope(a.scope, o);
  need(
    a.principal_id === o.principal_id &&
      a.candidate_only === true &&
      a.release_certified === false &&
      a.contract_version === 'artifact.integrated_exact.preview_ack.v2' &&
      a.statement === 'acknowledge-exact-integrated-candidate-v2',
  );
  const pairs = [
    ['artifact_id', 'artifact_id'],
    ['artifact_revision', 'revision'],
    ['artifact_sha256', 'artifact_sha256'],
    ['artifact_size_bytes', 'artifact_size_bytes'],
    ['manifest_digest', 'manifest_digest'],
    ['binding_id', 'binding_id'],
    ['binding_digest', 'binding_digest'],
    ['report_context_id', 'report_context_id'],
    ['context_revision', 'context_revision'],
    ['inventory_context_digest', 'inventory_context_digest'],
    ['authority_digest', 'authority_digest'],
    ['snapshot_id', 'snapshot_id'],
    ['snapshot_content_digest', 'snapshot_content_digest'],
    ['template_identity', 'template_identity'],
    ['report_type', 'report_type'],
    ['render_request_digest', 'render_request_digest'],
    ['projection_digest', 'projection_digest'],
  ];
  for (const [ackField, metadataField] of pairs)
    need(c.canonical(a[ackField]) === c.canonical(m[metadataField]));
  return a.acknowledgement_id;
}
export function parseCandidateChunk(data, headers, metadata, start, end) {
  const m = metadataRaw(metadata);
  need(
    m.status === 'available' &&
      m.integrity_outcome === 'verified' &&
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      0 <= start &&
      start <= end &&
      end < metadata.artifact_size_bytes &&
      end - start + 1 <= 65536,
  );
  const v = verifyCandidateRange(data, headers, metadata, start, end, etag(metadata));
  const result = Object.freeze({ start, end, data: v.slice() });
  chunks.set(result, metadata);
  return result;
}

export function verifyCandidateRange(data, headers, metadata, start, end, expectedETag) {
  privateHeaders(headers, MIME);
  need(
    getHeader(headers, 'etag') === expectedETag &&
      getHeader(headers, 'content-range') ===
        `bytes ${start}-${end}/${metadata.artifact_size_bytes}`,
  );
  const v = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  need(v instanceof Uint8Array && v.byteLength === end - start + 1);
  return v;
}
export async function assembleCandidateChunks(values, metadata, hashBytes = c.sha256) {
  metadataRaw(metadata);
  c.array(values, () => true, 1, Math.ceil(MAX_SIZE / 65536));
  const out = new Uint8Array(metadata.artifact_size_bytes);
  let offset = 0;
  for (const v of values) {
    need(
      chunks.get(v) === metadata && v.start === offset && v.end === v.start + v.data.byteLength - 1,
    );
    out.set(v.data, offset);
    offset = v.end + 1;
  }
  need(offset === out.byteLength && (await hashBytes(out)) === metadata.artifact_sha256);
  return out;
}
