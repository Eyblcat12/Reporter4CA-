import { bytes, strictJSON, uuid } from './protocol.js';
import { composeDraftSave, readDraftSaveReceipt } from './draft-protocol.js';
export {
  citationSourcePath,
  parseCitationSource,
  copyDraftInput,
  manualDraftFields,
} from './draft-protocol.js';
export const DRAFT_SAVE_STORAGE_KEY = 'report-manual-draft-pending-v1';

const fields = [
  'contract_version',
  'origin',
  'workspace_id',
  'principal_id',
  'customer_id',
  'case_id',
  'analysis_unit_id',
  'base',
  'initial_language',
  'schema_version',
  'analysis_revision_decimal',
  'draft_digest',
  'evidence_set_digest',
  'body_sha256',
  'edited_fields',
  'source_pins',
  'request_id',
  'idempotency_key',
];
const editable = [
  'language',
  'summary',
  'methods',
  'scope_explanation',
  'claims',
  'indicators',
  'behaviors',
  'conclusion',
  'recommendations',
  'narrative_variants',
  'attack_mappings',
  'limitations',
  'citations',
];
const pinFields = [
  'evidence_id',
  'capture_id',
  'artifact_sha256',
  'artifact_size_bytes_decimal',
  'envelope_digest',
  'custody_revision_decimal',
  'deletion_epoch_decimal',
];
const need = (condition) => {
  if (!condition) throw new Error('Invalid manual draft or recovery.');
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
      (entry) => entry.enumerable && 'value' in entry,
    ),
  );
}
const digest = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && value.length === 64;
const decimal = (value, positive = false, maximum = '9223372036854775807') =>
  typeof value === 'string' &&
  /^(?:0|[1-9][0-9]*)$/.test(value) &&
  !/[^0-9]/.test(value) &&
  (!positive || value !== '0') &&
  (value.length < maximum.length || (value.length === maximum.length && value <= maximum));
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
  return Object.freeze(
    Object.fromEntries(
      ['origin', 'workspace_id', 'principal_id', 'customer_id', 'case_id'].map((key) => [
        key,
        scope[key],
      ]),
    ),
  );
}
function array(value, maximum) {
  need(
    Array.isArray(value) &&
      Object.getPrototypeOf(value) === Array.prototype &&
      value.length <= maximum,
  );
  const keys = Reflect.ownKeys(value);
  need(
    keys.length === value.length + 1 &&
      keys.every(
        (key) =>
          key === 'length' ||
          (typeof key === 'string' &&
            /^(?:0|[1-9][0-9]*)$/.test(key) &&
            Number(key) < value.length),
      ),
  );
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    need(descriptor && descriptor.enumerable && 'value' in descriptor);
  }
}
function checked(value, scope) {
  const owner = auth(scope);
  shape(value, fields);
  need(
    value.contract_version === DRAFT_SAVE_STORAGE_KEY &&
      ['origin', 'workspace_id', 'principal_id'].every((key) => value[key] === owner[key]),
  );
  for (const key of ['customer_id', 'case_id', 'analysis_unit_id', 'request_id', 'idempotency_key'])
    need(uuid(value[key]));
  for (const key of ['customer_id', 'case_id'])
    if (scope[key] !== undefined) need(value[key] === scope[key]);
  shape(value.base, ['draft_id', 'revision', 'draft_digest', 'evidence_set_digest']);
  need(decimal(value.base.revision, false, '9223372036854775806'));
  need(
    value.base.revision === '0'
      ? value.base.draft_id === null &&
          value.base.draft_digest === null &&
          value.base.evidence_set_digest === null &&
          ['en', 'vi'].includes(value.initial_language) &&
          value.schema_version === '1.1'
      : uuid(value.base.draft_id) &&
          digest(value.base.draft_digest) &&
          digest(value.base.evidence_set_digest) &&
          value.initial_language === null,
  );
  need(
    ['1.0', '1.1'].includes(value.schema_version) &&
      decimal(value.analysis_revision_decimal, true) &&
      BigInt(value.analysis_revision_decimal) === BigInt(value.base.revision) + 1n,
  );
  for (const key of ['draft_digest', 'evidence_set_digest', 'body_sha256'])
    need(digest(value[key]));
  array(value.edited_fields, editable.length);
  need(
    value.edited_fields.length > 0 &&
      value.edited_fields.every(
        (key, index) =>
          editable.includes(key) && (index === 0 || value.edited_fields[index - 1] < key),
      ),
  );
  array(value.source_pins, 1000);
  value.source_pins.forEach((pin, index) => {
    shape(pin, pinFields);
    need(
      uuid(pin.evidence_id) &&
        uuid(pin.capture_id) &&
        digest(pin.artifact_sha256) &&
        digest(pin.envelope_digest) &&
        decimal(pin.artifact_size_bytes_decimal, true) &&
        decimal(pin.custody_revision_decimal, true) &&
        pin.deletion_epoch_decimal === '0' &&
        (index === 0 || value.source_pins[index - 1].evidence_id < pin.evidence_id),
    );
  });
  return value;
}
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
const hashDefault = async (value) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', value)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
export function parseDraftSavePending(raw, scope) {
  const value = strictJSON(raw, 1024 * 1024);
  checked(value, scope);
  return freeze(value);
}
export async function prepareDraftSave(
  scope,
  unit,
  sources,
  baseView,
  input,
  randomUUID,
  hashBytes = hashDefault,
) {
  const owner = auth(scope);
  need(
    uuid(owner.customer_id) &&
      uuid(owner.case_id) &&
      typeof randomUUID === 'function' &&
      typeof hashBytes === 'function',
  );
  const unitId = unit.analysis_unit_id;
  const result = await composeDraftSave(owner, unit, sources, baseView, input, hashBytes);
  const body_sha256 = await hashBytes(new TextEncoder().encode(result.body));
  const { body, ...pins } = result;
  const pending = {
    contract_version: DRAFT_SAVE_STORAGE_KEY,
    ...owner,
    analysis_unit_id: unitId,
    ...pins,
    body_sha256,
    request_id: randomUUID(),
    idempotency_key: randomUUID(),
  };
  checked(pending, owner);
  return Object.freeze({ pending: parseDraftSavePending(JSON.stringify(pending), owner), body });
}
export async function draftSaveBody(
  pending,
  unit,
  sources,
  baseView,
  input,
  hashBytes = hashDefault,
) {
  checked(pending, pending);
  const saved = parseDraftSavePending(JSON.stringify(pending), pending);
  need(unit?.analysis_unit_id === saved.analysis_unit_id);
  const result = await composeDraftSave(saved, unit, sources, baseView, input, hashBytes);
  for (const key of [
    'schema_version',
    'analysis_revision_decimal',
    'draft_digest',
    'evidence_set_digest',
    'initial_language',
  ])
    need(result[key] === saved[key]);
  for (const key of ['base', 'edited_fields', 'source_pins'])
    need(JSON.stringify(result[key]) === JSON.stringify(saved[key]));
  need((await hashBytes(new TextEncoder().encode(result.body))) === saved.body_sha256);
  return result.body;
}
export function draftSavePath(pending) {
  checked(pending, pending);
  return '/cases/' + pending.case_id + '/drafts';
}
export function parseDraftSaveReceipt(raw, pending) {
  checked(pending, pending);
  need(typeof raw === 'string' && bytes(raw) <= 65536);
  return readDraftSaveReceipt(raw, pending);
}
