import { bytes, strictJSON, uuid } from './protocol.js';
import { parseDraftPage } from './draft-protocol.js';

export const OFFLINE_STORAGE_KEY = 'report-offline-vt-pending-v1';
const PREVIEW_LIMIT = 2 * 1024 * 1024;
const INSPECTION_LIMIT = 3 * 1024 * 1024;
const MAX_ARTIFACT = 20n * 1024n * 1024n;
const MAX_INT64 = 9223372036854775807n;
const INSPECTION = 'offline-vt-inspection-v1';
const PARSER = 'vt-v3-file-offline-v1';
const DIGEST_PROFILE = 'reporter-offline-preview-exact-json-v1';
const COMMAND = 'offline-vt-selection-v1';
const REQUEST = 'offline-vt-selection-request-v1';
const RECEIPT = 'offline-vt-selection-receipt-v1';
const ROLES = ['static_string', 'network_contact', 'c2', 'artifact', 'persistence_path', 'unknown'];
const DISPOSITIONS = ['unconfirmed', 'suspicious', 'malicious', 'benign', 'unknown'];
const SCOPE_KEYS = ['workspace_id', 'customer_id', 'case_id'];
const SOURCE_KEYS = [
  'inspection_contract_version',
  'capture_id',
  'artifact_sha256',
  'artifact_size_bytes',
  'envelope_digest',
  'custody_revision',
  'deletion_epoch',
  'primary_sample_id',
  'parser_version',
  'digest_profile',
  'preview_digest',
];
const BASE_KEYS = ['revision', 'draft_id', 'draft_digest', 'evidence_set_digest'];
const PENDING_KEYS = [
  'contract_version',
  'origin',
  'principal_id',
  ...SCOPE_KEYS,
  'analysis_unit_id',
  'evidence_id',
  'source_pin',
  'base',
  'initial_language',
  'selected_count',
  'body_sha256',
  'selection_digest',
  'request_id',
  'idempotency_key',
];
const verifiedInspections = new WeakMap();
const encoder = new TextEncoder();

function need(condition) {
  if (!condition) throw new Error('Invalid offline VirusTotal inspection, selection or recovery.');
}

function shape(value, keys) {
  need(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      [Object.prototype, null].includes(Object.getPrototypeOf(value)),
  );
  const own = Reflect.ownKeys(value);
  need(own.length === keys.length && own.every((key) => keys.includes(key)));
  need(
    Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (entry) => entry.enumerable && 'value' in entry,
    ),
  );
}

function array(value, max, min = 0) {
  need(
    Array.isArray(value) &&
      Object.getPrototypeOf(value) === Array.prototype &&
      value.length >= min &&
      value.length <= max,
  );
  const descriptors = Object.getOwnPropertyDescriptors(value);
  need(Reflect.ownKeys(descriptors).length === value.length + 1);
  for (let index = 0; index < value.length; index++) {
    const item = descriptors[index];
    need(item && item.enumerable && 'value' in item);
  }
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

const digest = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && value.length === 64;
const scalar = (value) => typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value);
const exactText = (value, max = 4096) => scalar(value) && bytes(value) <= max;
function withoutForbiddenControls(value) {
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return false;
  }
  return true;
}
const domainText = (value, max) =>
  scalar(value) &&
  !!value.trim() &&
  value === value.normalize('NFC') &&
  Array.from(value).length <= max &&
  withoutForbiddenControls(value);
const int = (value, min = 0n, max = MAX_INT64) =>
  typeof value === 'bigint' && value >= min && value <= max;
