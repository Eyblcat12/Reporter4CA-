import { closed, text, uuid as protocolUUID } from './protocol.js';

const uuid = (value) => typeof value === 'string' && value.length === 36 && protocolUUID(value);

const MAX_INT64 = '9223372036854775807';
const fail = () => {
  throw new Error('Invalid evidence custody page.');
};
function shape(value, keys) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  )
    fail();
  closed(value, keys);
}
const digest = (value) =>
  typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value);
function decimal(value, positive = false) {
  return (
    typeof value === 'string' &&
    !/[^0-9]/.test(value) &&
    /^(?:0|[1-9][0-9]{0,18})$/.test(value) &&
    (value.length < MAX_INT64.length || value <= MAX_INT64) &&
    (!positive || value !== '0')
  );
}
function validName(value) {
  return (
    typeof value === 'string' &&
    value === value.normalize('NFC') &&
    Array.from(value).length <= 8000 &&
    !Array.from(value).some((c) => {
      const n = c.codePointAt(0);
      return n >= 0xd800 && n <= 0xdfff;
    }) &&
    text(value, 16000)
  );
}
function utc(value) {
  if (value === null) return true;
  if (typeof value !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?Z$/.exec(value);
  if (!m || m[0] !== value) return false;
  const [, ys, ms, ds, hs, mins, ss] = m,
    y = Number(ys),
    month = Number(ms),
    day = Number(ds),
    hour = Number(hs),
    minute = Number(mins),
    second = Number(ss);
  if (y < 1 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1];
}
function item(value) {
  shape(value, [
    'evidence_id',
    'capture_id',
    'artifact_sha256',
    'envelope_digest',
    'artifact_size_bytes_decimal',
    'media_type',
    'source_type',
    'source_name',
    'manual_origin',
    'subject_sha256',
    'recorded_availability',
    'custody_revision_decimal',
    'deletion_epoch_decimal',
    'expires_at',
  ]);
  if (
    !uuid(value.evidence_id) ||
    !uuid(value.capture_id) ||
    !digest(value.artifact_sha256) ||
    !digest(value.envelope_digest) ||
    !decimal(value.artifact_size_bytes_decimal, true) ||
    !['text/plain', 'application/json'].includes(value.media_type) ||
    !['provider_report', 'local_static', 'manual_import', 'analyst_observation'].includes(
      value.source_type,
    ) ||
    !validName(value.source_name) ||
    !(value.subject_sha256 === null || digest(value.subject_sha256)) ||
    !['staging', 'available', 'quarantined', 'expired', 'deleted', 'missing'].includes(
      value.recorded_availability,
    ) ||
    !decimal(value.custody_revision_decimal, true) ||
    !decimal(value.deletion_epoch_decimal) ||
    !utc(value.expires_at)
  )
    fail();
  if (
    value.source_type === 'manual_import'
      ? !['provider_export', 'local_export', 'analyst_file', 'unknown'].includes(
          value.manual_origin,
        )
      : value.manual_origin !== null
  )
    fail();
  return value;
}
export function parseEvidencePage(value, scope) {
  shape(value, ['contract_version', 'scope', 'items', 'next_after']);
  shape(value.scope, ['workspace_id', 'customer_id', 'case_id']);
  if (
    !scope ||
    !['workspace_id', 'customer_id', 'case_id'].every(
      (k) => uuid(scope[k]) && scope[k] === value.scope[k],
    ) ||
    value.contract_version !== 'case-evidence-custody-page-v1' ||
    !Array.isArray(value.items) ||
    value.items.length > 25
  )
    fail();
  const ids = value.items.map((row) => item(row).evidence_id);
  if (
    !ids.every((id, i) => i === 0 || ids[i - 1] < id) ||
    !(
      value.next_after === null ||
      (uuid(value.next_after) && ids.length > 0 && value.next_after === ids.at(-1))
    )
  )
    fail();
  return value;
}
