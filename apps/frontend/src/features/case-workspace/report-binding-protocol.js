import { bytes, strictJSON, uuid } from './protocol.js';
import { reportContextCodec as c } from './draft-protocol.js';
import { parseReportContextDetail } from './report-context-protocol.js';
import { parseReportAssociationDetail } from './report-association-protocol.js';

export const REPORT_BINDING_STORAGE_KEY = 'report-binding-pending-v1';
const catalogs = new WeakSet();
const views = ['full', 'server_only', 'client_only'];
const scopeKeys = ['workspace_id', 'customer_id', 'case_id'];
const identityKeys = [
  'kind',
  'template_key',
  'template_sha256',
  'pack_id',
  'pack_version',
  'renderer_version',
];
const fields = [
  'contract_version',
  'origin',
  'workspace_id',
  'principal_id',
  'customer_id',
  'case_id',
  'snapshot_id',
  'snapshot_content_digest',
  'report_context_id',
  'context_revision_decimal',
  'context_digest',
  'context_authority_digest',
  'decision_set_sha256',
  'report_type',
  'template_identity_sha256',
  'request_id',
  'idempotency_key',
  'body_sha256',
];
const need = (value) => {
  if (!value) throw new Error('Invalid report binding or recovery.');
};
const hash = (value, hashBytes) => hashBytes(new TextEncoder().encode(c.canonical(value)));
const identifier = (value) =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
function owner(scope, full = true) {
  need(scope && uuid(scope.workspace_id) && uuid(scope.principal_id));
  const u = new URL(scope.origin);
  need(
    u.origin === scope.origin &&
      !u.username &&
      !u.password &&
      (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))),
  );
  if (full)
    need(
      uuid(scope.customer_id) &&
        uuid(scope.case_id) &&
        uuid(scope.snapshot_id) &&
        c.digest(scope.snapshot_content_digest),
    );
  return Object.fromEntries(
    [
      'origin',
      'workspace_id',
      'principal_id',
      ...(full ? ['customer_id', 'case_id', 'snapshot_id', 'snapshot_content_digest'] : []),
    ].map((k) => [k, scope[k]]),
  );
}
function sameScope(value, scope) {
  c.shape(value, scopeKeys);
  c.scopeMatch(value, scope);
}
function identity(value, view) {
  c.shape(value, identityKeys);
  need(
    views.includes(view) &&
      value.kind === 'default' &&
      value.template_key === `integrated-exact-${view}-v2` &&
      c.digest(value.template_sha256) &&
      value.pack_id === null &&
      value.pack_version === null &&
      value.renderer_version === 'integrated-exact-v2',
  );
}
export function parseReportTemplateCatalog(value, scope) {
  c.shape(value, ['contract_version', 'scope', 'items']);
  sameScope(value.scope, scope);
  need(value.contract_version === 'case-integrated-template-catalog-v1');
  c.array(
    value.items,
    (item) => {
      c.shape(item, ['report_type', 'template_identity']);
      identity(item.template_identity, item.report_type);
    },
    3,
    3,
  );
  need(
    value.items.every((item, i) => item.report_type === views[i]) &&
      bytes(JSON.stringify(value)) <= 16384,
  );
  const result = c.display(value);
  catalogs.add(result);
  return result;
}
export function parseStandalonePackCatalog(value, scope) {
  c.shape(value, ['contract_version', 'scope', 'items']);
  sameScope(value.scope, scope);
  need(value.contract_version === 'case-standalone-pack-catalog-v1');
  c.array(
    value.items,
    (item) => {
      c.shape(item, identityKeys);
      need(
        item.kind === 'pack' &&
          item.renderer_version === 'malware-analysis-v2' &&
          identifier(item.pack_id) &&
          typeof item.pack_version === 'string' &&
          item.pack_version.length <= 128 &&
          /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,63})?$/.test(item.pack_version) &&
          c.digest(item.template_sha256) &&
          typeof item.template_key === 'string' &&
          item.template_key.startsWith(`rptpack:${item.pack_id}:${item.pack_version}:`) &&
          c.digest(item.template_key.slice(-64)) &&
          item.template_key.length === `rptpack:${item.pack_id}:${item.pack_version}:`.length + 64,
      );
    },
    0,
    1,
  );
  return c.display(value);
}
export async function prepareStandaloneBinding(target, catalog, audience, hashBytes = c.sha256) {
  const { snapshot, scope } = target;
  const pack = parseStandalonePackCatalog(catalog, scope).items[0];
  const content = snapshot.content;
  need(
    pack &&
      content.schema_version === '1.1' &&
      ['internal', 'customer'].includes(audience) &&
      uuid(snapshot.snapshot_id) &&
      c.digest(snapshot.content_digest),
  );
  const body = c.canonical({
    snapshot_id: snapshot.snapshot_id,
    expected_content_digest: snapshot.content_digest,
    selected_claim_ids: content.claims.map(({ id }) => id),
    selected_indicator_ids: content.indicators.map(({ id }) => id),
    selected_citation_ids: content.citations.map(({ id }) => id),
    narrative_variant_id: null,
    audience,
    language: content.language,
    requested_template_identity: pack,
  });
  // The server scopes idempotency by actor, case and operation.
  const key = await hashBytes(new TextEncoder().encode(body));
  need(c.digest(key));
  return { body, key };
}