function decimal(value, min = 0n, max = MAX_INT64) {
  need(
    typeof value === 'string' && /^(?:0|[1-9][0-9]{0,18})$/.test(value) && !/[^0-9]/.test(value),
  );
  const number = BigInt(value);
  need(int(number, min, max));
  return number;
}
function scopePins(scope) {
  need(scope && SCOPE_KEYS.every((key) => uuid(scope[key])));
  return Object.fromEntries(SCOPE_KEYS.map((key) => [key, scope[key]]));
}
function authPins(scope) {
  need(
    scope &&
      uuid(scope.workspace_id) &&
      uuid(scope.principal_id) &&
      typeof scope.origin === 'string',
  );
  const url = new URL(scope.origin);
  need(
    url.origin === scope.origin &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))),
  );
  return {
    origin: scope.origin,
    workspace_id: scope.workspace_id,
    principal_id: scope.principal_id,
  };
}

// Wire integers stay BigInt through validation and digest generation. Avoid accepting
// fractional/exponent aliases, duplicate decoded keys, or a lossy JSON.parse round-trip.
function lossless(raw, limit) {
  need(typeof raw === 'string' && bytes(raw) <= limit);
  const number = /(?:0|[1-9][0-9]{0,18})/y;
  const spaces = /[ \t\r\n]*/y;
  let offset = 0;
  let nodes = 0;
  function space() {
    spaces.lastIndex = offset;
    spaces.exec(raw);
    offset = spaces.lastIndex;
  }
  function string() {
    need(raw[offset] === '"');
    const start = offset++;
    while (offset < raw.length) {
      if (raw[offset] === '\\') {
        offset += 2;
        continue;
      }
      if (raw[offset++] === '"') {
        const value = JSON.parse(raw.slice(start, offset));
        need(scalar(value));
        return value;
      }
    }
    need(false);
  }
  function read(depth) {
    need(depth <= 32 && ++nodes <= 100000);
    space();
    const token = raw[offset];
    if (token === '"') return string();
    if (token === '{' || token === '[') {
      const object = token === '{';
      const result = object ? Object.create(null) : [];
      const end = object ? '}' : ']';
      offset++;
      space();
      if (raw[offset] === end) {
        offset++;
        return result;
      }
      for (let count = 0; count < 5000; count++) {
        if (object) {
          const key = string();
          need(!Object.hasOwn(result, key));
          space();
          need(raw[offset++] === ':');
          result[key] = read(depth + 1);
        } else result.push(read(depth + 1));
        space();
        if (raw[offset] === end) {
          offset++;
          return result;
        }
        need(raw[offset++] === ',');
        space();
      }
      need(false);
    }
    for (const [keyword, value] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ]) {
      if (raw.startsWith(keyword, offset)) {
        offset += keyword.length;
        return value;
      }
    }
    number.lastIndex = offset;
    const match = number.exec(raw);
    need(match);
    offset = number.lastIndex;
    const value = BigInt(match[0]);
    need(int(value));
    return value;
  }
  const value = read(0);
  space();
  need(offset === raw.length);
  return value;
}

// Closed wire schemas use only fixed ASCII object keys. Exact strings retain NFD
// and controls as JSON escapes. Command prose was already checked for NFC.
function canonical(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
function display(value) {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(display);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, display(item)]));
  return value;
}
async function defaultHash(data) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
}
async function hashText(value, hashBytes) {
  const hash = await hashBytes(encoder.encode(value));
  need(digest(hash));
  return hash;
}

