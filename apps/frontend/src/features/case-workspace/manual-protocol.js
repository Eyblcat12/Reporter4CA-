import { bytes as utf8Size, strictJSON, uuid } from './protocol.js';

export const MANUAL_STORAGE_KEY = 'report-manual-evidence-pending-v1';
const CAPTURE = 'manual-evidence-capture-v2';
const MAX_INT64 = '9223372036854775807';
const TEXT_LIMIT = 2 * 1024 * 1024;
const JSON_LIMIT = 20 * 1024 * 1024;
const COMMAND_LIMIT = 128 * 1024;
const PENDING_LIMIT = 256 * 1024;
const decisions = ['allowed', 'denied', 'unknown'];
const origins = ['provider_export', 'local_export', 'analyst_file', 'unknown'];
const actions = [
  'derive',
  'external_export',
  'internal_export',
  'lookup',
  'model_send',
  'retain_raw',
];
const need = (condition) => {
  if (!condition) throw new Error('Invalid manual evidence response or command.');
};
function shape(value, keys) {
  need(value && typeof value === 'object' && !Array.isArray(value));
  need([Object.prototype, null].includes(Object.getPrototypeOf(value)));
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
const digest = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) && value.length === 64;
const identifier = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) &&
  !/[^A-Za-z0-9_.:-]/.test(value);