export function parseStandaloneBindingReceipt(raw) {
  const value = c.raw(raw);
  c.shape(value, ['binding_id', 'report_context_id', 'binding_digest', 'revision', 'status']);
  need(
    uuid(value.binding_id) &&
      uuid(value.report_context_id) &&
      c.digest(value.binding_digest) &&
      c.integer(value.revision, true) === '1' &&
      value.status === 'proposed',
  );
  return c.display(value);
}

export function parseStandaloneArtifactReceipt(raw, target, binding, pack, headers) {
  const value = c.raw(raw);
  c.shape(value, [
    'scope',
    'artifact_id',
    'requester_id',
    'binding_id',
    'binding_digest',
    'report_context_id',
    'context_revision',
    'snapshot_id',
    'snapshot_content_digest',
    'pack_archive_sha256',
    'template_sha256',
    'manifest_digest',
    'artifact_sha256',
    'artifact_size_bytes',
    'created_at',
    'status',
    'revision',
    'cancel_generation',
    'deletion_epoch',
    'integrity_outcome',
    'expires_at',
    'candidate_only',
    'release_certified',
  ]);
  sameScope(value.scope, target.scope);
  const revision = c.integer(value.revision, true);
  const size = Number(c.integer(value.artifact_size_bytes, true));
  const etag = `"native-v1.${revision}.${value.artifact_sha256}"`;
  need(
    uuid(value.artifact_id) &&
      value.requester_id === target.scope.principal_id &&
      value.binding_id === binding.binding_id &&
      value.binding_digest === binding.binding_digest &&
      value.report_context_id === binding.report_context_id &&
      c.integer(value.context_revision, true) === '1' &&
      value.snapshot_id === target.snapshot.snapshot_id &&
      value.snapshot_content_digest === target.snapshot.content_digest &&
      value.pack_archive_sha256 === pack.template_key.slice(-64) &&
      value.template_sha256 === pack.template_sha256 &&
      c.digest(value.manifest_digest) &&
      c.digest(value.artifact_sha256) &&
      size > 0 &&
      size <= 25 * 1024 * 1024 &&
      c.utc(value.created_at) &&
      (value.expires_at === null || c.utc(value.expires_at)) &&
      value.status === 'available' &&
      value.integrity_outcome === 'verified' &&
      c.integer(value.cancel_generation) === '0' &&
      c.integer(value.deletion_epoch) === '0' &&
      value.candidate_only === true &&
      value.release_certified === false &&
      headers?.get('etag') === etag &&
      headers.get('cache-control') === 'no-store',
  );
  return Object.freeze({
    artifact_id: value.artifact_id,
    artifact_sha256: value.artifact_sha256,
    artifact_size_bytes: size,
    revision_decimal: revision,
    manifest_digest: value.manifest_digest,
    etag,
  });
}

