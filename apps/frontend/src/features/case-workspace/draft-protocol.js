import { bytes as byteSize, uuid } from './protocol.js';

// Read-only display contracts. Numeric wire integers become decimal strings;
// these DTOs must never be serialized as review mutation commands.
const MAX_INT64 = '9223372036854775807';
const RAW_LIMIT = 3 * 1024 * 1024;
const INTEGER = Symbol('draft integer token');
const STATES = ['proposed', 'in_review', 'approved', 'rejected', 'superseded'];
const CONFIDENCE = ['high', 'medium', 'low', 'unknown'];
const INDICATOR_TYPES = ['ip', 'hash', 'domain', 'url', 'filename', 'registry_key', 'mutex'];
const ROLES = ['static_string', 'network_contact', 'c2', 'artifact', 'persistence_path', 'unknown'];
const DISPOSITIONS = ['unconfirmed', 'suspicious', 'malicious', 'benign', 'unknown'];
const need = (condition) => {
  if (!condition) throw new Error('Invalid draft response.');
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
      (entry) => entry.enumerable && 'value' in entry,
    ),
  );
}
function scalar(value) {
  return (
    typeof value === 'string' &&
    !Array.from(value).some((char) => {
      const n = char.codePointAt(0);
      return (n >= 0xd800 && n <= 0xdfff) || (n < 32 && ![9, 10, 13].includes(n));
    })
  );
}
const text = (value, maximum = 8000) =>
  scalar(value) &&
  !!value.trim() &&
  value === value.normalize('NFC') &&
  Array.from(value).length <= maximum;
const digest = (value) =>
  typeof value === 'string' && value.length === 64 && /^[0-9a-f]{64}$/.test(value);
const identifier = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value) &&
  !/[^A-Za-z0-9_.:-]/.test(value);
const language = (value) =>
  typeof value === 'string' && /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(value) && !/[\r\n]/.test(value);
const nullable = (value, check) => value === null || check(value);
function decimal(value, positive = false, maximum = MAX_INT64) {
  return (
    typeof value === 'string' &&
    /^(?:0|[1-9][0-9]*)$/.test(value) &&
    !/[^0-9]/.test(value) &&
    (value.length < maximum.length || (value.length === maximum.length && value <= maximum)) &&
    (!positive || value !== '0')
  );
}
function integer(value, positive = false, maximum = MAX_INT64) {
  need(value && typeof value === 'object' && typeof value[INTEGER] === 'string');
  need(decimal(value[INTEGER], positive, maximum));
  return value[INTEGER];
}
function utc(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?Z$/.exec(value);
  if (!match || match[0] !== value) return false;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return (
    year >= 1 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  );
}
function array(value, validate, minimum = 0, maximum = 1000) {
  need(Array.isArray(value) && value.length >= minimum && value.length <= maximum);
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
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    need(descriptor && descriptor.enumerable && 'value' in descriptor);
    need(validate(descriptor.value) !== false);
  }
}
function unique(values) {
  need(new Set(values).size === values.length);
}
function refs(value, minimum = 0) {
  array(value, identifier, minimum);
  unique(value);
}
function references(values, permitted) {
  unique(values);
  need(values.every((value) => permitted.has(value)));
}
function scopeMatch(value, scope) {
  need(
    scope &&
      ['workspace_id', 'customer_id', 'case_id'].every(
        (key) => uuid(scope[key]) && value[key] === scope[key],
      ),
  );
}
function summary(value) {
  shape(value, [
    'draft_id',
    'analysis_unit_id',
    'analysis_revision_decimal',
    'draft_digest',
    'evidence_set_digest',
    'recorded_state',
    'created_at',
  ]);
  need(
    uuid(value.draft_id) &&
      uuid(value.analysis_unit_id) &&
      decimal(value.analysis_revision_decimal, true) &&
      digest(value.draft_digest) &&
      digest(value.evidence_set_digest) &&
      STATES.includes(value.recorded_state) &&
      utc(value.created_at),
  );
  return true;
}
function display(value, capsules = new WeakMap()) {
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, INTEGER)) return value[INTEGER];
    if (Array.isArray(value)) return Object.freeze(value.map((item) => display(item, capsules)));
    const result = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, display(item, capsules)]),
    );
    if (capsules.has(value)) result.text = capsules.get(value);
    return Object.freeze(result);
  }
  return value;
}
export function parseDraftPage(value, scope) {
  shape(value, ['contract_version', 'scope', 'items', 'next_after']);
  shape(value.scope, ['workspace_id', 'customer_id', 'case_id']);
  scopeMatch(value.scope, scope);
  need(value.contract_version === 'case-draft-index-page-v1');
  array(value.items, summary, 0, 25);
  const ids = value.items.map((item) => item.draft_id);
  need(ids.every((id, i) => i === 0 || ids[i - 1] < id));
  need(
    value.next_after === null ||
      (uuid(value.next_after) && ids.length > 0 && value.next_after === ids.at(-1)),
  );
  need(byteSize(JSON.stringify(value)) <= 1024 * 1024);
  return display(value);
}