function targetPins(scope, unit, evidence) {
  const pins = scopePins(scope);
  need(
    unit?.subject_kind === 'sample' &&
      uuid(unit.analysis_unit_id) &&
      uuid(unit.primary_sample_id) &&
      unit.primary_sample?.sample_id === unit.primary_sample_id &&
      digest(unit.primary_sample.sha256) &&
      ['verified', 'provider_resolved', 'user_asserted'].includes(
        unit.primary_sample.identity_status,
      ) &&
      evidence?.recorded_availability === 'available' &&
      evidence.source_type === 'manual_import' &&
      evidence.manual_origin === 'provider_export' &&
      evidence.media_type === 'application/json' &&
      evidence.subject_sha256 === unit.primary_sample.sha256 &&
      uuid(evidence.evidence_id) &&
      uuid(evidence.capture_id) &&
      digest(evidence.artifact_sha256) &&
      digest(evidence.envelope_digest) &&
      domainText(evidence.source_name, 8000),
  );
  return {
    scope: pins,
    analysis_unit_id: unit.analysis_unit_id,
    primary_sample_id: unit.primary_sample_id,
    expected_subject_sha256: unit.primary_sample.sha256,
    sample_identity_origin:
      unit.primary_sample.identity_status === 'verified'
        ? 'verified_bytes'
        : unit.primary_sample.identity_status,
    evidence_id: evidence.evidence_id,
    capture_id: evidence.capture_id,
    artifact_sha256: evidence.artifact_sha256,
    artifact_size_bytes: decimal(evidence.artifact_size_bytes_decimal, 1n, MAX_ARTIFACT),
    envelope_digest: evidence.envelope_digest,
    custody_revision: decimal(evidence.custody_revision_decimal, 1n),
    deletion_epoch: decimal(evidence.deletion_epoch_decimal, 0n, 0n),
    source_type: evidence.source_type,
    source_name: evidence.source_name,
    source_subject_sha256: evidence.subject_sha256,
  };
}

function route(pins, operation) {
  return [
    '',
    'cases',
    pins.case_id,
    'analysis-units',
    pins.analysis_unit_id,
    'evidence',
    pins.evidence_id,
    operation,
  ].join('/');
}

export function offlinePreviewPath(scope, unit, evidence) {
  const pins = targetPins(scope, unit, evidence);
  return route({ ...pins, ...pins.scope }, 'offline-vt-preview');
}

function utc(value) {
  if (typeof value !== 'string') return false;
  const match =
    /^([0-9]{4}-[0-9]{2}-[0-9]{2}T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9])(?:\.[0-9]{1,6})?Z$/.exec(
      value,
    );
  if (!match || match[0] !== value || value.startsWith('0000-')) return false;
  const milliseconds = Date.parse(match[1] + 'Z');
  return (
    Number.isFinite(milliseconds) && new Date(milliseconds).toISOString().slice(0, 19) === match[1]
  );
}

function pointer(value, max = 4096) {
  return (
    exactText(value, max) && (value === '' || value.startsWith('/')) && !/~(?![01])/.test(value)
  );
}

function observation(value, hash) {
  shape(value, ['raw_sha256', 'json_pointer', 'relation', 'value', 'role', 'disposition']);
  const literal = value.value;
  shape(literal, [
    'normalization_version',
    'kind',
    'original_value',
    'canonical_value',
    'status',
    'warnings',
  ]);
  need(
    value.raw_sha256 === hash &&
      pointer(value.json_pointer) &&
      value.role === 'artifact' &&
      value.disposition === 'unconfirmed' &&
      literal.normalization_version === 'reporter-observable-exact-v1' &&
      exactText(literal.original_value),
  );
  let expectedCanonical, warning;
  if (value.relation === 'reported_filename') {
    need(literal.kind === 'filename');
    expectedCanonical = literal.original_value;
    warning = literal.original_value === '' ? 'empty-filename' : null;
  } else {
    need(
      value.relation === 'reported_file_hash' && ['md5', 'sha1', 'sha256'].includes(literal.kind),
    );
    const size = { md5: 32, sha1: 40, sha256: 64 }[literal.kind];
    expectedCanonical =
      literal.original_value.length === size && !/[^0-9a-fA-F]/.test(literal.original_value)
        ? literal.original_value.toLowerCase()
        : null;
    warning = expectedCanonical === null ? 'invalid-cryptographic-hash' : null;
  }
  need(
    literal.canonical_value === expectedCanonical &&
      literal.status === (warning === null ? 'normalized' : 'invalid'),
  );
  array(literal.warnings, 1);
  need(
    warning === null
      ? literal.warnings.length === 0
      : literal.warnings.length === 1 && literal.warnings[0] === warning,
  );
}