const STANDALONE_ACK_STATEMENT = 'acknowledge-exact-candidate-v2';

export function standaloneAckCommand(target, binding, artifact, pack) {
  return {
    artifact_id: artifact.artifact_id,
    expected_revision: c.numericToken(artifact.revision_decimal, true),
    expected_artifact_sha256: artifact.artifact_sha256,
    expected_manifest_digest: artifact.manifest_digest,
    expected_binding_id: binding.binding_id,
    expected_binding_digest: binding.binding_digest,
    expected_report_context_id: binding.report_context_id,
    expected_context_revision: c.numericToken('1', true),
    expected_snapshot_id: target.snapshot.snapshot_id,
    expected_snapshot_content_digest: target.snapshot.content_digest,
    expected_pack_archive_sha256: pack.template_key.slice(-64),
    expected_template_sha256: pack.template_sha256,
    statement: STANDALONE_ACK_STATEMENT,
  };
}

export async function prepareStandaloneAck(target, binding, artifact, pack, hashBytes = c.sha256) {
  const command = standaloneAckCommand(target, binding, artifact, pack);
  const body = c.canonical(command);
  const key = await hashBytes(new TextEncoder().encode(body));
  need(c.digest(key));
  return { command, body, key };
}

export function parseStandaloneAck(raw, scope, command, artifact, headers) {
  const value = c.raw(raw);
  const pins = {
    artifact_id: command.artifact_id,
    artifact_revision: command.expected_revision,
    artifact_sha256: command.expected_artifact_sha256,
    manifest_digest: command.expected_manifest_digest,
    binding_id: command.expected_binding_id,
    binding_digest: command.expected_binding_digest,
    report_context_id: command.expected_report_context_id,
    context_revision: command.expected_context_revision,
    snapshot_id: command.expected_snapshot_id,
    snapshot_content_digest: command.expected_snapshot_content_digest,
    pack_archive_sha256: command.expected_pack_archive_sha256,
    template_sha256: command.expected_template_sha256,
    statement: STANDALONE_ACK_STATEMENT,
  };
  c.shape(value, [
    ...Object.keys(pins),
    'acknowledgement_id',
    'scope',
    'principal_id',
    'artifact_size_bytes',
    'request_id',
    'acknowledged_at',
    'contract_version',
    'candidate_only',
    'release_certified',
  ]);
  sameScope(value.scope, scope);
  need(
    Object.entries(pins).every(([key, pin]) => c.canonical(value[key]) === c.canonical(pin)) &&
      value.principal_id === scope.principal_id &&
      Number(c.integer(value.artifact_size_bytes, true)) === artifact.artifact_size_bytes &&
      uuid(value.acknowledgement_id) &&
      uuid(value.request_id) &&
      c.utc(value.acknowledged_at) &&
      value.contract_version === 'artifact.native.preview_ack.v2' &&
      value.candidate_only === true &&
      value.release_certified === false &&
      headers?.get('etag') === artifact.etag &&
      headers.get('cache-control') === 'no-store',
  );
  return c.display(value);
}

