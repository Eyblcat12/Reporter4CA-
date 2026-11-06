import { bytes, strictJSON, uuid } from './protocol.js';
import { parseDraftReceipt, parseDraftPage } from './draft-protocol.js';
export const REVIEW_STORAGE_KEY = 'report-draft-action-pending-v1';
const fields = [
  'contract_version',
  'origin',
  'workspace_id',
  'principal_id',
  'customer_id',
  'case_id',
  'draft_id',
  'analysis_unit_id',
  'analysis_revision_decimal',
  'draft_digest',
  'evidence_set_digest',
  'operation',
  'audience',
  'body_sha256',
  'request_id',
  'idempotency_key',
];
const need = (condition) => {
  if (!condition) throw new Error('Invalid review action or recovery.');
};
function shape(value, keys) {
  need(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      [Object.prototype, null].includes(Object.getPrototypeOf(value)),
  );
  const own = Reflect.ownKeys(value);
  need(
    own.length === keys.length && own.every((key) => typeof key === 'string' && keys.includes(key)),
  );
  need(
    Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (d) => d.enumerable && 'value' in d,
    ),
  );
}
const digest = (v) => typeof v === 'string' && v.length === 64 && /^[0-9a-f]{64}$/.test(v);
const revision = (v) =>
  typeof v === 'string' &&
  /^[1-9][0-9]{0,18}$/.test(v) &&
  !/[^0-9]/.test(v) &&
  (v.length < 19 || v <= '9223372036854775807');