function decimal(value, positive = false, maximum = MAX_INT64) {
  return (
    typeof value === 'string' &&
    /^(?:0|[1-9][0-9]*)$/.test(value) &&
    !/[^0-9]/.test(value) &&
    (value.length < maximum.length || (value.length === maximum.length && value <= maximum)) &&
    (!positive || value !== '0')
  );
}
function text(value, max = 256) {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value === value.normalize('NFC') &&
    Array.from(value).length <= max &&
    !Array.from(value).some((char) => {
      const n = char.codePointAt(0);
      return (n >= 0xd800 && n <= 0xdfff) || (n < 32 && ![9, 10, 13].includes(n));
    })
  );
}
const nullable = (value, check) => value === null || check(value);
function utc(value) {
  if (value === null) return true;
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?Z$/.exec(value);
  if (!match || match[0] !== value) return false;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return (
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= days[month - 1] &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  );
}
function list(value, maximum, check) {
  need(
    Array.isArray(value) && value.length <= maximum && Object.keys(value).length === value.length,
  );
  for (const row of value) need(check(row));
}
function uniqueTexts(value) {
  list(value, 1000, text);
  need(new Set(value).size === value.length);
}
function retention(value) {
  shape(value, [
    'decision',
    'basis_ref',
    'max_duration_seconds_decimal',
    'expires_at',
    'reviewed_no_expiry',
    'max_bytes_decimal',
  ]);
  need(
    decisions.includes(value.decision) &&
      nullable(value.basis_ref, text) &&
      utc(value.expires_at) &&
      nullable(value.max_duration_seconds_decimal, (v) => decimal(v, true, '2147483647')) &&
      nullable(value.max_bytes_decimal, decimal) &&
      typeof value.reviewed_no_expiry === 'boolean' &&
      (!value.reviewed_no_expiry ||
        (value.max_duration_seconds_decimal === null && value.expires_at === null)),
  );
  return true;
}
function controls(value) {
  shape(value, [
    'controls_id',
    'version_decimal',
    'body_digest',
    'reviewed_at',
    'basis_ref',
    'raw',
    'derived',
  ]);
  need(
    identifier(value.controls_id) &&
      decimal(value.version_decimal, true) &&
      digest(value.body_digest) &&
      utc(value.reviewed_at) &&
      nullable(value.basis_ref, text),
  );
  retention(value.raw);
  retention(value.derived);
}
function basisItem(value) {
  shape(value, [
    'policy_id',
    'policy_version_decimal',
    'policy_digest',
    'classification',
    'purpose',
    'allowed_audiences',
    'actions',
    'reviewed_at',
    'contract_ref',
    'revoked_at',
    'controls',
  ]);
  need(
    identifier(value.policy_id) &&
      decimal(value.policy_version_decimal, true) &&
      digest(value.policy_digest) &&
      text(value.classification) &&
      text(value.purpose) &&
      utc(value.reviewed_at) &&
      utc(value.revoked_at) &&
      nullable(value.contract_ref, text),
  );
  uniqueTexts(value.allowed_audiences);
  list(value.actions, 6, (row) => {
    shape(row, [
      'action',
      'decision',
      'max_bytes_decimal',
      'destination_allowlist',
      'evidence_ref',
      'valid_until',
    ]);
    need(
      actions.includes(row.action) &&
        decisions.includes(row.decision) &&
        nullable(row.max_bytes_decimal, decimal) &&
        nullable(row.evidence_ref, text) &&
        utc(row.valid_until),
    );
    uniqueTexts(row.destination_allowlist);
    return true;
  });
  need(value.actions.every((row, i) => i === 0 || value.actions[i - 1].action < row.action));
  if (value.controls !== null) controls(value.controls);
  return value;
}
// UI hint for a new import only: a null result is not source or actor authority.
export function manualImportBlockReason(row, now) {
  basisItem(row);
  need(typeof now === 'number' && Number.isFinite(now));
  const atOrBefore = (value) => {
    const fraction = /\.(\d{1,6})Z$/.exec(value)?.[1] ?? '';
    const subMillisecond = Number(fraction.padEnd(6, '0').slice(3)) / 1000;
    return Date.parse(value) - now <= -subMillisecond;
  };
  if (row.reviewed_at === null || !atOrBefore(row.reviewed_at) || row.contract_ref === null)
    return 'The observed source policy has no current review and contract reference.';
  if (row.revoked_at !== null && atOrBefore(row.revoked_at))
    return 'The observed source policy is revoked.';
  const rawAction = row.actions.find((entry) => entry.action === 'retain_raw');
  if (!rawAction || rawAction.decision !== 'allowed')
    return 'The observed source terms do not allow raw retention.';
  if (rawAction.evidence_ref === null)
    return 'The observed raw-retention action has no supporting reference.';
  if (rawAction.valid_until !== null && atOrBefore(rawAction.valid_until))
    return 'The observed raw-retention action has expired.';
  if (rawAction.max_bytes_decimal === '0')
    return 'The observed raw-retention action permits no file bytes.';
  // Custody supplies no destination; a nonempty action allowlist therefore refuses it.
  if (rawAction.destination_allowlist.length > 0)
    return 'The observed raw-retention destinations exclude this manual capture.';
  const controls = row.controls;
  if (controls === null) return 'The observed source policy has no retention controls.';
  if (
    controls.reviewed_at === null ||
    !atOrBefore(controls.reviewed_at) ||
    controls.basis_ref === null
  )
    return 'The observed retention controls have no current review and basis reference.';
  const raw = controls.raw;
  if (raw.decision !== 'allowed')
    return 'The observed retention controls do not allow raw retention.';
  if (raw.basis_ref === null) return 'The observed raw-retention rule has no basis reference.';
  if (raw.max_bytes_decimal === '0')
    return 'The observed raw-retention rule permits no file bytes.';
  if (raw.expires_at !== null && atOrBefore(raw.expires_at))
    return 'The observed raw-retention rule has expired.';
  if (
    raw.max_duration_seconds_decimal === null &&
    raw.expires_at === null &&
    !raw.reviewed_no_expiry
  )
    return 'The observed raw-retention term is unknown.';
  return null;
}
export function parseManualBasesPage(value, scope) {
  shape(value, ['contract_version', 'scope', 'items', 'next_after']);
  shape(value.scope, ['workspace_id', 'customer_id', 'case_id']);
  need(
    scope &&
      ['workspace_id', 'customer_id', 'case_id'].every(
        (k) => uuid(scope[k]) && scope[k] === value.scope[k],
      ) &&
      value.contract_version === 'case-manual-bases-page-v1',
  );
  list(value.items, 25, (row) => !!basisItem(row));
  const ids = value.items.map((row) => row.policy_id);
  need(ids.every((id, i) => i === 0 || ids[i - 1] < id));
  need(
    value.next_after === null ||
      (identifier(value.next_after) && ids.length > 0 && value.next_after === ids.at(-1)),
  );
  need(utf8Size(JSON.stringify(value)) <= 1024 * 1024);
  return value;
}
function authScope(scope) {
  need(
    scope &&
      uuid(scope.workspace_id) &&
      uuid(scope.principal_id) &&
      typeof scope.origin === 'string',
  );
  const url = new URL(scope.origin);
  need(
    ['http:', 'https:'].includes(url.protocol) &&
      url.origin === scope.origin &&
      !url.username &&
      !url.password,
  );
}
function metadata(value) {
  shape(value, [
    'source_name',
    'origin',
    'import_label',
    'original_source_name',
    'subject_sha256',
    'attribution',
  ]);
  need(
    text(value.source_name, 8000) &&
      origins.includes(value.origin) &&
      text(value.import_label, 512) &&
      nullable(value.original_source_name, (v) => text(v, 256)) &&
      nullable(value.subject_sha256, digest) &&
      nullable(value.attribution, (v) => text(v, 8000)),
  );
  need(utf8Size(JSON.stringify(value)) <= 65536);
  return {
    source_name: value.source_name,
    origin: value.origin,
    import_label: value.import_label,
    original_source_name: value.original_source_name,
    subject_sha256: value.subject_sha256,
    attribution: value.attribution,
  };
}
function pins(value) {
  shape(value, [
    'policy_id',
    'policy_version_decimal',
    'policy_digest',
    'controls_id',
    'controls_version_decimal',
    'controls_digest',
  ]);
  need(
    identifier(value.policy_id) &&
      decimal(value.policy_version_decimal, true) &&
      digest(value.policy_digest) &&
      identifier(value.controls_id) &&
      decimal(value.controls_version_decimal, true) &&
      digest(value.controls_digest),
  );
  return {
    policy_id: value.policy_id,
    policy_version_decimal: value.policy_version_decimal,
    policy_digest: value.policy_digest,
    controls_id: value.controls_id,
    controls_version_decimal: value.controls_version_decimal,
    controls_digest: value.controls_digest,
  };
}
function mediaLimit(mediaType) {
  need(['text/plain', 'application/json'].includes(mediaType));
  return mediaType === 'text/plain' ? TEXT_LIMIT : JSON_LIMIT;
}
function command(value) {
  shape(value, ['contract_version', 'metadata', 'basis', 'media_type']);
  need(value.contract_version === CAPTURE);
  mediaLimit(value.media_type);
  return {
    contract_version: CAPTURE,
    metadata: metadata(value.metadata),
    basis: pins(value.basis),
    media_type: value.media_type,
  };
}
export function parseManualPending(raw, scope) {
  authScope(scope);
  const value = strictJSON(raw, PENDING_LIMIT);
  shape(value, [
    'contract_version',
    'origin',
    'workspace_id',
    'principal_id',
    'customer_id',
    'case_id',
    'path',
    'command',
    'artifact_sha256',
    'artifact_size_bytes_decimal',
    'request_id',
    'idempotency_key',
  ]);
  need(
    value.contract_version === MANUAL_STORAGE_KEY &&
      value.origin === scope.origin &&
      value.workspace_id === scope.workspace_id &&
      value.principal_id === scope.principal_id &&
      uuid(value.customer_id) &&
      uuid(value.case_id) &&
      uuid(value.request_id) &&
      uuid(value.idempotency_key) &&
      digest(value.artifact_sha256) &&
      decimal(value.artifact_size_bytes_decimal, true),
  );
  for (const key of ['customer_id', 'case_id'])
    if (scope[key] !== undefined) need(uuid(scope[key]) && value[key] === scope[key]);
  need(
    value.path === `/cases/${value.case_id}/evidence/manual-imports-v2` &&
      typeof value.command === 'string',
  );
  const parsed = command(strictJSON(value.command, COMMAND_LIMIT));
  need(
    JSON.stringify(parsed) === value.command &&
      decimal(value.artifact_size_bytes_decimal, true, String(mediaLimit(parsed.media_type))),
  );
  return Object.freeze(value);
}
export function copyManualInput(input) {
  shape(input, ['metadata', 'media_type', 'applicability_confirmed']);
  need(input.applicability_confirmed === true);
  const copiedMetadata = metadata(input.metadata);
  mediaLimit(input.media_type);
  return {
    metadata: copiedMetadata,
    media_type: input.media_type,
    applicability_confirmed: true,
  };
}
export function freezeManualPending(scope, input, selectedBasis, fileIdentity, randomUUID) {
  authScope(scope);
  need(uuid(scope.customer_id) && uuid(scope.case_id) && typeof randomUUID === 'function');
  const prepared = copyManualInput(input);
  basisItem(selectedBasis);
  need(selectedBasis.controls !== null);
  shape(fileIdentity, ['sha256', 'size_bytes_decimal']);
  need(
    digest(fileIdentity.sha256) &&
      decimal(fileIdentity.size_bytes_decimal, true, String(mediaLimit(prepared.media_type))),
  );
  const body = command({
    contract_version: CAPTURE,
    metadata: prepared.metadata,
    basis: {
      policy_id: selectedBasis.policy_id,
      policy_version_decimal: selectedBasis.policy_version_decimal,
      policy_digest: selectedBasis.policy_digest,
      controls_id: selectedBasis.controls.controls_id,
      controls_version_decimal: selectedBasis.controls.version_decimal,
      controls_digest: selectedBasis.controls.body_digest,
    },
    media_type: prepared.media_type,
  });
  return parseManualPending(
    JSON.stringify({
      contract_version: MANUAL_STORAGE_KEY,
      origin: scope.origin,
      workspace_id: scope.workspace_id,
      principal_id: scope.principal_id,
      customer_id: scope.customer_id,
      case_id: scope.case_id,
      path: `/cases/${scope.case_id}/evidence/manual-imports-v2`,
      command: JSON.stringify(body),
      artifact_sha256: fileIdentity.sha256,
      artifact_size_bytes_decimal: fileIdentity.size_bytes_decimal,
      request_id: randomUUID(),
      idempotency_key: randomUUID(),
    }),
    scope,
  );
}
function sourceBytes(value, mediaType) {
  need(
    ArrayBuffer.isView(value) &&
      Object.prototype.toString.call(value) === '[object Uint8Array]' &&
      value.byteLength >= 1 &&
      value.byteLength <= mediaLimit(mediaType),
  );
  new TextDecoder('utf-8', { fatal: true }).decode(value);
}
async function webHash(value) {
  const result = await globalThis.crypto.subtle.digest('SHA-256', value);
  return Array.from(new Uint8Array(result), (n) => n.toString(16).padStart(2, '0')).join('');
}
export async function readManualFile(file, mediaType, hashBytes = webHash) {
  const limit = mediaLimit(mediaType);
  need(
    file &&
      Number.isSafeInteger(file.size) &&
      file.size >= 1 &&
      file.size <= limit &&
      typeof file.arrayBuffer === 'function' &&
      typeof hashBytes === 'function',
  );
  const expectedSize = file.size;
  const buffer = await file.arrayBuffer();
  const actualSize = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get.call(
    buffer,
  );
  need(actualSize === expectedSize && actualSize >= 1 && actualSize <= limit);
  const bytes = new Uint8Array(buffer).slice();
  sourceBytes(bytes, mediaType);
  const sha256 = await hashBytes(bytes.slice());
  need(digest(sha256));
  return { bytes, sha256, size_bytes_decimal: String(bytes.byteLength) };
}
export function manualCaptureBody(pending, bytes) {
  const frozen = parseManualPending(JSON.stringify(pending), pending);
  const parsed = command(strictJSON(frozen.command, COMMAND_LIMIT));
  sourceBytes(bytes, parsed.media_type);
  need(String(bytes.byteLength) === frozen.artifact_size_bytes_decimal);
  // Bounded spread keeps maximum-sized imports independent of argument-stack limits.
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 16384)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
  return JSON.stringify({ ...parsed, body_base64: btoa(chunks.join('')) });
}
export function parseManualCaptureReceipt(raw, pending) {
  const frozen = parseManualPending(JSON.stringify(pending), pending);
  need(typeof raw === 'string' && utf8Size(raw) <= 16384);
  let i = 0;
  let ended = false;
  const space = () => {
    while (/[ \t\r\n]/.test(raw[i] ?? '\0')) i++;
  };
  const string = () => {
    need(raw[i] === '"');
    const start = i++;
    while (i < raw.length) {
      if (raw[i] === '\\') {
        i += 2;
        continue;
      }
      if (raw[i++] === '"') return JSON.parse(raw.slice(start, i));
    }
    need(false);
  };
  const values = Object.create(null);
  space();
  need(raw[i++] === '{');
  space();
  need(raw[i] !== '}');
  while (i < raw.length) {
    const key = string();
    need(!Object.hasOwn(values, key));
    space();
    need(raw[i++] === ':');
    space();
    if (key === 'custody_revision' || key === 'deletion_epoch') {
      const start = i;
      while (i < raw.length && !/[ \t\r\n,}]/.test(raw[i])) i++;
      const token = raw.slice(start, i);
      need(decimal(token, key === 'custody_revision'));
      values[key] = token;
    } else if (raw[i] === '"') values[key] = string();
    else {
      need(raw.slice(i, i + 4) === 'null');
      values[key] = null;
      i += 4;
    }
    space();
    if (raw[i] === '}') {
      i++;
      ended = true;
      break;
    }
    need(raw[i++] === ',');
    space();
  }
  space();
  need(ended && i === raw.length);
  shape(values, [
    'evidence_id',
    'capture_id',
    'artifact_sha256',
    'envelope_digest',
    'availability',
    'custody_revision',
    'deletion_epoch',
    'expires_at',
  ]);
  need(
    uuid(values.evidence_id) &&
      uuid(values.capture_id) &&
      digest(values.artifact_sha256) &&
      values.artifact_sha256 === frozen.artifact_sha256 &&
      digest(values.envelope_digest) &&
      ['staging', 'available', 'quarantined', 'expired', 'deleted', 'missing'].includes(
        values.availability,
      ) &&
      utc(values.expires_at),
  );
  return Object.freeze({
    evidence_id: values.evidence_id,
    capture_id: values.capture_id,
    artifact_sha256: values.artifact_sha256,
    envelope_digest: values.envelope_digest,
    availability: values.availability,
    custody_revision_decimal: values.custody_revision,
    deletion_epoch_decimal: values.deletion_epoch,
    expires_at: values.expires_at,
  });
}