// Parse numbers as private tokens before numeric conversion. No whole-response
// JSON.parse can lose integer digits, and normalized duplicate keys refuse early.
function rawDraftJSON(raw) {
  need(typeof raw === 'string' && byteSize(raw) <= RAW_LIMIT);
  let index = 0,
    nodes = 0;
  const space = () => {
    while (/[ \t\r\n]/.test(raw[index] ?? '\0')) index++;
  };
  function string() {
    need(raw[index] === '"');
    const start = index++;
    while (index < raw.length) {
      if (raw[index] === '\\') {
        index += 2;
        continue;
      }
      if (raw[index++] === '"') {
        const value = JSON.parse(raw.slice(start, index));
        need(scalar(value));
        return value;
      }
    }
    need(false);
  }
  function value(depth) {
    need(depth <= 32 && ++nodes <= 100000);
    space();
    if (raw[index] === '"') return string();
    if (raw[index] === '{') {
      index++;
      space();
      const object = Object.create(null),
        seen = new Set();
      if (raw[index] === '}') {
        index++;
        return object;
      }
      while (index < raw.length) {
        const key = string(),
          normalized = key.normalize('NFC');
        need(key === normalized && !seen.has(normalized) && seen.size < 5000);
        seen.add(normalized);
        space();
        need(raw[index++] === ':');
        object[key] = value(depth + 1);
        space();
        if (raw[index] === '}') {
          index++;
          return object;
        }
        need(raw[index++] === ',');
        space();
      }
      need(false);
    }
    if (raw[index] === '[') {
      index++;
      space();
      const result = [];
      if (raw[index] === ']') {
        index++;
        return result;
      }
      while (index < raw.length) {
        need(result.length < 5000);
        result.push(value(depth + 1));
        space();
        if (raw[index] === ']') {
          index++;
          return result;
        }
        need(raw[index++] === ',');
        space();
      }
      need(false);
    }
    for (const [token, decoded] of [
      ['true', true],
      ['false', false],
      ['null', null],
    ]) {
      if (raw.startsWith(token, index)) {
        index += token.length;
        return decoded;
      }
    }
    const number = /^(?:0|[1-9][0-9]*)/.exec(raw.slice(index));
    need(number && decimal(number[0]));
    index += number[0].length;
    return Object.freeze({ [INTEGER]: number[0] });
  }
  const result = value(0);
  space();
  need(index === raw.length);
  return result;
}
function metadataFields(value, scope, selected) {
  summary(selected);
  scopeMatch(scope, scope);
  need(
    value.draft_id === selected.draft_id &&
      integer(value.analysis_revision, true) === selected.analysis_revision_decimal &&
      value.draft_digest === selected.draft_digest &&
      value.evidence_set_digest === selected.evidence_set_digest &&
      STATES.includes(value.state),
  );
}
function metadataDTO(value) {
  return {
    draft_id: value.draft_id,
    analysis_revision_decimal: integer(value.analysis_revision, true),
    draft_digest: value.draft_digest,
    evidence_set_digest: value.evidence_set_digest,
    state: value.state,
  };
}
// Fixed receipt reader for command responses. It does not grant mutation authority.
export function parseDraftReceipt(raw, pins) {
  shape(pins, ['draft_id', 'analysis_revision_decimal', 'draft_digest', 'evidence_set_digest']);
  need(
    uuid(pins.draft_id) &&
      decimal(pins.analysis_revision_decimal, true) &&
      digest(pins.draft_digest) &&
      digest(pins.evidence_set_digest),
  );
  const value = rawDraftJSON(raw);
  shape(value, ['draft_id', 'analysis_revision', 'draft_digest', 'evidence_set_digest', 'state']);
  need(
    value.draft_id === pins.draft_id &&
      integer(value.analysis_revision, true) === pins.analysis_revision_decimal &&
      value.draft_digest === pins.draft_digest &&
      value.evidence_set_digest === pins.evidence_set_digest &&
      STATES.includes(value.state),
  );
  return Object.freeze(metadataDTO(value));
}
export function parseDraftMetadata(raw, scope, selectedRow) {
  const value = rawDraftJSON(raw);
  shape(value, ['draft_id', 'analysis_revision', 'draft_digest', 'evidence_set_digest', 'state']);
  metadataFields(value, scope, selectedRow);
  return Object.freeze(metadataDTO(value));
}
function narrative(value, extra = []) {
  shape(value, ['text', 'claim_ids', 'citation_ids', ...extra]);
  need(text(value.text, 32768));
  refs(value.claim_ids, 1);
  refs(value.citation_ids, 1);
}
function section(value, validateItem) {
  shape(value, ['status', 'reason', 'items']);
  need(
    ['assessed', 'not_assessed', 'not_applicable'].includes(value.status) &&
      nullable(value.reason, text),
  );
  array(value.items, validateItem);
  need(
    value.status === 'assessed'
      ? value.items.length > 0 && value.reason === null
      : value.items.length === 0 && value.reason !== null,
  );
}
function canonical(value) {
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, INTEGER)) return value[INTEGER];
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(value[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}
async function sha256(bytes) {
  const result = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), (n) => n.toString(16).padStart(2, '0')).join('');
}
function capsule(value, maximum, allowEmpty, pendingCapsules) {
  shape(value, ['version', 'encoding', 'data', 'byte_length', 'sha256']);
  need(
    value.version === 'exact-utf8-v1' &&
      value.encoding === 'base64' &&
      typeof value.data === 'string' &&
      value.data.length <= 5464 &&
      digest(value.sha256),
  );
  const length = integer(value.byte_length, !allowEmpty, String(maximum));
  need(value.data.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value.data));
  const binary = atob(value.data);
  need(btoa(binary) === value.data && String(binary.length) === length);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  need(scalar(decoded));
  pendingCapsules.push({ value, bytes, decoded });
  return decoded;
}
function pointer(value) {
  need(
    typeof value === 'string' &&
      Array.from(value).length <= 2048 &&
      (value === '' || value.startsWith('/')) &&
      !/~(?![01])/.test(value),
  );
}
function locator(value, successor, pendingCapsules) {
  need(value && typeof value === 'object');
  if (value.kind === 'address') {
    shape(value, ['kind', 'value', 'address_space']);
    need(
      typeof value.value === 'string' &&
        /^0x[0-9a-fA-F]{1,16}$/.test(value.value) &&
        !/[\r\n]/.test(value.value) &&
        ['rva', 'va', 'file_offset'].includes(value.address_space),
    );
  } else if (value.kind === 'text') {
    shape(value, ['kind', 'value']);
    need(text(value.value));
  } else if (successor && value.kind === 'json_pointer_exact') {
    shape(value, ['kind', 'pointer']);
    pointer(capsule(value.pointer, 2048, true, pendingCapsules));
  } else {
    need(!successor && value.kind === 'json_pointer');
    shape(value, ['kind', 'value']);
    need(value.value === value.value.normalize('NFC'));
    pointer(value.value);
  }
}
function validateContent(content, scope, selected, pendingCapsules) {
  const successor = content?.schema_version === '1.1';
  shape(content, [
    'schema_version',
    'workspace_id',
    'customer_id',
    'case_id',
    'analysis_unit_id',
    'primary_sample_id',
    'subject_kind',
    'analysis_revision',
    'language',
    'sample',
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
    ...(successor ? ['canonicalization_profile'] : []),
  ]);
  need(
    ['1.0', '1.1'].includes(content.schema_version) &&
      (!successor || content.canonicalization_profile === 'analysis-nfc-capsules-v1'),
  );
  scopeMatch(content, scope);
  need(
    content.analysis_unit_id === selected.analysis_unit_id &&
      integer(content.analysis_revision, true) === selected.analysis_revision_decimal &&
      language(content.language) &&
      nullable(content.scope_explanation, text),
  );
  if (content.subject_kind === 'sample') {
    need(uuid(content.primary_sample_id));
    shape(content.sample, ['sha256', 'size_bytes', 'identity_status', 'name']);
    need(
      digest(content.sample.sha256) &&
        ['verified', 'provider_resolved', 'user_asserted'].includes(
          content.sample.identity_status,
        ) &&
        nullable(content.sample.name, text),
    );
    if (content.sample.size_bytes !== null) integer(content.sample.size_bytes);
    else need(content.sample.identity_status !== 'verified');
  } else
    need(
      content.subject_kind === 'indicator_only' &&
        content.primary_sample_id === null &&
        content.sample === null,
    );
  narrative(content.summary);
  array(content.methods, (row) => {
    shape(row, ['id', 'kind', 'tool', 'version']);
    need(
      identifier(row.id) &&
        ['static', 'dynamic', 'provider', 'manual'].includes(row.kind) &&
        text(row.tool) &&
        text(row.version),
    );
  });
  need(content.methods.length > 0 || content.scope_explanation !== null);
  array(
    content.claims,
    (row) => {
      shape(row, [
        'id',
        'text',
        'kind',
        'confidence',
        'citation_ids',
        'contradicting_citation_ids',
      ]);
      need(
        identifier(row.id) &&
          text(row.text, 32768) &&
          ['direct_observation', 'provider_assessment', 'inference', 'hypothesis'].includes(
            row.kind,
          ) &&
          CONFIDENCE.includes(row.confidence),
      );
      refs(row.citation_ids, 1);
      refs(row.contradicting_citation_ids);
      need(!row.citation_ids.some((id) => row.contradicting_citation_ids.includes(id)));
    },
    1,
  );
  array(
    content.citations,
    (row) => {
      shape(row, [
        'id',
        'evidence_id',
        'workspace_id',
        'customer_id',
        'case_id',
        'subject_sha256',
        'artifact_sha256',
        'locator',
        'rights_policy_ref',
        'source_type',
        'source_name',
        'collected_at',
        'observed_at',
        'availability',
        'asset_id',
        'attribution',
      ]);
      scopeMatch(row, scope);
      need(
        identifier(row.id) &&
          uuid(row.evidence_id) &&
          nullable(row.subject_sha256, digest) &&
          digest(row.artifact_sha256) &&
          ['provider_report', 'local_static', 'manual_import', 'analyst_observation'].includes(
            row.source_type,
          ) &&
          text(row.source_name) &&
          utc(row.collected_at) &&
          nullable(row.observed_at, utc) &&
          ['available', 'expired', 'deleted', 'missing'].includes(row.availability) &&
          nullable(row.asset_id, uuid) &&
          nullable(row.attribution, text),
      );
      if (content.sample !== null) need(row.subject_sha256 === content.sample.sha256);
      shape(row.rights_policy_ref, ['policy_id', 'version']);
      need(identifier(row.rights_policy_ref.policy_id));
      integer(row.rights_policy_ref.version, true);
      locator(row.locator, successor, pendingCapsules);
    },
    1,
  );
  array(content.indicators, (row) => {
    shape(
      row,
      successor
        ? [
            'id',
            'type',
            'original',
            'normalization_version',
            'normalization_kind',
            'normalization_status',
            'canonical',
            'role',
            'disposition',
            'citation_ids',
            'original_citation_ids',
          ]
        : ['id', 'type', 'value', 'role', 'disposition', 'citation_ids'],
    );
    need(
      identifier(row.id) &&
        INDICATOR_TYPES.includes(row.type) &&
        ROLES.includes(row.role) &&
        DISPOSITIONS.includes(row.disposition),
    );
    refs(row.citation_ids, 1);
    if (successor) {
      need(
        row.normalization_version === 'reporter-observable-exact-v1' &&
          ['normalized', 'invalid', 'unsupported'].includes(row.normalization_status) &&
          (row.type === 'hash'
            ? ['md5', 'sha1', 'sha256'].includes(row.normalization_kind)
            : row.normalization_kind === row.type),
      );
      capsule(row.original, 4096, false, pendingCapsules);
      if (row.normalization_status === 'normalized')
        capsule(row.canonical, 4096, true, pendingCapsules);
      else need(row.canonical === null);
      refs(row.original_citation_ids, 1);
      references(row.original_citation_ids, new Set(row.citation_ids));
    } else need(text(row.value));
  });
  section(content.behaviors, (row) => {
    narrative(row, ['id', 'category']);
    need(identifier(row.id) && text(row.category));
  });
  shape(content.conclusion, ['status', 'reason', 'text', 'claim_ids', 'citation_ids']);
  const conclusion = content.conclusion;
  need(
    ['assessed', 'not_assessed', 'not_applicable'].includes(conclusion.status) &&
      nullable(conclusion.reason, text) &&
      nullable(conclusion.text, (v) => text(v, 32768)),
  );
  refs(conclusion.claim_ids);
  refs(conclusion.citation_ids);
  need(
    conclusion.status === 'assessed'
      ? conclusion.reason === null &&
          conclusion.text !== null &&
          conclusion.claim_ids.length > 0 &&
          conclusion.citation_ids.length > 0
      : conclusion.reason !== null &&
          conclusion.text === null &&
          conclusion.claim_ids.length === 0 &&
          conclusion.citation_ids.length === 0,
  );
  section(content.recommendations, (row) => {
    shape(row, ['id', 'text', 'related_claim_ids', 'rationale', 'priority', 'action_status']);
    need(
      identifier(row.id) &&
        text(row.text, 32768) &&
        text(row.rationale) &&
        ['low', 'medium', 'high', 'critical'].includes(row.priority) &&
        row.action_status === 'proposed',
    );
    refs(row.related_claim_ids, 1);
  });
  array(content.narrative_variants, (row) => {
    shape(row, ['variant_id', 'language', 'detail_level', 'sections', 'claim_ids', 'citation_ids']);
    need(
      identifier(row.variant_id) &&
        language(row.language) &&
        ['detailed', 'executive'].includes(row.detail_level),
    );
    refs(row.claim_ids, 1);
    refs(row.citation_ids, 1);
    array(
      row.sections,
      (entry) => {
        narrative(entry, ['section']);
        need(
          ['summary', 'findings', 'behaviors', 'conclusion', 'recommendations'].includes(
            entry.section,
          ),
        );
      },
      1,
    );
    unique(row.sections.map((entry) => entry.section));
    for (const entry of row.sections) {
      references(entry.claim_ids, new Set(row.claim_ids));
      references(entry.citation_ids, new Set(row.citation_ids));
    }
  });
  array(content.attack_mappings, (row) => {
    shape(row, [
      'id',
      'technique_id',
      'catalogue_version',
      'confidence',
      'claim_ids',
      'citation_ids',
    ]);
    need(
      identifier(row.id) &&
        typeof row.technique_id === 'string' &&
        /^T[0-9]{4}(?:\.[0-9]{3})?$/.test(row.technique_id) &&
        !/[\r\n]/.test(row.technique_id) &&
        text(row.catalogue_version) &&
        CONFIDENCE.includes(row.confidence),
    );
    refs(row.claim_ids, 1);
    refs(row.citation_ids, 1);
  });
  array(content.limitations, text, 1);
  for (const collection of [
    content.claims,
    content.indicators,
    content.citations,
    content.methods,
    content.behaviors.items,
    content.recommendations.items,
    content.attack_mappings,
  ])
    unique(collection.map((row) => row.id));
  unique(content.narrative_variants.map((row) => row.variant_id));
  unique(content.narrative_variants.map((row) => row.language + ':' + row.detail_level));
  const claims = new Map(content.claims.map((row) => [row.id, row])),
    citations = new Map(content.citations.map((row) => [row.id, row]));
  for (const row of content.claims) {
    references(row.citation_ids, citations);
    references(row.contradicting_citation_ids, citations);
  }
  for (const row of content.indicators) {
    references(row.citation_ids, citations);
    if (successor)
      need(
        row.original_citation_ids.every(
          (id) => citations.get(id)?.locator.kind === 'json_pointer_exact',
        ),
      );
  }
  const narratives = [
    content.summary,
    ...content.behaviors.items,
    content.conclusion,
    ...content.attack_mappings,
    ...content.narrative_variants.flatMap((row) => [row, ...row.sections]),
  ];
  for (const row of narratives) {
    references(row.claim_ids, claims);
    references(row.citation_ids, citations);
    const support = new Set(
      row.claim_ids.flatMap((id) => [
        ...claims.get(id).citation_ids,
        ...claims.get(id).contradicting_citation_ids,
      ]),
    );
    references(row.citation_ids, support);
  }
  for (const row of content.recommendations.items) references(row.related_claim_ids, claims);
}
export async function parseDraftView(raw, scope, selectedRow) {
  const value = rawDraftJSON(raw);
  shape(value, [
    'draft_id',
    'analysis_revision',
    'draft_digest',
    'evidence_set_digest',
    'state',
    'content',
    'author_principal_id',
    'contributor_principal_ids',
    'created_at',
  ]);
  metadataFields(value, scope, selectedRow);
  need(
    uuid(value.author_principal_id) &&
      utc(value.created_at) &&
      value.created_at === selectedRow.created_at,
  );
  array(value.contributor_principal_ids, uuid, 1);
  unique(value.contributor_principal_ids);
  need(value.contributor_principal_ids.includes(value.author_principal_id));
  const pendingCapsules = [];
  validateContent(value.content, scope, selectedRow, pendingCapsules);
  need((await sha256(new TextEncoder().encode(canonical(value.content)))) === value.draft_digest);
  const evidenceSet = [...value.content.citations].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  need(
    (await sha256(new TextEncoder().encode(canonical(evidenceSet)))) === value.evidence_set_digest,
  );
  const capsules = new WeakMap();
  for (const entry of pendingCapsules) {
    need((await sha256(entry.bytes)) === entry.value.sha256);
    capsules.set(entry.value, entry.decoded);
  }
  return Object.freeze({
    ...metadataDTO(value),
    content: display(value.content, capsules),
    author_principal_id: value.author_principal_id,
    contributor_principal_ids: display(value.contributor_principal_ids),
    created_at: value.created_at,
  });
}