export async function prepareStandaloneExport(
  target,
  binding,
  artifact,
  acknowledgement,
  purpose,
  hashBytes = c.sha256,
) {
  sameScope(acknowledgement.scope, target.scope);
  need(
    acknowledgement.artifact_id === artifact.artifact_id &&
      acknowledgement.artifact_sha256 === artifact.artifact_sha256 &&
      acknowledgement.artifact_revision === artifact.revision_decimal &&
      acknowledgement.binding_id === binding.binding_id &&
      ['internal', 'customer'].includes(binding.audience) &&
      typeof purpose === 'string' &&
      purpose.trim() &&
      purpose.normalize('NFC') === purpose &&
      [...purpose].length <= 8000,
  );
  const command = {
    statement: 'export-exact-acknowledged-native-v2',
    scope: Object.fromEntries(scopeKeys.map((key) => [key, target.scope[key]])),
    acknowledgement_id: acknowledgement.acknowledgement_id,
    artifact_id: artifact.artifact_id,
    artifact_revision: c.numericToken(artifact.revision_decimal, true),
    artifact_sha256: artifact.artifact_sha256,
    audience: binding.audience,
    language: target.snapshot.content.language,
    purpose,
  };
  const body = c.canonical(command);
  const key = await hashBytes(new TextEncoder().encode(body));
  need(c.digest(key));
  return { body, key };
}

export function parseStandaloneExportReceipt(raw, ack, requestId, headers) {
  const value = c.raw(raw);
  c.shape(value, [
    'export_id',
    'acknowledgement_id',
    'artifact_id',
    'artifact_sha256',
    'approval_id',
  ]);
  need(
    uuid(value.export_id) &&
      uuid(value.approval_id) &&
      value.acknowledgement_id === ack.acknowledgement_id &&
      value.artifact_id === ack.artifact_id &&
      value.artifact_sha256 === ack.artifact_sha256 &&
      headers?.get('cache-control') === 'no-store' &&
      headers.get('x-request-id') === requestId,
  );
  return c.display(value);
}

export function parseStandaloneExportStatus(raw, receipt, headers) {
  const value = c.raw(raw);
  c.shape(value, ['export_id', 'artifact_id', 'artifact_sha256', 'status', 'completed_at']);
  need(
    ['export_id', 'artifact_id', 'artifact_sha256'].every((key) => value[key] === receipt[key]) &&
      ['queued', 'completed', 'expired'].includes(value.status) &&
      (value.status === 'completed' ? c.utc(value.completed_at) : value.completed_at === null) &&
      headers?.get('cache-control') === 'no-store',
  );
  return c.display(value);
}

export function parseStandaloneExportHistory(raw, scope, headers) {
  const value = c.raw(raw);
  c.shape(value, ['scope', 'items', 'next_after']);
  sameScope(value.scope, scope);
  need(
    headers?.get('cache-control') === 'no-store' &&
      Array.isArray(value.items) &&
      value.items.length <= 25,
  );
  const ids = new Set();
  for (const item of value.items) {
    c.shape(item, [
      'export_id',
      'artifact_id',
      'artifact_sha256',
      'status',
      'completed_at',
      'queued_at',
      'audience',
    ]);
    need(
      uuid(item.export_id) &&
        !ids.has(item.export_id) &&
        uuid(item.artifact_id) &&
        c.digest(item.artifact_sha256) &&
        c.utc(item.queued_at) &&
        ['internal', 'customer'].includes(item.audience) &&
        ['queued', 'completed', 'expired'].includes(item.status) &&
        (item.status === 'completed' ? c.utc(item.completed_at) : item.completed_at === null),
    );
    ids.add(item.export_id);
  }
  need(value.next_after === null || value.next_after === value.items.at(-1)?.export_id);
  return c.display(value);
}

