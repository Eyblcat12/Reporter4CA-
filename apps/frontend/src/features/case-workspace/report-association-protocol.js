import { bytes, strictJSON, uuid } from './protocol.js';
import { reportContextCodec as c } from './draft-protocol.js';

export const REPORT_ASSOCIATION_STORAGE_KEY = 'report-association-pending-v1';
const details = new WeakSet();
const need = (value) => {
  if (!value) throw new Error('Invalid report association or recovery.');
};
const scopeKeys = ['workspace_id', 'customer_id', 'case_id'];
const relations = ['discovered_on', 'suspected_on', 'relevant_to', 'confirmed_on'];
const headerKeys = [
  'proposal_id',
  'report_context_id',
  'context_revision_decimal',
  'snapshot_id',
  'snapshot_content_digest',
  'asset_id',
  'asset_kind',
  'relation',
  'proposal_digest',
  'citation_set_digest',
  'created_at',
  'association_decision_id',
  'recorded_decision',
  'recorded_status',
  'status_revision_decimal',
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
  'operation',
  'report_context_id',
  'context_revision_decimal',
  'context_digest',
  'context_authority_digest',
  'proposal_id',
  'proposal_digest',
  'citation_set_digest',
  'asset_kind',
  'request_id',
  'idempotency_key',
  'body_sha256',
];
const identifier = (value) =>
  typeof value === 'string' &&
  value.length <= 128 &&
  /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value) &&
  !/[^A-Za-z0-9_.:-]/.test(value);