function auth(scope) {
  need(scope && uuid(scope.workspace_id) && uuid(scope.principal_id));
  const url = new URL(scope.origin);
  need(
    url.origin === scope.origin &&
      !url.username &&
      !url.password &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))),
  );
}
function reasonValid(v) {
  return (
    v === null ||
    (typeof v === 'string' &&
      !!v.trim() &&
      v === v.normalize('NFC') &&
      Array.from(v).length <= 8000 &&
      !Array.from(v).some((c) => {
        const n = c.codePointAt(0);
        return (n >= 0xd800 && n <= 0xdfff) || (n < 32 && ![9, 10, 13].includes(n));
      }))
  );
}
export function copyReviewInput(input, operation) {
  shape(input, ['audience', 'reason', 'confirmed']);
  need(input.confirmed === true && reasonValid(input.reason));
  need(
    operation === 'submit'
      ? input.audience === null && input.reason === null
      : ['accept', 'reject'].includes(operation) &&
          ['internal', 'customer'].includes(input.audience) &&
          (operation !== 'reject' || input.reason !== null),
  );
  return Object.freeze({ audience: input.audience, reason: input.reason, confirmed: true });
}
function bodyFor(pending, input) {
  const prefix = `{"draft_id":${JSON.stringify(pending.draft_id)},"analysis_revision":${pending.analysis_revision_decimal},"draft_digest":${JSON.stringify(pending.draft_digest)},"evidence_set_digest":${JSON.stringify(pending.evidence_set_digest)}`;
  const body =
    prefix +
    (pending.operation === 'submit'
      ? '}'
      : `,"decision":${JSON.stringify(pending.operation === 'accept' ? 'accepted' : 'rejected')},"audience":${JSON.stringify(input.audience)},"reason":${JSON.stringify(input.reason)}}`);
  need(bytes(body) <= 8192);
  return body;
}
const defaultHash = async (bytes) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
export function parseReviewPending(raw, scope) {
  auth(scope);
  const value = strictJSON(raw, 16384);
  shape(value, fields);
  need(
    value.contract_version === 'report-draft-action-pending-v1' &&
      value.origin === scope.origin &&
      value.workspace_id === scope.workspace_id &&
      value.principal_id === scope.principal_id,
  );
  for (const key of [
    'customer_id',
    'case_id',
    'draft_id',
    'analysis_unit_id',
    'request_id',
    'idempotency_key',
  ])
    need(uuid(value[key]));
  for (const key of ['customer_id', 'case_id'])
    if (scope[key] !== undefined) need(value[key] === scope[key]);
  need(
    revision(value.analysis_revision_decimal) &&
      digest(value.draft_digest) &&
      digest(value.evidence_set_digest) &&
      digest(value.body_sha256),
  );
  need(
    value.operation === 'submit'
      ? value.audience === null
      : ['accept', 'reject'].includes(value.operation) &&
          ['internal', 'customer'].includes(value.audience),
  );
  return Object.freeze(value);
}
export async function prepareReviewAction(
  scope,
  row,
  operation,
  input,
  randomUUID,
  hashBytes = defaultHash,
) {
  auth(scope);
  need(
    uuid(scope.customer_id) &&
      uuid(scope.case_id) &&
      typeof randomUUID === 'function' &&
      typeof hashBytes === 'function',
  );
  // Validate the actual recorded row before any serialization drops unknown fields.
  shape(row, [
    'draft_id',
    'analysis_unit_id',
    'analysis_revision_decimal',
    'draft_digest',
    'evidence_set_digest',
    'recorded_state',
    'created_at',
  ]);
  parseDraftPage(
    {
      contract_version: 'case-draft-index-page-v1',
      scope: {
        workspace_id: scope.workspace_id,
        customer_id: scope.customer_id,
        case_id: scope.case_id,
      },
      items: [row],
      next_after: null,
    },
    scope,
  );
  const copied = copyReviewInput(input, operation);
  const pending = {
    contract_version: 'report-draft-action-pending-v1',
    origin: scope.origin,
    workspace_id: scope.workspace_id,
    principal_id: scope.principal_id,
    customer_id: scope.customer_id,
    case_id: scope.case_id,
    draft_id: row.draft_id,
    analysis_unit_id: row.analysis_unit_id,
    analysis_revision_decimal: row.analysis_revision_decimal,
    draft_digest: row.draft_digest,
    evidence_set_digest: row.evidence_set_digest,
    operation,
    audience: copied.audience,
    body_sha256: null,
    request_id: randomUUID(),
    idempotency_key: randomUUID(),
  };
  const body = bodyFor(pending, copied);
  pending.body_sha256 = await hashBytes(new TextEncoder().encode(body));
  return Object.freeze({
    pending: parseReviewPending(JSON.stringify(pending), { ...scope }),
    body,
  });
}
export async function reviewActionBody(pending, input, hashBytes = defaultHash) {
  // Pending comes from closed storage parser; validate it again before a network use.
  shape(pending, fields);
  const safe = parseReviewPending(JSON.stringify(pending), pending),
    copied = copyReviewInput(input, safe.operation);
  need(copied.audience === safe.audience && typeof hashBytes === 'function');
  const body = bodyFor(safe, copied),
    hash = await hashBytes(new TextEncoder().encode(body));
  need(digest(hash) && hash === safe.body_sha256);
  return body;
}
export function reviewActionPath(pending) {
  shape(pending, fields);
  parseReviewPending(JSON.stringify(pending), pending);
  return `/cases/${pending.case_id}/drafts/${pending.draft_id}/${pending.operation === 'submit' ? 'submissions' : 'decisions'}`;
}
export function parseReviewActionReceipt(raw, pending) {
  shape(pending, fields);
  parseReviewPending(JSON.stringify(pending), pending);
  need(typeof raw === 'string' && bytes(raw) <= 65536);
  if (pending.operation === 'submit') {
    const pins = Object.fromEntries(
      ['draft_id', 'analysis_revision_decimal', 'draft_digest', 'evidence_set_digest'].map((k) => [
        k,
        pending[k],
      ]),
    );
    const value = parseDraftReceipt(raw, pins);
    need(value.state === 'in_review');
    return value;
  }
  const value = strictJSON(raw, 65536);
  shape(value, ['approval_id', 'draft_id', 'decision', 'snapshot_id', 'content_digest']);
  need(
    uuid(value.approval_id) &&
      value.draft_id === pending.draft_id &&
      value.decision === (pending.operation === 'accept' ? 'accepted' : 'rejected'),
  );
  need(
    pending.operation === 'accept'
      ? uuid(value.snapshot_id) && digest(value.content_digest)
      : value.snapshot_id === null && value.content_digest === null,
  );
  return Object.freeze(value);
}