export function parseReportBindingPage(value, scope) {
  c.shape(value, ['contract_version', 'scope', 'items', 'next_after']);
  sameScope(value.scope, scope);
  need(value.contract_version === 'case-report-binding-index-page-v1');
  c.array(
    value.items,
    (row) => {
      c.shape(row, [
        'binding_id',
        'report_context_id',
        'revision_decimal',
        'report_context_revision_decimal',
        'current_context_revision_decimal',
        'binding_digest',
        'recorded_status',
        'snapshot_id',
        'content_digest',
        'schema_version',
        'binding_contract_version',
        'report_type',
      ]);
      need(
        uuid(row.binding_id) &&
          uuid(row.report_context_id) &&
          c.decimal(row.revision_decimal, true) &&
          c.decimal(row.report_context_revision_decimal, true) &&
          c.decimal(row.current_context_revision_decimal, true) &&
          BigInt(row.report_context_revision_decimal) <=
            BigInt(row.current_context_revision_decimal) &&
          c.digest(row.binding_digest) &&
          ['proposed', 'validated', 'retired'].includes(row.recorded_status) &&
          uuid(row.snapshot_id) &&
          c.digest(row.content_digest),
      );
      need(
        (row.schema_version === '1.1' &&
          row.binding_contract_version === 'integrated-exact-binding-v2' &&
          views.includes(row.report_type)) ||
          (row.schema_version === '1.0' &&
            row.binding_contract_version === null &&
            [
              'malware_analysis',
              'full',
              'server_only',
              'client_only',
              'technical',
              'incident_response',
              'summary',
            ].includes(row.report_type)),
      );
    },
    0,
    25,
  );
  const ids = value.items.map((x) => x.binding_id);
  need(
    ids.every((v, i) => !i || ids[i - 1] < v) &&
      (value.next_after === null ||
        (uuid(value.next_after) && ids.length && value.next_after === ids.at(-1))) &&
      bytes(JSON.stringify(value)) <= 1048576,
  );
  return c.display(value);
}
function pendingChecked(p, scope) {
  const o = owner(scope, false);
  c.shape(p, fields);
  need(
    p.contract_version === REPORT_BINDING_STORAGE_KEY &&
      ['origin', 'workspace_id', 'principal_id'].every((k) => p[k] === o[k]),
  );
  for (const k of [
    'customer_id',
    'case_id',
    'snapshot_id',
    'report_context_id',
    'request_id',
    'idempotency_key',
  ])
    need(uuid(p[k]));
  for (const k of ['customer_id', 'case_id', 'snapshot_id', 'snapshot_content_digest'])
    if (scope[k] !== undefined) need(p[k] === scope[k]);
  need(c.decimal(p.context_revision_decimal, true) && views.includes(p.report_type));
  for (const k of [
    'snapshot_content_digest',
    'context_digest',
    'context_authority_digest',
    'decision_set_sha256',
    'template_identity_sha256',
    'body_sha256',
  ])
    need(c.digest(p[k]));
  return c.display(p);
}
export function parseReportBindingPending(raw, scope) {
  return pendingChecked(strictJSON(raw, 16384), scope);
}

