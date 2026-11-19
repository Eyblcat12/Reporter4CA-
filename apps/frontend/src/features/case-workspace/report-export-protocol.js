import { bytes, uuid } from './protocol.js';
import { reportContextCodec as c } from './draft-protocol.js';

const statusValues = [
  'queued',
  'transferring',
  'receipt_pending',
  'ready',
  'restricted',
  'blocked',
  'failed',
  'cancelled',
  'expired',
];
const types = ['full', 'server_only', 'client_only'];
const statuses = new WeakSet();
const chunks = new WeakMap();
const MAX_PAGE = 10;
const MAX_SIZE = 25 * 1024 * 1024;
const MAX_CHUNK = 65536;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const STATUS_CONTRACT = 'integrated-exact-export-status-v1';
const HISTORY_CONTRACT = 'integrated-exact-export-history-page-v1';
const SCOPE_PURPOSE = 'integrated-exact-export-history-scope-v1';

const need = (condition) => {
  if (!condition) throw new Error('Invalid integrated export response.');
};
const digest = (value) => c.digest(value);
const utc = (value) => c.utc(value);
const integer = (value, positive = true, maximum) => c.integer(value, positive, maximum);
const decimal = (value, positive = true) => c.decimal(value, positive);
const shape = c.shape;

function utcKey(value) {
  need(utc(value));
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z$/.exec(value);
  need(match);
  return `${match[1]}.${(match[2] || '').padEnd(6, '0')}Z`;
}

function scopeCheck(scope) {
  shape(scope, ['workspace_id', 'customer_id', 'case_id']);
  need(uuid(scope.workspace_id) && uuid(scope.customer_id) && uuid(scope.case_id));
}

function parseStatusValue(value) {
  shape(value, [
    'contract_version',
    'export_id',
    'artifact_id',
    'artifact_revision',
    'artifact_sha256',
    'report_type',
    'status',
    'state_revision',
    'grant_status',
    'original_authorization_deadline',
    'created_at',
    'observed_at',
    'attempt_no',
    'max_attempts',
    'next_available_at',
    'ready_at',
    'acceptance_kind',
    'candidate_only',
    'release_certified',
  ]);
  need(
    value.contract_version === STATUS_CONTRACT &&
      uuid(value.export_id) &&
      uuid(value.artifact_id) &&
      integer(value.artifact_revision) &&
      integer(value.state_revision) &&
      digest(value.artifact_sha256) &&
      types.includes(value.report_type) &&
      statusValues.includes(value.status) &&
      ['active', 'revoked', 'expired'].includes(value.grant_status) &&
      utc(value.original_authorization_deadline) &&
      utc(value.created_at) &&
      utc(value.observed_at) &&
      utc(value.next_available_at) &&
      (value.ready_at === null || utc(value.ready_at)) &&
      decimal(integer(value.attempt_no, false, '10'), false, '10') &&
      decimal(integer(value.max_attempts, true, '10'), true, '10') &&
      Number(integer(value.attempt_no, false, '10')) <=
        Number(integer(value.max_attempts, true, '10')) &&
      (value.acceptance_kind === null || ['ordinary', 'adopted'].includes(value.acceptance_kind)) &&
      value.candidate_only === true &&
      value.release_certified === false,
  );
  if (value.status === 'ready') need(value.ready_at !== null);
  const result = {
    ...c.display(value),
    artifact_revision_decimal: integer(value.artifact_revision),
    state_revision_decimal: integer(value.state_revision),
    attempt_no: Number(integer(value.attempt_no, false, '10')),
    max_attempts: Number(integer(value.max_attempts, true, '10')),
  };
  delete result.artifact_revision;
  delete result.state_revision;
  Object.freeze(result);
  statuses.add(result);
  return result;
}

export function parseIntegratedExportStatus(raw) {
  need(typeof raw === 'string' && bytes(raw) <= 8192);
  return parseStatusValue(c.raw(raw));
}