const hash = (value, hashBytes) => hashBytes(new TextEncoder().encode(c.canonical(value)));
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
function checkScope(value, scope) {
  c.shape(value, scopeKeys);
  c.scopeMatch(value, scope);
}
function refs(value) {
  c.array(value, identifier, 0, 1000);
  need(new Set(value).size === value.length);
}
function header(row) {
  c.shape(row, headerKeys);
  need(
    uuid(row.proposal_id) &&
      uuid(row.report_context_id) &&
      c.decimal(row.context_revision_decimal, true) &&
      uuid(row.snapshot_id) &&
      c.digest(row.snapshot_content_digest) &&
      uuid(row.asset_id) &&
      ['server', 'client'].includes(row.asset_kind) &&
      relations.includes(row.relation) &&
      c.digest(row.proposal_digest) &&
      c.digest(row.citation_set_digest) &&
      c.utc(row.created_at) &&
      /\.\d{6}Z$/.test(row.created_at),
  );
  need(
    (row.recorded_decision === 'pending' &&
      row.association_decision_id === null &&
      row.recorded_status === 'pending' &&
      row.status_revision_decimal === null) ||
      (row.recorded_decision === 'rejected' &&
        uuid(row.association_decision_id) &&
        row.recorded_status === 'rejected' &&
        row.status_revision_decimal === null) ||
      (row.recorded_decision === 'accepted' &&
        uuid(row.association_decision_id) &&
        ['active', 'revoked'].includes(row.recorded_status) &&
        c.decimal(row.status_revision_decimal, true)),
  );
  return true;
}
export function parseReportAssociationPage(value, scope) {
  c.shape(value, ['contract_version', 'scope', 'items', 'next_after']);
  checkScope(value.scope, scope);
  need(value.contract_version === 'case-association-proposal-index-page-v1');
  c.array(value.items, header, 0, 25);
  const ids = value.items.map((x) => x.proposal_id);
  need(ids.every((v, i) => !i || ids[i - 1] < v));
  need(
    value.next_after === null ||
      (uuid(value.next_after) && ids.length > 0 && value.next_after === ids.at(-1)),
  );
  need(bytes(JSON.stringify(value)) <= 1048576);
  return c.display(value);
}
export function reportAssociationDetailPath(scope, row) {
  need(
    scope &&
      uuid(scope.case_id) &&
      uuid(row?.proposal_id) &&
      c.digest(row.proposal_digest) &&
      c.digest(row.citation_set_digest),
  );
  return `/cases/${scope.case_id}/reporting/association-proposals/${row.proposal_id}?proposal_digest=${row.proposal_digest}&citation_set_digest=${row.citation_set_digest}`;
}
export async function parseReportAssociationDetail(raw, scope, row) {
  reportAssociationDetailPath(scope, row);
  const recovery = row?.contract_version === REPORT_ASSOCIATION_STORAGE_KEY;
  const pin = recovery ? pendingChecked(row, scope) : (header(row), c.display(row));
  need(!recovery || pin.operation === 'decision');
  const v = c.raw(raw);
  c.shape(v, [
    'contract_version',
    'scope',
    'header',
    'context_digest',
    'context_authority_digest',
    'asset',
    'supporting_citation_ids',
  ]);
  checkScope(v.scope, scope);
  header(v.header);
  need(
    v.contract_version === 'case-association-proposal-detail-v1' &&
      c.digest(v.context_digest) &&
      c.digest(v.context_authority_digest),
  );
  for (const k of [
    'proposal_id',
    'report_context_id',
    'context_revision_decimal',
    'snapshot_id',
    'snapshot_content_digest',
    'asset_kind',
    'proposal_digest',
    'citation_set_digest',
  ])
    need(v.header[k] === pin[k]);
  if (recovery)
    need(
      v.context_digest === pin.context_digest &&
        v.context_authority_digest === pin.context_authority_digest,
    );
  else for (const k of ['asset_id', 'relation', 'created_at']) need(v.header[k] === pin[k]);
  c.shape(v.asset, ['asset_id', 'asset_kind', 'hostname', 'ip', 'os']);
  need(v.asset.asset_id === v.header.asset_id && v.asset.asset_kind === v.header.asset_kind);
  for (const k of ['hostname', 'ip', 'os'])
    need(
      c.scalar(v.asset[k]) &&
        v.asset[k] === v.asset[k].normalize('NFC') &&
        Array.from(v.asset[k]).length <= 8000 &&
        bytes(v.asset[k]) <= 32768,
    );
  refs(v.supporting_citation_ids);
  const result = c.display(v);
  need((await hash(result.supporting_citation_ids, c.sha256)) === pin.citation_set_digest);
  details.add(result);
  return result;
}
function pendingChecked(p, scope) {
  const o = owner(scope, false);
  c.shape(p, fields);
  need(
    p.contract_version === REPORT_ASSOCIATION_STORAGE_KEY &&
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
  need(
    c.digest(p.snapshot_content_digest) &&
      c.decimal(p.context_revision_decimal, true) &&
      c.digest(p.context_digest) &&
      c.digest(p.context_authority_digest) &&
      ['server', 'client'].includes(p.asset_kind) &&
      c.digest(p.body_sha256),
  );
  if (p.operation === 'propose')
    need(p.proposal_id === null && p.proposal_digest === null && p.citation_set_digest === null);
  else
    need(
      p.operation === 'decision' &&
        uuid(p.proposal_id) &&
        c.digest(p.proposal_digest) &&
        c.digest(p.citation_set_digest),
    );
  return c.display(p);
}
export function parseReportAssociationPending(raw, scope) {
  return pendingChecked(strictJSON(raw, 16384), scope);
}
function prepareSync(scope, target, input, replay) {
  const o = owner(scope);
  need(target && ['propose', 'decision'].includes(target.operation));
  const snap = target.snapshot;
  need(
    snap &&
      snap.snapshot_id === o.snapshot_id &&
      snap.content_digest === o.snapshot_content_digest &&
      snap.content &&
      scopeKeys.every((k) => snap.content[k] === o[k]),
  );
  let contextId,
    revision,
    contextDigest,
    authorityDigest,
    proposalId = null,
    proposalDigest = null,
    citationDigest = null,
    assetKind,
    command;
  if (target.operation === 'propose') {
    c.shape(target, ['operation', 'context', 'snapshot']);
    const context = target.context;
    need(
      context &&
        context.scope &&
        scopeKeys.every((k) => context.scope[k] === o[k]) &&
        uuid(context.report_context_id) &&
        c.decimal(context.revision_decimal, true) &&
        c.decimal(context.current_revision_decimal, true) &&
        c.digest(context.context_digest) &&
        c.digest(context.authority_digest) &&
        (replay || context.revision_decimal === context.current_revision_decimal),
    );
    c.shape(input, ['asset_id', 'relation', 'supporting_citation_ids']);
    need(uuid(input.asset_id) && relations.includes(input.relation));
    refs(input.supporting_citation_ids);
    c.array(context.assets, () => true, 1, 1000);
    const asset = context.assets.find((a) => a.asset_id === input.asset_id);
    need(asset && ['server', 'client'].includes(asset.type));
    c.array(snap.content.citations, () => true, 1, 1000);
    const citations = new Map(snap.content.citations.map((x) => [x.id, x]));
    need(input.supporting_citation_ids.every((id) => citations.has(id)));
    if (['discovered_on', 'confirmed_on'].includes(input.relation))
      need(
        input.supporting_citation_ids.length > 0 &&
          input.supporting_citation_ids.every(
            (id) =>
              citations.get(id).asset_id === input.asset_id &&
              ['local_static', 'manual_import', 'analyst_observation'].includes(
                citations.get(id).source_type,
              ),
          ),
      );
    contextId = context.report_context_id;
    revision = context.revision_decimal;
    contextDigest = context.context_digest;
    authorityDigest = context.authority_digest;
    assetKind = asset.type;
    command = {
      report_context_id: contextId,
      context_revision: c.numericToken(revision, true),
      expected_authority_digest: authorityDigest,
      snapshot_id: o.snapshot_id,
      expected_content_digest: o.snapshot_content_digest,
      asset_id: input.asset_id,
      relation: input.relation,
      supporting_citation_ids: [...input.supporting_citation_ids],
    };
  } else {
    c.shape(target, ['operation', 'detail', 'snapshot']);
    const detail = target.detail;
    need(details.has(detail));
    const h = detail.header;
    need(
      scopeKeys.every((k) => detail.scope[k] === o[k]) &&
        h.snapshot_id === o.snapshot_id &&
        h.snapshot_content_digest === o.snapshot_content_digest &&
        (replay || h.recorded_decision === 'pending'),
    );
    c.shape(input, ['decision', 'reason', 'audience']);
    need(
      ['accepted', 'rejected'].includes(input.decision) &&
        ['internal', 'customer'].includes(input.audience) &&
        typeof input.reason === 'string',
    );
    const reason = input.reason.normalize('NFC');
    need(
      c.scalar(reason) &&
        !!reason.trim() &&
        Array.from(reason).length <= 8000 &&
        bytes(reason) <= 32768,
    );
    contextId = h.report_context_id;
    revision = h.context_revision_decimal;
    contextDigest = detail.context_digest;
    authorityDigest = detail.context_authority_digest;
    proposalId = h.proposal_id;
    proposalDigest = h.proposal_digest;
    citationDigest = h.citation_set_digest;
    assetKind = h.asset_kind;
    command = {
      proposal_id: proposalId,
      expected_proposal_digest: proposalDigest,
      expected_citation_set_digest: citationDigest,
      decision: input.decision,
      reason,
      audience: input.audience,
    };
  }
  const body = c.canonical(command);
  need(bytes(body) <= 2 * 1024 * 1024);
  return {
    o,
    body,
    pins: {
      operation: target.operation,
      report_context_id: contextId,
      context_revision_decimal: revision,
      context_digest: contextDigest,
      context_authority_digest: authorityDigest,
      proposal_id: proposalId,
      proposal_digest: proposalDigest,
      citation_set_digest: citationDigest,
      asset_kind: assetKind,
    },
  };
}
export async function prepareReportAssociation(
  scope,
  target,
  input,
  randomUUID,
  hashBytes = c.sha256,
) {
  const x = prepareSync(scope, target, input, false);
  const request_id = randomUUID(),
    idempotency_key = randomUUID();
  need(uuid(request_id) && uuid(idempotency_key));
  const body_sha256 = await hashBytes(new TextEncoder().encode(x.body));
  need(c.digest(body_sha256));
  return Object.freeze({
    pending: pendingChecked(
      {
        contract_version: REPORT_ASSOCIATION_STORAGE_KEY,
        ...x.o,
        ...x.pins,
        request_id,
        idempotency_key,
        body_sha256,
      },
      x.o,
    ),
    body: x.body,
  });
}
export async function rebuildReportAssociation(
  pending,
  scope,
  target,
  input,
  hashBytes = c.sha256,
) {
  const p = pendingChecked(pending, scope);
  const x = prepareSync(scope, target, input, true);
  for (const k of Object.keys(x.pins)) need(p[k] === x.pins[k]);
  need((await hashBytes(new TextEncoder().encode(x.body))) === p.body_sha256);
  return x.body;
}
export function reportAssociationMutationPath(pending) {
  const p = pendingChecked(pending, pending);
  return p.operation === 'propose'
    ? `/cases/${p.case_id}/integrated-contexts/${p.report_context_id}/association-proposals`
    : `/cases/${p.case_id}/integrated-association-proposals/${p.proposal_id}/decisions`;
}
export async function parseReportAssociationReceipt(raw, pending, body, hashBytes = c.sha256) {
  const p = pendingChecked(pending, pending);
  need(
    typeof body === 'string' && (await hashBytes(new TextEncoder().encode(body))) === p.body_sha256,
  );
  const command = c.raw(body);
  const r = c.raw(raw);
  if (p.operation === 'propose') {
    c.shape(command, [
      'report_context_id',
      'context_revision',
      'expected_authority_digest',
      'snapshot_id',
      'expected_content_digest',
      'asset_id',
      'relation',
      'supporting_citation_ids',
    ]);
    need(
      command.report_context_id === p.report_context_id &&
        c.integer(command.context_revision, true) === p.context_revision_decimal &&
        command.expected_authority_digest === p.context_authority_digest &&
        command.snapshot_id === p.snapshot_id &&
        command.expected_content_digest === p.snapshot_content_digest &&
        uuid(command.asset_id) &&
        relations.includes(command.relation),
    );
    refs(command.supporting_citation_ids);
    c.shape(r, ['proposal_id', 'proposal_digest', 'citation_set_digest']);
    need(uuid(r.proposal_id) && c.digest(r.proposal_digest) && c.digest(r.citation_set_digest));
    const digestBody = {
      workspace_id: p.workspace_id,
      customer_id: p.customer_id,
      case_id: p.case_id,
      report_context_id: p.report_context_id,
      context_revision: command.context_revision,
      context_digest: p.context_digest,
      context_authority_digest: p.context_authority_digest,
      snapshot_id: p.snapshot_id,
      snapshot_content_digest: p.snapshot_content_digest,
      asset_id: command.asset_id,
      asset_kind: p.asset_kind,
      relation: command.relation,
      supporting_citation_ids: command.supporting_citation_ids,
      created_by: p.principal_id,
    };
    need(
      (await hash(command.supporting_citation_ids, hashBytes)) === r.citation_set_digest &&
        (await hash(digestBody, hashBytes)) === r.proposal_digest,
    );
  } else {
    c.shape(command, [
      'proposal_id',
      'expected_proposal_digest',
      'expected_citation_set_digest',
      'decision',
      'reason',
      'audience',
    ]);
    need(
      command.proposal_id === p.proposal_id &&
        command.expected_proposal_digest === p.proposal_digest &&
        command.expected_citation_set_digest === p.citation_set_digest &&
        ['accepted', 'rejected'].includes(command.decision) &&
        ['internal', 'customer'].includes(command.audience),
    );
    c.shape(r, [
      'proposal_id',
      'proposal_digest',
      'citation_set_digest',
      'association_decision_id',
      'decision',
    ]);
    need(
      r.proposal_id === p.proposal_id &&
        r.proposal_digest === p.proposal_digest &&
        r.citation_set_digest === p.citation_set_digest &&
        uuid(r.association_decision_id) &&
        r.decision === command.decision,
    );
  }
  need(c.canonical(command) === body);
  return c.display(r);
}