function selectedIds(items, key, minimum = 0) {
  c.array(items, (item) => need(item && identifier(item[key])), minimum, 1000);
  const ids = items.map((item) => item[key]);
  need(new Set(ids).size === ids.length);
  return ids;
}
function omissionReason(reason, required) {
  need(typeof reason === 'string');
  const text = reason.normalize('NFC');
  need(
    Array.from(text).length <= 8000 &&
      bytes(text) <= 32768 &&
      !Array.from(text).some((ch) => {
        const n = ch.codePointAt(0);
        return (n >= 0xd800 && n <= 0xdfff) || (n < 32 && ![9, 10, 13].includes(n));
      }) &&
      (!required || !!text.trim()),
  );
  return text;
}
async function prepare(scope, target, input, hashBytes, replay) {
  const o = owner(scope);
  c.shape(target, ['context', 'snapshot', 'associations', 'catalog']);
  c.shape(input, ['report_type', 'audience', 'language', 'variant_omission_reason']);
  need(
    views.includes(input.report_type) &&
      ['internal', 'customer'].includes(input.audience) &&
      ['vi', 'en'].includes(input.language),
  );
  need(catalogs.has(target.catalog));
  sameScope(target.catalog.scope, o);
  const chosen = target.catalog.items.find((x) => x.report_type === input.report_type);
  identity(chosen.template_identity, input.report_type);
  const snapshot = target.snapshot;
  need(
    snapshot &&
      snapshot.snapshot_id === o.snapshot_id &&
      snapshot.content_digest === o.snapshot_content_digest,
  );
  const content = snapshot.content;
  need(
    content &&
      scopeKeys.every((k) => content[k] === o[k]) &&
      content.schema_version === '1.1' &&
      content.language === input.language,
  );
  const claims = selectedIds(content.claims, 'id', 1);
  const indicators = selectedIds(content.indicators, 'id');
  const citations = selectedIds(content.citations, 'id', 1);
  const variants = selectedIds(content.narrative_variants, 'variant_id');
  const reason = omissionReason(input.variant_omission_reason, variants.length > 0);
  const context = await parseReportContextDetail(c.canonical(target.context), o, target.context);
  need(replay || context.revision_decimal === context.current_revision_decimal);
  c.array(target.associations, () => true, 1, 1000);
  const assets = new Map(context.assets.map((x) => [x.asset_id, x]));
  const ids = new Set(),
    mappedAssets = new Set(),
    proposals = new Set();
  let applicable = false;
  for (const source of target.associations) {
    const d = await parseReportAssociationDetail(c.canonical(source), o, source.header);
    const h = d.header,
      asset = assets.get(h.asset_id);
    need(
      h.report_context_id === context.report_context_id &&
        h.context_revision_decimal === context.revision_decimal &&
        d.context_digest === context.context_digest &&
        d.context_authority_digest === context.authority_digest &&
        h.snapshot_id === o.snapshot_id &&
        h.snapshot_content_digest === o.snapshot_content_digest &&
        h.recorded_decision === 'accepted' &&
        h.recorded_status === 'active' &&
        h.status_revision_decimal === '1' &&
        uuid(h.association_decision_id) &&
        !ids.has(h.association_decision_id) &&
        !proposals.has(h.proposal_id) &&
        !mappedAssets.has(h.asset_id) &&
        asset &&
        asset.type === h.asset_kind &&
        ['hostname', 'ip', 'os'].every((k) => asset[k] === d.asset[k]) &&
        d.supporting_citation_ids.every((id) => citations.includes(id)),
    );
    if (['discovered_on', 'confirmed_on'].includes(h.relation))
      need(
        d.supporting_citation_ids.length &&
          d.supporting_citation_ids.every((id) => {
            const citation = content.citations.find((x) => x.id === id);
            return (
              citation.asset_id === h.asset_id &&
              ['local_static', 'manual_import', 'analyst_observation'].includes(
                citation.source_type,
              )
            );
          }),
      );
    ids.add(h.association_decision_id);
    proposals.add(h.proposal_id);
    mappedAssets.add(h.asset_id);
    applicable ||=
      input.report_type === 'full' ||
      asset.type === (input.report_type === 'server_only' ? 'server' : 'client');
  }
  need(applicable);
  const decisions = [...ids].sort();
  const command = {
    contract_version: 'binding.integrated.create.v2',
    report_context_id: context.report_context_id,
    context_revision: c.numericToken(context.revision_decimal, true),
    expected_authority_digest: context.authority_digest,
    snapshot_id: o.snapshot_id,
    expected_content_digest: o.snapshot_content_digest,
    association_decision_ids: decisions,
    selection: {
      snapshot_id: o.snapshot_id,
      selected_claim_ids: claims,
      selected_indicator_ids: indicators,
      selected_citation_ids: citations,
      narrative_variant_id: null,
      omissions: variants.map((id) => ({ kind: 'variant', id, reason })),
    },
    audience: input.audience,
    language: input.language,
    report_type: input.report_type,
    requested_template_identity: chosen.template_identity,
  };
  const body = c.canonical(command);
  need(bytes(body) <= 2 * 1024 * 1024);
  return {
    body,
    pins: {
      ...o,
      report_context_id: context.report_context_id,
      context_revision_decimal: context.revision_decimal,
      context_digest: context.context_digest,
      context_authority_digest: context.authority_digest,
      decision_set_sha256: await hash(decisions, hashBytes),
      report_type: input.report_type,
      template_identity_sha256: await hash(chosen.template_identity, hashBytes),
    },
  };
}
export async function prepareReportBinding(scope, target, input, randomUUID, hashBytes = c.sha256) {
  const value = await prepare(scope, target, input, hashBytes, false);
  const request_id = randomUUID(),
    idempotency_key = randomUUID();
  need(uuid(request_id) && uuid(idempotency_key));
  const pending = pendingChecked(
    {
      contract_version: REPORT_BINDING_STORAGE_KEY,
      ...value.pins,
      request_id,
      idempotency_key,
      body_sha256: await hashBytes(new TextEncoder().encode(value.body)),
    },
    scope,
  );
  return Object.freeze({ pending, body: value.body });
}
export async function rebuildReportBinding(pending, scope, target, input, hashBytes = c.sha256) {
  const p = pendingChecked(pending, scope),
    value = await prepare(scope, target, input, hashBytes, true);
  for (const [k, v] of Object.entries(value.pins)) need(p[k] === v);
  need((await hashBytes(new TextEncoder().encode(value.body))) === p.body_sha256);
  return value.body;
}
export function reportBindingMutationPath(pending) {
  const p = pendingChecked(pending, pending);
  return `/cases/${p.case_id}/integrated-contexts/${p.report_context_id}/bindings`;
}
export async function parseReportBindingReceipt(raw, pending, body, hashBytes = c.sha256) {
  const p = pendingChecked(pending, pending);
  need(
    typeof body === 'string' && (await hashBytes(new TextEncoder().encode(body))) === p.body_sha256,
  );
  const command = c.raw(body);
  c.shape(command, [
    'contract_version',
    'report_context_id',
    'context_revision',
    'expected_authority_digest',
    'snapshot_id',
    'expected_content_digest',
    'association_decision_ids',
    'selection',
    'audience',
    'language',
    'report_type',
    'requested_template_identity',
  ]);
  need(
    command.contract_version === 'binding.integrated.create.v2' &&
      command.report_context_id === p.report_context_id &&
      c.integer(command.context_revision, true) === p.context_revision_decimal &&
      command.expected_authority_digest === p.context_authority_digest &&
      command.snapshot_id === p.snapshot_id &&
      command.expected_content_digest === p.snapshot_content_digest &&
      command.report_type === p.report_type &&
      (await hash(command.association_decision_ids, hashBytes)) === p.decision_set_sha256 &&
      (await hash(command.requested_template_identity, hashBytes)) === p.template_identity_sha256 &&
      c.canonical(command) === body,
  );
  const r = c.raw(raw);
  c.shape(r, ['binding_id', 'report_context_id', 'binding_digest', 'revision', 'status']);
  need(
    uuid(r.binding_id) &&
      r.report_context_id === p.report_context_id &&
      c.digest(r.binding_digest) &&
      c.integer(r.revision, true) === '1' &&
      r.status === 'proposed',
  );
  return c.display({
    binding_id: r.binding_id,
    report_context_id: r.report_context_id,
    binding_digest: r.binding_digest,
    revision_decimal: '1',
    status: r.status,
  });
}