function assessment(value, hash) {
  if (value?.kind === 'provider_aggregate_assessment') {
    shape(value, ['kind', 'raw_sha256', 'json_pointer', 'category', 'count']);
    need(int(value.count) && exactText(value.category));
  } else {
    const engineFields = [
      'category',
      'engine_name',
      'method',
      'result',
      'engine_version',
      'engine_update',
    ];
    shape(value, ['kind', 'raw_sha256', 'json_pointer', 'engine_key', ...engineFields]);
    need(
      value.kind === 'provider_engine_assessment' &&
        exactText(value.engine_key) &&
        engineFields.every((key) => value[key] === null || exactText(value[key])),
    );
  }
  need(value.raw_sha256 === hash && pointer(value.json_pointer));
}

function validatePreview(preview, pins) {
  shape(preview, [
    'parser_version',
    'digest_profile',
    'raw_sha256',
    'raw_size_bytes',
    'provider_id',
    'acquisition',
    'reported_subject_sha256',
    'identity_status',
    'expected_subject_match',
    'provider_report_id',
    'reported_size_bytes',
    'provider_analysis_time',
    'provider_modified_time',
    'completeness',
    'typed_observations',
    'provider_assessments',
    'warnings',
    'preview_digest',
  ]);
  need(
    preview.parser_version === PARSER &&
      preview.digest_profile === DIGEST_PROFILE &&
      preview.raw_sha256 === pins.artifact_sha256 &&
      preview.raw_size_bytes === pins.artifact_size_bytes &&
      preview.provider_id === 'virustotal' &&
      preview.acquisition === 'manual_unverified' &&
      preview.identity_status === 'user_asserted' &&
      digest(preview.reported_subject_sha256) &&
      preview.expected_subject_match ===
        (preview.reported_subject_sha256 === pins.expected_subject_sha256 ? 'match' : 'mismatch') &&
      typeof preview.provider_report_id === 'string' &&
      preview.provider_report_id.length === 64 &&
      !/[^0-9a-fA-F]/.test(preview.provider_report_id) &&
      preview.provider_report_id.toLowerCase() === preview.reported_subject_sha256 &&
      (preview.reported_size_bytes === null || int(preview.reported_size_bytes)) &&
      (preview.provider_analysis_time === null || utc(preview.provider_analysis_time)) &&
      (preview.provider_modified_time === null || utc(preview.provider_modified_time)) &&
      digest(preview.preview_digest),
  );
  shape(preview.completeness, ['status', 'reason']);
  need(
    preview.completeness.status === 'unknown' &&
      preview.completeness.reason === 'offline-export-scope-unverified',
  );
  array(preview.typed_observations, 2000, 2);
  array(preview.provider_assessments, 2000 - preview.typed_observations.length);
  array(preview.warnings, 64);
  preview.typed_observations.forEach((row) => observation(row, pins.artifact_sha256));
  preview.provider_assessments.forEach((row) => assessment(row, pins.artifact_sha256));
  preview.warnings.forEach((warning) => {
    shape(warning, ['code', 'json_pointer']);
    need(exactText(warning.code) && !!warning.code && pointer(warning.json_pointer));
  });
  const exact = canonical({ ...preview, preview_digest: '' });
  need(bytes(exact) <= PREVIEW_LIMIT - preview.preview_digest.length);
  return exact;
}