function decodeCursor(token) {
  need(
    typeof token === 'string' &&
      token.length > 0 &&
      token.length <= 768 &&
      /^[A-Za-z0-9_-]+$/.test(token),
  );
  const base64 =
    token.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (token.length % 4)) % 4);
  const binary = atob(base64);
  need(btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '') === token);
  const bytesValue = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytesValue);
  const cursor = c.raw(text);
  shape(cursor, [
    'contract_version',
    'scope_digest',
    'as_of',
    'before_created_at',
    'before_export_id',
  ]);
  need(
    cursor.contract_version === 'integrated-exact-export-history-cursor-v1' &&
      digest(cursor.scope_digest),
  );
  need(utc(cursor.as_of) && utc(cursor.before_created_at) && uuid(cursor.before_export_id));
  need(utcKey(cursor.before_created_at) <= utcKey(cursor.as_of));
  need(c.canonical(cursor) === text);
  return { cursor, bytes: bytesValue };
}

async function expectedScopeDigest(scope, principalId, hashBytes) {
  need(uuid(principalId));
  return hashBytes(
    new TextEncoder().encode(
      c.canonical({
        purpose: SCOPE_PURPOSE,
        scope: {
          workspace_id: scope.workspace_id,
          customer_id: scope.customer_id,
          case_id: scope.case_id,
        },
        requester_id: principalId,
      }),
    ),
  );
}

export async function parseIntegratedExportHistory(raw, scope, principalId, hashBytes = c.sha256) {
  scopeCheck(scope);
  need(typeof raw === 'string' && bytes(raw) <= 65536);
  const value = c.raw(raw);
  shape(value, [
    'contract_version',
    'as_of',
    'observed_at',
    'items',
    'next_cursor',
    'has_more',
    'candidate_only',
    'release_certified',
  ]);
  need(value.contract_version === HISTORY_CONTRACT && utc(value.as_of) && utc(value.observed_at));
  need(utcKey(value.as_of) <= utcKey(value.observed_at));
  need(value.candidate_only === true && value.release_certified === false);
  need(Array.isArray(value.items) && value.items.length <= MAX_PAGE);
  const items = value.items.map(parseStatusValue);
  const ids = items.map((item) => item.export_id);
  need(new Set(ids).size === ids.length);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    need(item.observed_at === value.observed_at && utcKey(item.created_at) <= utcKey(value.as_of));
    if (i) {
      const prior = items[i - 1];
      need(
        utcKey(prior.created_at) > utcKey(item.created_at) ||
          (utcKey(prior.created_at) === utcKey(item.created_at) &&
            prior.export_id > item.export_id),
      );
    }
  }
  need(typeof value.has_more === 'boolean' && value.has_more === (value.next_cursor !== null));
  let nextCursor = null;
  if (value.next_cursor !== null) {
    need(value.has_more && items.length > 0);
    const decoded = decodeCursor(value.next_cursor);
    const { cursor } = decoded;
    need(
      cursor.as_of === value.as_of &&
        cursor.before_created_at === items.at(-1).created_at &&
        cursor.before_export_id === items.at(-1).export_id &&
        cursor.scope_digest === (await expectedScopeDigest(scope, principalId, hashBytes)),
    );
    nextCursor = value.next_cursor;
  }
  return Object.freeze({
    contract_version: value.contract_version,
    as_of: value.as_of,
    observed_at: value.observed_at,
    items: Object.freeze(items),
    next_cursor: nextCursor,
    has_more: value.has_more,
    candidate_only: true,
    release_certified: false,
  });
}

export function integratedExportHistoryPath(scope, { limit = MAX_PAGE, cursor = null } = {}) {
  scopeCheck(scope);
  need(Number.isInteger(limit) && limit >= 1 && limit <= MAX_PAGE);
  if (cursor !== null) decodeCursor(cursor);
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor !== null) query.set('cursor', cursor);
  return `/cases/${scope.case_id}/integrated-exact-exports?${query}`;
}