// Standalone final DOCX download. Each range is a separate current-session
// request; bytes are only released for saving after every range assembles
// contiguously and the whole object matches the completed export SHA-256.
const STANDALONE_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const STANDALONE_MAX_SIZE = 25 * 1024 * 1024;
const STANDALONE_MAX_CHUNK = 65536;
const standaloneChunks = new WeakMap();

function standaloneHeader(headers, name) {
  if (headers && typeof headers.get === 'function') return headers.get(name);
  return headers?.[name.toLowerCase()] ?? headers?.[name] ?? null;
}

function standaloneEtag(item) {
  return `"standalone-export-v1.${item.artifact_sha256}"`;
}

function completedStandaloneExport(item) {
  need(
    item &&
      uuid(item.export_id) &&
      c.digest(item.artifact_sha256) &&
      item.status === 'completed' &&
      c.utc(item.completed_at),
  );
}

export function standaloneExportDownloadRequest(scope, item, offset = 0) {
  need(scope && uuid(scope.case_id));
  completedStandaloneExport(item);
  need(Number.isSafeInteger(offset) && offset >= 0 && offset < STANDALONE_MAX_SIZE);
  const end = Math.min(offset + STANDALONE_MAX_CHUNK - 1, STANDALONE_MAX_SIZE - 1);
  return Object.freeze({
    path: `/cases/${scope.case_id}/native-exports/${item.export_id}/download`,
    range: `bytes=${offset}-${end}`,
    if_match: standaloneEtag(item),
    max_bytes: STANDALONE_MAX_CHUNK,
  });
}