export async function parseOfflinePreview(raw, scope, unit, evidence, hashBytes = defaultHash) {
  const owner = authPins(scope);
  const pins = targetPins(scope, unit, evidence);
  const value = lossless(raw, INSPECTION_LIMIT);
  shape(value, ['source_binding', 'preview']);
  const binding = value.source_binding;
  shape(binding, [...Object.keys(pins), 'contract_version', 'rights_policy_ref', 'collected_at']);
  shape(binding.scope, SCOPE_KEYS);
  shape(binding.rights_policy_ref, ['policy_id', 'version']);
  const id = binding.rights_policy_ref.policy_id;
  need(
    binding.contract_version === INSPECTION &&
      SCOPE_KEYS.every((key) => binding.scope[key] === pins.scope[key]) &&
      Object.keys(pins).every((key) => key === 'scope' || binding[key] === pins[key]) &&
      typeof id === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id) &&
      !/[^A-Za-z0-9_.:-]/.test(id) &&
      int(binding.rights_policy_ref.version, 1n) &&
      utc(binding.collected_at),
  );
  const preview = value.preview;
  need((await hashText(validatePreview(preview, pins), hashBytes)) === preview.preview_digest);
  const source_pin = {
    inspection_contract_version: INSPECTION,
    capture_id: binding.capture_id,
    artifact_sha256: binding.artifact_sha256,
    artifact_size_bytes: binding.artifact_size_bytes,
    envelope_digest: binding.envelope_digest,
    custody_revision: binding.custody_revision,
    deletion_epoch: binding.deletion_epoch,
    primary_sample_id: binding.primary_sample_id,
    parser_version: PARSER,
    digest_profile: DIGEST_PROFILE,
    preview_digest: preview.preview_digest,
  };
  const inspection = freeze(display({ ...value, source_pin }));
  verifiedInspections.set(inspection, owner);
  return inspection;
}

function sourceWire(pin) {
  shape(pin, SOURCE_KEYS);
  need(
    pin.inspection_contract_version === INSPECTION &&
      pin.parser_version === PARSER &&
      pin.digest_profile === DIGEST_PROFILE &&
      uuid(pin.capture_id) &&
      uuid(pin.primary_sample_id) &&
      digest(pin.artifact_sha256) &&
      digest(pin.envelope_digest) &&
      digest(pin.preview_digest),
  );
  return {
    ...pin,
    artifact_size_bytes: decimal(pin.artifact_size_bytes, 1n, MAX_ARTIFACT),
    custody_revision: decimal(pin.custody_revision, 1n),
    deletion_epoch: decimal(pin.deletion_epoch, 0n, 0n),
  };
}

function baseWire(base) {
  shape(base, BASE_KEYS);
  const revision = decimal(base.revision, 0n, MAX_INT64 - 1n);
  need(
    revision === 0n
      ? base.draft_id === null && base.draft_digest === null && base.evidence_set_digest === null
      : uuid(base.draft_id) && digest(base.draft_digest) && digest(base.evidence_set_digest),
  );
  return { ...base, revision };
}

function checkLanguage(language, revision) {
  need(revision === 0n ? ['en', 'vi'].includes(language) : language === null);
}

function checkedPending(value, scope) {
  const auth = authPins(scope);
  shape(value, PENDING_KEYS);
  need(
    value.contract_version === OFFLINE_STORAGE_KEY &&
      Object.keys(auth).every((key) => value[key] === auth[key]) &&
      [...SCOPE_KEYS, 'analysis_unit_id', 'evidence_id', 'request_id', 'idempotency_key'].every(
        (key) => uuid(value[key]),
      ) &&
      ['customer_id', 'case_id'].every(
        (key) => scope[key] === undefined || scope[key] === value[key],
      ) &&
      digest(value.body_sha256) &&
      digest(value.selection_digest) &&
      Number.isInteger(value.selected_count) &&
      value.selected_count >= 1 &&
      value.selected_count <= 1000,
  );
  sourceWire(value.source_pin);
  checkLanguage(value.initial_language, baseWire(value.base).revision);
  return value;
}

export function parseOfflinePending(raw, scope) {
  return freeze(checkedPending(strictJSON(raw, 16384), scope));
}

export function offlineSelectionPath(pending) {
  return route(checkedPending(pending, pending), 'offline-vt-selections');
}

