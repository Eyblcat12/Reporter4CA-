import { closed, strictJSON, text, uuid } from './protocol.js';

export const SUBJECT_STORAGE_KEY = 'report-subject-pending-v1';
const LIMIT = 65536;
const MAX_INT64 = '9223372036854775807';
const need = (condition) => {
  if (!condition) throw new Error('Invalid subject response or command.');
};
const digest = (value) =>
  typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value);
const scalar = (value) =>
  !Array.from(value).some((c) => {
    const n = c.codePointAt(0);
    return n >= 0xd800 && n <= 0xdfff;
  });
function nameValid(value) {
  return (
    value === null ||
    (typeof value === 'string' &&
      scalar(value) &&
      value === value.normalize('NFC') &&
      Array.from(value).length <= 8000 &&
      text(value, 16000))
  );
}
function decimalValid(value) {
  return (
    value === null ||
    (typeof value === 'string' &&
      !/[^0-9]/.test(value) &&
      /^(?:0|[1-9][0-9]{0,18})$/.test(value) &&
      (value.length < MAX_INT64.length ||
        (value.length === MAX_INT64.length && value <= MAX_INT64)))
  );
}
function validOrigin(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      url.origin === value &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}
function validAuthScope(scope) {
  return scope && validOrigin(scope.origin) && uuid(scope.workspace_id) && uuid(scope.principal_id);
}
function sample(value) {
  closed(value, ['sample_id', 'sha256', 'size_bytes_decimal', 'name', 'identity_status']);
  need(
    uuid(value.sample_id) &&
      digest(value.sha256) &&
      decimalValid(value.size_bytes_decimal) &&
      nameValid(value.name) &&
      ['verified', 'provider_resolved', 'user_asserted'].includes(value.identity_status) &&
      (value.identity_status !== 'verified' || value.size_bytes_decimal !== null),
  );
  return value;
}
function unit(value) {
  closed(value, ['analysis_unit_id', 'subject_kind', 'primary_sample_id', 'primary_sample']);
  need(uuid(value.analysis_unit_id));
  if (value.subject_kind === 'sample') {
    need(uuid(value.primary_sample_id));
    sample(value.primary_sample);
    need(value.primary_sample.sample_id === value.primary_sample_id);
  } else
    need(
      value.subject_kind === 'indicator_only' &&
        value.primary_sample_id === null &&
        value.primary_sample === null,
    );
  return value;
}
export function parseSubjectPage(value, kind, scope) {
  closed(value, ['contract_version', 'scope', 'kind', 'items', 'next_after']);
  closed(value.scope, ['workspace_id', 'customer_id', 'case_id']);
  need(
    scope &&
      ['workspace_id', 'customer_id', 'case_id'].every(
        (key) => uuid(scope[key]) && value.scope[key] === scope[key],
      ),
  );
  need(
    ['samples', 'analysis-units'].includes(kind) &&
      value.kind === kind &&
      value.contract_version === 'case-subject-page-v1' &&
      Array.isArray(value.items) &&
      value.items.length <= 25,
  );
  const ids = value.items.map((row) =>
    kind === 'samples' ? sample(row).sample_id : unit(row).analysis_unit_id,
  );
  need(ids.every((id, i) => i === 0 || ids[i - 1] < id));
  need(
    value.next_after === null ||
      (uuid(value.next_after) && ids.length > 0 && value.next_after === ids.at(-1)),
  );
  return value;
}
function command(operation, value) {
  if (operation === 'sample') {
    closed(value, ['sha256', 'size_bytes', 'name']);
    need(
      digest(value.sha256) &&
        (value.size_bytes === null ||
          (Number.isSafeInteger(value.size_bytes) && value.size_bytes >= 0)) &&
        nameValid(value.name),
    );
  } else {
    need(operation === 'unit');
    closed(value, ['subject_kind', 'primary_sample_id']);
    need(
      (value.subject_kind === 'sample' && uuid(value.primary_sample_id)) ||
        (value.subject_kind === 'indicator_only' && value.primary_sample_id === null),
    );
  }
  return value;
}
export function parseSampleReceipt(value, input) {
  command('sample', input);
  closed(value, ['sample_id', 'sha256', 'size_bytes', 'name', 'identity_status']);
  need(
    uuid(value.sample_id) &&
      value.identity_status === 'user_asserted' &&
      value.sha256 === input.sha256 &&
      value.size_bytes === input.size_bytes &&
      value.name === input.name,
  );
  return sample({
    sample_id: value.sample_id,
    sha256: value.sha256,
    size_bytes_decimal: value.size_bytes === null ? null : String(value.size_bytes),
    name: value.name,
    identity_status: value.identity_status,
  });
}
export function parseUnitReceipt(value, input) {
  command('unit', input);
  closed(value, ['analysis_unit_id', 'subject_kind', 'primary_sample_id']);
  need(
    uuid(value.analysis_unit_id) &&
      value.subject_kind === input.subject_kind &&
      value.primary_sample_id === input.primary_sample_id,
  );
  return { ...value };
}
export function parseSubjectPending(raw, scope) {
  need(validAuthScope(scope));
  const value = strictJSON(raw, LIMIT);
  closed(value, [
    'contract_version',
    'origin',
    'workspace_id',
    'principal_id',
    'case_id',
    'operation',
    'path',
    'body',
    'request_id',
    'idempotency_key',
  ]);
  need(
    value.contract_version === SUBJECT_STORAGE_KEY &&
      value.origin === scope.origin &&
      value.workspace_id === scope.workspace_id &&
      value.principal_id === scope.principal_id &&
      uuid(value.case_id) &&
      uuid(value.request_id) &&
      uuid(value.idempotency_key),
  );
  need(
    ['sample', 'unit'].includes(value.operation) &&
      value.path ===
        `/cases/${value.case_id}/${value.operation === 'sample' ? 'samples' : 'analysis-units'}` &&
      typeof value.body === 'string',
  );
  const parsed = strictJSON(value.body, LIMIT);
  command(value.operation, parsed);
  need(JSON.stringify(parsed) === value.body);
  return Object.freeze(value);
}
export function freezeSubjectPending(scope, operation, input, randomUUID) {
  need(validAuthScope(scope) && uuid(scope.case_id) && typeof randomUUID === 'function');
  let prepared = input;
  if (operation === 'sample') {
    closed(input, ['sha256', 'size_bytes', 'name']);
    need(input.name === null || (typeof input.name === 'string' && scalar(input.name)));
    prepared = { ...input, name: input.name === null ? null : input.name.normalize('NFC') };
  }
  command(operation, prepared);
  return parseSubjectPending(
    JSON.stringify({
      contract_version: SUBJECT_STORAGE_KEY,
      origin: scope.origin,
      workspace_id: scope.workspace_id,
      principal_id: scope.principal_id,
      case_id: scope.case_id,
      operation,
      path: `/cases/${scope.case_id}/${operation === 'sample' ? 'samples' : 'analysis-units'}`,
      body: JSON.stringify(prepared),
      request_id: randomUUID(),
      idempotency_key: randomUUID(),
    }),
    scope,
  );
}