export function integratedExportStatusPath(scope, exportId) {
  scopeCheck(scope);
  need(uuid(exportId));
  return `/cases/${scope.case_id}/integrated-exact-exports/${exportId}/metadata`;
}

function header(headers, name) {
  if (headers && typeof headers.get === 'function') return headers.get(name);
  const key = name.toLowerCase();
  return headers?.[key] ?? headers?.[name] ?? null;
}

function privateResponse(headers, mime) {
  const cache = header(headers, 'cache-control');
  need(
    typeof cache === 'string' &&
      cache.split(',').some((x) => x.trim().toLowerCase() === 'no-store'),
  );
  need(header(headers, 'content-type')?.split(';')[0].trim().toLowerCase() === mime);
}

function exportEtag(status) {
  return `"integrated-exact-export-v1.${status.state_revision_decimal}.${status.artifact_sha256}"`;
}

function rangeHeader(value) {
  const match = /^bytes (0|[1-9][0-9]*)-(0|[1-9][0-9]*)\/(0|[1-9][0-9]*)$/.exec(value || '');
  need(match);
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  need(Number.isSafeInteger(start) && Number.isSafeInteger(end) && Number.isSafeInteger(total));
  need(
    total >= 1 && total <= MAX_SIZE && start <= end && end < total && end - start + 1 <= MAX_CHUNK,
  );
  return { start, end, total };
}

export function integratedExportDownloadRequest(scope, status, offset = 0) {
  scopeCheck(scope);
  need(statuses.has(status) && status.status === 'ready');
  need(Number.isSafeInteger(offset) && offset >= 0 && offset <= MAX_SIZE - 1);
  const end = Math.min(offset + MAX_CHUNK - 1, MAX_SIZE - 1);
  return Object.freeze({
    path: `/cases/${scope.case_id}/integrated-exact-exports/${status.export_id}/download`,
    range: `bytes=${offset}-${end}`,
    if_match: exportEtag(status),
    max_bytes: MAX_CHUNK,
  });
}

export function parseIntegratedExportChunk(
  data,
  headers,
  status,
  requestedOffset,
  httpStatus = 206,
) {
  need(statuses.has(status) && status.status === 'ready');
  need(httpStatus === 206);
  need(Number.isSafeInteger(requestedOffset) && requestedOffset >= 0 && requestedOffset < MAX_SIZE);
  privateResponse(headers, DOCX);
  const etag = exportEtag(status);
  need(header(headers, 'etag') === etag);
  const span = rangeHeader(header(headers, 'content-range'));
  need(span.start === requestedOffset);
  const isBuffer = Object.prototype.toString.call(data) === '[object ArrayBuffer]';
  const isView = ArrayBuffer.isView(data) && data.BYTES_PER_ELEMENT === 1;
  need(isBuffer || isView);
  const source = isBuffer
    ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  need(source.byteLength === span.end - span.start + 1);
  need(header(headers, 'content-length') === String(source.byteLength));
  const chunk = Object.freeze({
    start: span.start,
    end: span.end,
    total: span.total,
    data: source.slice(),
  });
  chunks.set(chunk, { status, etag, total: span.total });
  return chunk;
}

export async function assembleIntegratedExportChunks(values, status, hashBytes = c.sha256) {
  need(statuses.has(status) && status.status === 'ready');
  need(
    Array.isArray(values) && values.length > 0 && values.length <= Math.ceil(MAX_SIZE / MAX_CHUNK),
  );
  const identity = chunks.get(values[0]);
  need(identity && identity.status === status && identity.etag === exportEtag(status));
  const output = new Uint8Array(identity.total);
  let offset = 0;
  for (const chunk of values) {
    const pin = chunks.get(chunk);
    need(
      pin && pin.status === status && pin.etag === identity.etag && pin.total === identity.total,
    );
    need(chunk.start === offset && chunk.end === chunk.start + chunk.data.byteLength - 1);
    output.set(chunk.data, offset);
    offset = chunk.end + 1;
  }
  need(offset === output.byteLength && (await hashBytes(output)) === status.artifact_sha256);
  return output;
}