function baseFrom(scope, inspection, row, detail, language) {
  if (language !== null) {
    checkLanguage(language, 0n);
    return { revision: '0', draft_id: null, draft_digest: null, evidence_set_digest: null };
  }
  const caseScope = scopePins(scope);
  parseDraftPage(
    {
      contract_version: 'case-draft-index-page-v1',
      scope: caseScope,
      items: [row],
      next_after: null,
    },
    caseScope,
  );
  const view = detail?.value;
  const content = view?.content;
  need(
    row.analysis_unit_id === inspection.source_binding.analysis_unit_id &&
      detail?.status === 'ready' &&
      detail.mode === 'content' &&
      view.draft_id === row.draft_id &&
      view.analysis_revision_decimal === row.analysis_revision_decimal &&
      view.draft_digest === row.draft_digest &&
      view.evidence_set_digest === row.evidence_set_digest &&
      content?.schema_version === '1.1' &&
      SCOPE_KEYS.every((key) => content[key] === caseScope[key]) &&
      content.analysis_unit_id === row.analysis_unit_id &&
      content.primary_sample_id === inspection.source_binding.primary_sample_id &&
      content.sample?.sha256 === inspection.source_binding.expected_subject_sha256,
  );
  const base = {
    revision: row.analysis_revision_decimal,
    draft_id: row.draft_id,
    draft_digest: row.draft_digest,
    evidence_set_digest: row.evidence_set_digest,
  };
  baseWire(base);
  return base;
}

function validateInspection(inspection, scope) {
  const owner = verifiedInspections.get(inspection);
  need(
    owner &&
      Object.keys(owner).every((key) => owner[key] === scope[key]) &&
      inspection.preview.expected_subject_match === 'match' &&
      SCOPE_KEYS.every((key) => scope[key] === inspection.source_binding.scope[key]),
  );
}

function humanAssessment(input, role, disposition) {
  const neutral =
    ['artifact', 'unknown'].includes(role) && ['unconfirmed', 'unknown'].includes(disposition);
  if (neutral) {
    need(input === null);
    return null;
  }
  shape(input, ['kind', 'text', 'confidence']);
  need(
    ['inference', 'hypothesis'].includes(input.kind) &&
      domainText(input.text, 32768) &&
      ['high', 'medium', 'low', 'unknown'].includes(input.confidence),
  );
  return { ...input };
}

function copySelection(input, inspection) {
  shape(input, ['confirmed', 'initial_language', 'selected']);
  need(input.confirmed === true);
  array(input.selected, 1000, 1);
  const seen = new Set();
  let size = 0;
  return input.selected.map((selected) => {
    shape(selected, ['observation_index', 'role', 'disposition', 'human_assessment']);
    const { observation_index, role, disposition } = selected;
    need(
      Number.isInteger(observation_index) &&
        observation_index >= 0 &&
        observation_index < inspection.preview.typed_observations.length &&
        !seen.has(observation_index) &&
        ROLES.includes(role) &&
        DISPOSITIONS.includes(disposition),
    );
    seen.add(observation_index);
    const occurrence = inspection.preview.typed_observations[observation_index];
    need(
      pointer(occurrence.json_pointer, 2048) &&
        occurrence.value.original_value.length > 0 &&
        withoutForbiddenControls(occurrence.json_pointer) &&
        withoutForbiddenControls(occurrence.value.original_value),
    );
    const assessment = humanAssessment(selected.human_assessment, role, disposition);
    size += bytes(occurrence.json_pointer) + (assessment === null ? 0 : bytes(assessment.text));
    need(size <= PREVIEW_LIMIT);
    return {
      observation_index: BigInt(observation_index),
      exactPointer: occurrence.json_pointer,
      role,
      disposition,
      human_assessment: assessment,
    };
  });
}

async function commandBody(pending, sourcePin, base, selected, hashBytes) {
  const capsules = [];
  for (const { exactPointer, ...row } of selected) {
    const raw = encoder.encode(exactPointer);
    capsules.push({
      ...row,
      pointer: {
        version: 'exact-utf8-v1',
        encoding: 'base64',
        data: btoa(String.fromCharCode(...raw)),
        byte_length: BigInt(raw.length),
        sha256: await hashText(exactPointer, hashBytes),
      },
    });
  }
  const body = canonical({
    contract_version: COMMAND,
    source_pin: sourcePin,
    base,
    initial_language: pending.initial_language,
    selected: capsules,
  });
  need(bytes(body) <= PREVIEW_LIMIT);
  const body_sha256 = await hashText(body, hashBytes);
  const selection_digest = await hashText(
    canonical({
      contract_version: REQUEST,
      analysis_unit_id: pending.analysis_unit_id,
      evidence_id: pending.evidence_id,
      command_digest: body_sha256,
    }),
    hashBytes,
  );
  return { body, body_sha256, selection_digest };
}

