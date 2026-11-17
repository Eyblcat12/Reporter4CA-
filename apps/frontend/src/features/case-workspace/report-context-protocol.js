import { bytes, strictJSON, uuid } from './protocol.js';
import { reportContextCodec as c } from './draft-protocol.js';

export const REPORT_CONTEXT_STORAGE_KEY = 'report-context-pending-v1';
const bases = new WeakMap();
const need = (v) => {
  if (!v) throw new Error('Invalid report context or recovery.');
};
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
  'base_revision_decimal',
  'expected_authority_digest',
  'request_id',
  'idempotency_key',
  'body_sha256',
];
const scopeKeys = ['workspace_id', 'customer_id', 'case_id'];
function scopeOf(scope, full = true) {
  need(scope && uuid(scope.workspace_id) && uuid(scope.principal_id));
  const url = new URL(scope.origin);
  need(
    url.origin === scope.origin &&
      !url.username &&
      !url.password &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))),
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
function text(v, nonempty = false) {
  return (
    typeof v === 'string' &&
    v === v.normalize('NFC') &&
    Array.from(v).length <= 8000 &&
    bytes(v) <= 32768 &&
    (!nonempty || !!v.trim()) &&
    !Array.from(v).some((ch) => {
      const n = ch.codePointAt(0);
      return (n >= 0xd800 && n <= 0xdfff) || (n < 32 && ![9, 10, 13].includes(n));
    })
  );
}
function displayFields(v) {
  c.shape(v, ['title', 'organization', 'assessment_date']);
  need(
    text(v.title, true) &&
      text(v.organization) &&
      text(v.assessment_date) &&
      /^\d{4}-\d{2}-\d{2}$/.test(v.assessment_date),
  );
  const [y, m, d] = v.assessment_date.split('-').map(Number);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  need(
    y >= 1 &&
      m >= 1 &&
      m <= 12 &&
      d >= 1 &&
      d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1],
  );
}
function legacy(v) {
  need(typeof v === 'string' && bytes(v) <= 32768);
  const obj = strictJSON(v, 32768);
  need(obj && typeof obj === 'object' && !Array.isArray(obj));
  need(
    !['asset_id', 'workspace_id', 'customer_id', 'type', 'hostname', 'ip', 'os'].some((k) =>
      Object.hasOwn(obj, k),
    ),
  );
}
function rowFields(row, scope) {
  c.shape(row, [
    'asset_id',
    'workspace_id',
    'customer_id',
    'type',
    'hostname',
    'ip',
    'os',
    'legacy_payload_json',
  ]);
  need(
    uuid(row.asset_id) &&
      row.workspace_id === scope.workspace_id &&
      row.customer_id === scope.customer_id &&
      ['server', 'client'].includes(row.type) &&
      text(row.hostname) &&
      text(row.ip) &&
      text(row.os),
  );
  legacy(row.legacy_payload_json);
}
function canonicalHash(v, hash) {
  return hash(new TextEncoder().encode(c.canonical(v)));
}
function digestCheck(value) {
  need(c.digest(value));
  return value;
}
function contextFrom(detail) {
  return {
    report_context_id: detail.report_context_id,
    revision: c.numericToken(detail.revision_decimal, true),
    workspace_id: detail.scope.workspace_id,
    customer_id: detail.scope.customer_id,
    report_type: 'full',
    rows: detail.assets,
  };
}
export function parseReportContextPage(value, scope) {
  c.shape(value, ['contract_version', 'scope', 'items', 'next_after']);
  checkScope(value.scope, scope);
  need(value.contract_version === 'case-report-context-index-page-v1');
  c.array(
    value.items,
    (row) => {
      c.shape(row, [
        'report_context_id',
        'revision_decimal',
        'context_digest',
        'authority_digest',
        'asset_count',
        'created_at',
      ]);
      need(
        uuid(row.report_context_id) &&
          c.decimal(row.revision_decimal, true) &&
          c.digest(row.context_digest) &&
          c.digest(row.authority_digest) &&
          Number.isInteger(row.asset_count) &&
          row.asset_count >= 1 &&
          row.asset_count <= 1000 &&
          c.utc(row.created_at) &&
          /\.\d{6}Z$/.test(row.created_at),
      );
    },
    0,
    25,
  );
  const ids = value.items.map((x) => x.report_context_id);
  need(ids.every((id, i) => i === 0 || ids[i - 1] < id));
  need(
    value.next_after === null ||
      (uuid(value.next_after) && ids.length > 0 && value.next_after === ids.at(-1)),
  );
  need(bytes(JSON.stringify(value)) <= 1048576);
  return c.display(value);
}
export function reportContextDetailPath(scope, pins) {
  need(
    scope &&
      uuid(scope.case_id) &&
      uuid(pins?.report_context_id) &&
      c.decimal(pins.revision_decimal, true) &&
      c.digest(pins.authority_digest),
  );
  return `/cases/${scope.case_id}/reporting/report-contexts/${pins.report_context_id}?revision=${pins.revision_decimal}&authority_digest=${pins.authority_digest}`;
}
export async function parseReportContextDetail(raw, scope, pins) {
  reportContextDetailPath(scope, pins);
  const v = c.raw(raw);
  c.shape(v, [
    'contract_version',
    'scope',
    'report_context_id',
    'revision_decimal',
    'current_revision_decimal',
    'context_digest',
    'authority_digest',
    'display',
    'assets',
  ]);
  checkScope(v.scope, scope);
  need(
    v.contract_version === 'case-report-context-detail-v1' &&
      v.report_context_id === pins.report_context_id &&
      v.revision_decimal === pins.revision_decimal &&
      v.authority_digest === pins.authority_digest &&
      c.decimal(v.current_revision_decimal, true) &&
      BigInt(v.revision_decimal) <= BigInt(v.current_revision_decimal) &&
      c.digest(v.context_digest) &&
      c.digest(v.authority_digest),
  );
  displayFields(v.display);
  c.array(v.assets, (r) => rowFields(r, scope), 1, 1000);
  need(new Set(v.assets.map((r) => r.asset_id)).size === v.assets.length);
  const result = c.display(v);
  const context = contextFrom(result);
  const hash = c.sha256;
  need(
    (await canonicalHash(context, hash)) === v.context_digest &&
      (await canonicalHash({ context, display: result.display }, hash)) === v.authority_digest,
  );
  bases.set(result, { scope: { ...v.scope }, raw: result });
  return result;
}
function validatePending(p, scope) {
  const owner = scopeOf(scope, false);
  c.shape(p, fields);
  need(
    p.contract_version === REPORT_CONTEXT_STORAGE_KEY &&
      ['origin', 'workspace_id', 'principal_id'].every((k) => p[k] === owner[k]),
  );
  for (const k of ['customer_id', 'case_id', 'snapshot_id', 'request_id', 'idempotency_key'])
    need(uuid(p[k]));
  for (const k of ['customer_id', 'case_id', 'snapshot_id', 'snapshot_content_digest'])
    if (scope[k] !== undefined) need(scope[k] === p[k]);
  need(c.digest(p.snapshot_content_digest) && c.digest(p.body_sha256));
  if (p.operation === 'create')
    need(
      p.report_context_id === null &&
        p.base_revision_decimal === null &&
        p.expected_authority_digest === null,
    );
  else
    need(
      p.operation === 'save' &&
        uuid(p.report_context_id) &&
        c.decimal(p.base_revision_decimal, true, '9223372036854775806') &&
        c.digest(p.expected_authority_digest),
    );
  return c.display(p);
}
export function parseReportContextPending(raw, scope) {
  return validatePending(strictJSON(raw, 16384), scope);
}
function prepareSync(scope, base, input) {
  const owner = scopeOf(scope);
  c.shape(input, ['display', 'rows']);
  c.shape(input.display, ['title', 'organization', 'assessment_date']);
  const display = Object.fromEntries(
    Object.entries(input.display).map(([k, v]) => {
      need(typeof v === 'string');
      return [k, v.normalize('NFC')];
    }),
  );
  displayFields(display);
  c.array(input.rows, () => true, 1, 1000);
  let source = null;
  if (base !== null) {
    const record = bases.get(base);
    need(record && scopeKeys.every((k) => record.scope[k] === owner[k]));
    source = record.raw;
  }
  const prior = new Map((source?.assets ?? []).map((r) => [r.asset_id, r]));
  const seen = new Set();
  const rows = input.rows.map((r, i) => {
    c.shape(r, ['asset_id', 'type', 'hostname', 'ip', 'os']);
    need((r.asset_id === null || uuid(r.asset_id)) && ['server', 'client'].includes(r.type));
    const old = r.asset_id === null ? null : prior.get(r.asset_id);
    need(r.asset_id === null || (old && old.type === r.type && !seen.has(r.asset_id)));
    if (old) seen.add(r.asset_id);
    const out = { client_row_key: `row-${i + 1}`, asset_id: r.asset_id, type: r.type };
    for (const k of ['hostname', 'ip', 'os']) {
      need(typeof r[k] === 'string');
      out[k] = r[k].normalize('NFC');
      need(text(out[k]));
    }
    out.legacy_payload_json = old?.legacy_payload_json ?? '{}';
    return out;
  });
  const body = { display, rows };
  if (source)
    Object.assign(body, {
      report_context_id: source.report_context_id,
      base_revision: c.numericToken(source.revision_decimal, true, '9223372036854775806'),
      expected_authority_digest: source.authority_digest,
    });
  const encoded = c.canonical(body);
  need(bytes(encoded) <= 2 * 1024 * 1024);
  return { owner, source, body: encoded };
}
export async function prepareReportContext(scope, base, input, randomUUID, hashBytes = c.sha256) {
  const x = prepareSync(scope, base, input);
  const request_id = randomUUID(),
    idempotency_key = randomUUID();
  need(uuid(request_id) && uuid(idempotency_key));
  const body_sha256 = digestCheck(await hashBytes(new TextEncoder().encode(x.body)));
  const pending = validatePending(
    {
      contract_version: REPORT_CONTEXT_STORAGE_KEY,
      ...x.owner,
      operation: x.source ? 'save' : 'create',
      report_context_id: x.source?.report_context_id ?? null,
      base_revision_decimal: x.source?.revision_decimal ?? null,
      expected_authority_digest: x.source?.authority_digest ?? null,
      request_id,
      idempotency_key,
      body_sha256,
    },
    x.owner,
  );
  return Object.freeze({ pending, body: x.body });
}
export async function rebuildReportContext(pending, scope, base, input, hashBytes = c.sha256) {
  const p = validatePending(pending, scope);
  const x = prepareSync(scope, base, input);
  need(
    (x.source?.report_context_id ?? null) === p.report_context_id &&
      (x.source?.revision_decimal ?? null) === p.base_revision_decimal &&
      (x.source?.authority_digest ?? null) === p.expected_authority_digest &&
      (x.source ? 'save' : 'create') === p.operation,
  );
  need((await hashBytes(new TextEncoder().encode(x.body))) === p.body_sha256);
  return x.body;
}
export function reportContextMutationPath(pending) {
  pending = validatePending(pending, pending);
  need(uuid(pending.case_id));
  if (pending.operation === 'create') return `/cases/${pending.case_id}/integrated-contexts`;
  need(pending.operation === 'save' && uuid(pending.report_context_id));
  return `/cases/${pending.case_id}/integrated-contexts/${pending.report_context_id}/revisions`;
}
export async function parseReportContextReceipt(raw, pending, body, hashBytes = c.sha256) {
  const p = validatePending(pending, pending);
  need(
    typeof body === 'string' && (await hashBytes(new TextEncoder().encode(body))) === p.body_sha256,
  );
  const command = c.raw(body);
  c.shape(
    command,
    p.operation === 'create'
      ? ['display', 'rows']
      : ['display', 'rows', 'report_context_id', 'base_revision', 'expected_authority_digest'],
  );
  displayFields(command.display);
  c.array(
    command.rows,
    (row) => {
      c.shape(row, [
        'client_row_key',
        'asset_id',
        'type',
        'hostname',
        'ip',
        'os',
        'legacy_payload_json',
      ]);
      need(
        (row.asset_id === null || uuid(row.asset_id)) &&
          ['server', 'client'].includes(row.type) &&
          text(row.hostname) &&
          text(row.ip) &&
          text(row.os),
      );
      legacy(row.legacy_payload_json);
    },
    1,
    1000,
  );
  need(
    c.canonical(command) === body &&
      (p.operation === 'create'
        ? command.rows.every((row) => row.asset_id === null)
        : command.report_context_id === p.report_context_id &&
          c.integer(command.base_revision, true) === p.base_revision_decimal &&
          command.expected_authority_digest === p.expected_authority_digest),
  );
  need(command.rows.every((row, i) => row.client_row_key === `row-${i + 1}`));
  const receipt = c.raw(raw);
  c.shape(receipt, [
    'report_context_id',
    'revision',
    'context_digest',
    'authority_digest',
    'asset_mapping',
  ]);
  const revision = c.integer(receipt.revision, true);
  need(
    uuid(receipt.report_context_id) &&
      (p.operation === 'create'
        ? revision === '1'
        : receipt.report_context_id === p.report_context_id &&
          BigInt(revision) === BigInt(p.base_revision_decimal) + 1n) &&
      c.digest(receipt.context_digest) &&
      c.digest(receipt.authority_digest),
  );
  c.array(
    receipt.asset_mapping,
    (m) => {
      c.shape(m, ['client_row_key', 'asset_id']);
      need(uuid(m.asset_id));
    },
    1,
    1000,
  );
  need(
    receipt.asset_mapping.length === command.rows.length &&
      new Set(receipt.asset_mapping.map((x) => x.asset_id)).size === command.rows.length,
  );
  const rows = command.rows.map((row, i) => {
    const mapping = receipt.asset_mapping[i];
    need(
      mapping.client_row_key === row.client_row_key &&
        (row.asset_id === null || mapping.asset_id === row.asset_id),
    );
    return {
      asset_id: mapping.asset_id,
      workspace_id: p.workspace_id,
      customer_id: p.customer_id,
      type: row.type,
      hostname: row.hostname,
      ip: row.ip,
      os: row.os,
      legacy_payload_json: row.legacy_payload_json,
    };
  });
  const context = {
    report_context_id: receipt.report_context_id,
    revision: receipt.revision,
    workspace_id: p.workspace_id,
    customer_id: p.customer_id,
    report_type: 'full',
    rows,
  };
  need(
    (await canonicalHash(context, hashBytes)) === receipt.context_digest &&
      (await canonicalHash({ context, display: command.display }, hashBytes)) ===
        receipt.authority_digest,
  );
  return c.display({
    report_context_id: receipt.report_context_id,
    revision_decimal: revision,
    context_digest: receipt.context_digest,
    authority_digest: receipt.authority_digest,
    asset_mapping: receipt.asset_mapping,
  });
}