export function parseStandaloneExportChunk(data, headers, item, requestedOffset, httpStatus = 206) {
  completedStandaloneExport(item);
  need(httpStatus === 206);
  need(
    Number.isSafeInteger(requestedOffset) &&
      requestedOffset >= 0 &&
      requestedOffset < STANDALONE_MAX_SIZE,
  );
  const cache = standaloneHeader(headers, 'cache-control');
  need(
    typeof cache === 'string' &&
      cache.split(',').some((x) => x.trim().toLowerCase() === 'no-store') &&
      standaloneHeader(headers, 'content-type')?.split(';')[0].trim().toLowerCase() ===
        STANDALONE_DOCX &&
      standaloneHeader(headers, 'etag') === standaloneEtag(item),
  );
  const match = /^bytes (0|[1-9][0-9]*)-(0|[1-9][0-9]*)\/(0|[1-9][0-9]*)$/.exec(
    standaloneHeader(headers, 'content-range') || '',
  );
  need(match);
  const [start, end, total] = match.slice(1).map(Number);
  need(
    [start, end, total].every(Number.isSafeInteger) &&
      start === requestedOffset &&
      total >= 1 &&
      total <= STANDALONE_MAX_SIZE &&
      start <= end &&
      end < total &&
      end - start + 1 <= STANDALONE_MAX_CHUNK,
  );
  const isBuffer = Object.prototype.toString.call(data) === '[object ArrayBuffer]';
  const isView = ArrayBuffer.isView(data) && data.BYTES_PER_ELEMENT === 1;
  need(isBuffer || isView);
  const source = isBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  need(
    source.byteLength === end - start + 1 &&
      standaloneHeader(headers, 'content-length') === String(source.byteLength),
  );
  const chunk = Object.freeze({ start, end, total, data: source.slice() });
  standaloneChunks.set(chunk, { item, total });
  return chunk;
}

export async function assembleStandaloneExportChunks(values, item, hashBytes = c.sha256) {
  completedStandaloneExport(item);
  need(
    Array.isArray(values) &&
      values.length > 0 &&
      values.length <= Math.ceil(STANDALONE_MAX_SIZE / STANDALONE_MAX_CHUNK),
  );
  const first = standaloneChunks.get(values[0]);
  need(first && first.item === item);
  const output = new Uint8Array(first.total);
  let offset = 0;
  for (const chunk of values) {
    const pin = standaloneChunks.get(chunk);
    need(pin && pin.item === item && pin.total === first.total);
    need(chunk.start === offset && chunk.end === chunk.start + chunk.data.byteLength - 1);
    output.set(chunk.data, offset);
    offset = chunk.end + 1;
  }
  need(offset === output.byteLength && (await hashBytes(output)) === item.artifact_sha256);
  return output;
}