export async function prepareOfflineSelection(
  scope,
  inspection,
  baseRow,
  draftDetail,
  input,
  randomUUID,
  hashBytes = defaultHash,
) {
  const scoped = { ...scopePins(scope), ...authPins(scope) };
  validateInspection(inspection, scoped);
  const selected = copySelection(input, inspection);
  const base = baseFrom(scoped, inspection, baseRow, draftDetail, input.initial_language);
  const pending = {
    contract_version: OFFLINE_STORAGE_KEY,
    ...scoped,
    analysis_unit_id: inspection.source_binding.analysis_unit_id,
    evidence_id: inspection.source_binding.evidence_id,
    source_pin: inspection.source_pin,
    base,
    initial_language: input.initial_language,
    selected_count: selected.length,
    request_id: randomUUID(),
    idempotency_key: randomUUID(),
  };
  const { body, body_sha256, selection_digest } = await commandBody(
    pending,
    sourceWire(pending.source_pin),
    baseWire(base),
    selected,
    hashBytes,
  );
  return Object.freeze({
    pending: freeze(checkedPending({ ...pending, body_sha256, selection_digest }, scoped)),
    body,
  });
}

export async function offlineSelectionBody(pending, inspection, input, hashBytes = defaultHash) {
  // Work on a private closed copy across async boundaries.
  checkedPending(pending, pending);
  const saved = parseOfflinePending(JSON.stringify(pending), pending);
  validateInspection(inspection, saved);
  const sourcePin = sourceWire(saved.source_pin);
  const selected = copySelection(input, inspection);
  need(
    saved.analysis_unit_id === inspection.source_binding.analysis_unit_id &&
      saved.evidence_id === inspection.source_binding.evidence_id &&
      canonical(sourcePin) === canonical(sourceWire(inspection.source_pin)) &&
      saved.initial_language === input.initial_language &&
      saved.selected_count === selected.length,
  );
  const { body, body_sha256, selection_digest } = await commandBody(
    saved,
    sourcePin,
    baseWire(saved.base),
    selected,
    hashBytes,
  );
  need(body_sha256 === saved.body_sha256 && selection_digest === saved.selection_digest);
  return body;
}

export function parseOfflineSelectionReceipt(raw, pending) {
  checkedPending(pending, pending);
  const value = lossless(raw, 65536);
  shape(value, ['contract_version', 'selection_digest', 'source_pin', 'selected_count', 'draft']);
  shape(value.source_pin, SOURCE_KEYS);
  shape(value.draft, [
    'draft_id',
    'analysis_revision',
    'draft_digest',
    'evidence_set_digest',
    'state',
  ]);
  const draft = value.draft;
  need(
    value.contract_version === RECEIPT &&
      value.selection_digest === pending.selection_digest &&
      canonical(value.source_pin) === canonical(sourceWire(pending.source_pin)) &&
      value.selected_count === BigInt(pending.selected_count) &&
      uuid(draft.draft_id) &&
      draft.draft_id !== pending.base.draft_id &&
      draft.analysis_revision === baseWire(pending.base).revision + 1n &&
      digest(draft.draft_digest) &&
      digest(draft.evidence_set_digest) &&
      draft.state === 'proposed',
  );
  return freeze({
    ...display(value),
    selected_count: pending.selected_count,
    draft: {
      draft_id: draft.draft_id,
      analysis_revision_decimal: draft.analysis_revision.toString(),
      draft_digest: draft.draft_digest,
      evidence_set_digest: draft.evidence_set_digest,
      state: draft.state,
    },
  });
}
