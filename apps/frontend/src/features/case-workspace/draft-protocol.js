import { bytes as byteSize, uuid } from './protocol.js';
import { parseSubjectPage } from './subject-protocol.js';

// Read-only display contracts. Numeric wire integers become decimal strings;
// these DTOs must never be serialized as review mutation commands.
const MAX_INT64 = '9223372036854775807';
const RAW_LIMIT = 3 * 1024 * 1024;
const INTEGER = Symbol('draft integer token');
const authoringViews = new WeakMap();
const citationSources = new WeakMap();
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
  const result = Object.freeze({
    ...metadataDTO(value),
    content: display(value.content, capsules),
    author_principal_id: value.author_principal_id,
    contributor_principal_ids: display(value.contributor_principal_ids),
    created_at: value.created_at,
  });
  authoringViews.set(result, { value, owner: ownerPins(scope, false) });
  return result;
}

// Closed case-level approved snapshot metadata, with no implied content authority.
export function parseApprovedSnapshotPage(value, scope) {
  shape(value, ['contract_version', 'scope', 'items', 'next_after']);
  shape(value.scope, ['workspace_id', 'customer_id', 'case_id']);
  scopeMatch(value.scope, scope);
  need(value.contract_version === 'case-approved-analysis-index-page-v1');
  array(
    value.items,
    (row) => {
      shape(row, [
        'snapshot_id',
        'analysis_unit_id',
        'primary_sample_id',
        'schema_version',
        'content_digest',
        'approval_id',
        'approved_draft_id',
        'analysis_revision_decimal',
        'recorded_status',
        'status_revision_decimal',
        'created_at',
      ]);
      need(
        uuid(row.snapshot_id) &&
          uuid(row.analysis_unit_id) &&
          nullable(row.primary_sample_id, uuid) &&
          ['1.0', '1.1'].includes(row.schema_version) &&
          digest(row.content_digest) &&
          uuid(row.approval_id) &&
          uuid(row.approved_draft_id) &&
          decimal(row.analysis_revision_decimal, true) &&
          ['active', 'restricted', 'revoked'].includes(row.recorded_status) &&
          decimal(row.status_revision_decimal, true) &&
          utc(row.created_at) &&
          /\.\d{6}Z$/.test(row.created_at),
      );
    },
    0,
    25,
  );
  const ids = value.items.map((item) => item.snapshot_id);
  need(ids.every((id, i) => i === 0 || ids[i - 1] < id));
  need(
    value.next_after === null ||
      (uuid(value.next_after) && ids.length > 0 && value.next_after === ids.at(-1)),
  );
  need(byteSize(JSON.stringify(value)) <= 1024 * 1024);
  return display(value);
}

// Fixed read-only approved snapshot codec; integer tokens never pass through Number.
export async function parseApprovedSnapshotContent(raw, scope, selected) {
  const value = rawDraftJSON(raw);
  need(value && typeof value === 'object' && !Array.isArray(value));
  const { snapshot_id, created_at, review, ...content } = value;
  need(snapshot_id === selected.snapshot_id && utc(created_at) && utc(review?.approved_at));
  const timeKey = (v) =>
    v.replace(/(?:\.(\d{1,6}))?Z$/, (_, f = '') => '.' + f.padEnd(6, '0') + 'Z');
  need(
    timeKey(created_at) === timeKey(selected.created_at) &&
      timeKey(created_at) === timeKey(review.approved_at),
  );
  shape(review, [
    'approval_id',
    'reviewer_id',
    'approved_at',
    'draft_digest',
    'evidence_set_digest',
    'policy_version',
    'contributor_principal_ids',
  ]);
  need(
    uuid(review.approval_id) &&
      review.approval_id === selected.approval_id &&
      uuid(review.reviewer_id) &&
      digest(review.draft_digest) &&
      digest(review.evidence_set_digest),
  );
  integer(review.policy_version, true);
  array(review.contributor_principal_ids, uuid, 1);
  unique(review.contributor_principal_ids);
  need(!review.contributor_principal_ids.includes(review.reviewer_id));
  need(
    content.schema_version === selected.schema_version &&
      content.primary_sample_id === selected.primary_sample_id,
  );
  const pending = [];
  validateContent(content, scope, selected, pending);
  const hash = async (item) => sha256(new TextEncoder().encode(canonical(item)));
  need((await hash(value)) === selected.content_digest);
  need((await hash(content)) === review.draft_digest);
  const evidence = [...content.citations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  need((await hash(evidence)) === review.evidence_set_digest);
  const capsules = new WeakMap();
  for (const entry of pending) {
    need((await sha256(entry.bytes)) === entry.value.sha256);
    capsules.set(entry.value, entry.decoded);
  }
  return Object.freeze({
    snapshot_id,
    content_digest: selected.content_digest,
    created_at,
    review: display(review),
    content: display(content, capsules),
  });
}

const MANUAL_FIELDS = [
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
const SOURCE_PIN_FIELDS = [
  'evidence_id',
  'capture_id',
  'artifact_sha256',
  'artifact_size_bytes_decimal',
  'envelope_digest',
  'custody_revision_decimal',
  'deletion_epoch_decimal',
];
const PROVENANCE_FIELDS = [
  'schema_version',
  'evidence_id',
  'workspace_id',
  'customer_id',
  'case_id',
  'subject_sha256',
  'artifact_sha256',
  'rights_policy_ref',
  'source_type',
  'source_name',
  'collected_at',
  'observed_at',
  'asset_id',
  'attribution',
];
function ownerPins(scope, required = true) {
  scopeMatch(scope, scope);
  if (!required && (scope.origin === undefined || scope.principal_id === undefined)) return null;
  const url = new URL(scope.origin);
  need(
    uuid(scope.principal_id) &&
      url.origin === scope.origin &&
      !url.username &&
      !url.password &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))),
  );
  return Object.freeze(
    Object.fromEntries(
      ['origin', 'principal_id', 'workspace_id', 'customer_id', 'case_id'].map((key) => [
        key,
        scope[key],
      ]),
    ),
  );
}
function sameOwner(left, right) {
  need(left && right && Object.keys(left).every((key) => left[key] === right[key]));
}
function rawClone(value) {
  return rawDraftJSON(canonical(value));
}
function numericToken(value, positive = false, maximum = MAX_INT64) {
  need(decimal(value, positive, maximum));
  return Object.freeze({ [INTEGER]: value });
}
function unitCopy(unit, scope) {
  return parseSubjectPage(
    {
      contract_version: 'case-subject-page-v1',
      scope: Object.fromEntries(
        ['workspace_id', 'customer_id', 'case_id'].map((key) => [key, scope[key]]),
      ),
      kind: 'analysis-units',
      items: [unit],
      next_after: null,
    },
    'analysis-units',
    scope,
  ).items[0];
}
function provenance(value, scope) {
  shape(value, PROVENANCE_FIELDS);
  scopeMatch(value, scope);
  shape(value.rights_policy_ref, ['policy_id', 'version']);
  need(
    value.schema_version === '1.0' &&
      uuid(value.evidence_id) &&
      nullable(value.subject_sha256, digest) &&
      digest(value.artifact_sha256) &&
      identifier(value.rights_policy_ref.policy_id) &&
      ['provider_report', 'local_static', 'manual_import', 'analyst_observation'].includes(
        value.source_type,
      ) &&
      text(value.source_name) &&
      utc(value.collected_at) &&
      nullable(value.observed_at, utc) &&
      nullable(value.asset_id, uuid) &&
      nullable(value.attribution, text),
  );
  integer(value.rights_policy_ref.version, true);
}
export function citationSourcePath(scope, unit, evidence) {
  ownerPins(scope);
  need(uuid(unit?.analysis_unit_id) && uuid(evidence?.evidence_id));
  return (
    '/cases/' +
    scope.case_id +
    '/analysis-units/' +
    unit.analysis_unit_id +
    '/evidence/' +
    evidence.evidence_id +
    '/citation-source'
  );
}
export function parseCitationSource(raw, scope, unit, evidence) {
  const owner = ownerPins(scope);
  const selectedUnit = unitCopy(unit, scope);
  need(typeof raw === 'string' && byteSize(raw) <= 65536);
  const value = rawDraftJSON(raw);
  shape(value, [
    'contract_version',
    'scope',
    'analysis_unit',
    'source_pin',
    'provenance',
    'media_type',
    'locator_kinds',
  ]);
  shape(value.scope, ['workspace_id', 'customer_id', 'case_id']);
  scopeMatch(value.scope, scope);
  const receivedUnit = unitCopy(value.analysis_unit, scope);
  need(canonical(receivedUnit) === canonical(selectedUnit));
  const pin = value.source_pin;
  shape(pin, SOURCE_PIN_FIELDS);
  provenance(value.provenance, scope);
  need(
    value.contract_version === 'citation-source-v1' &&
      uuid(pin.evidence_id) &&
      uuid(pin.capture_id) &&
      digest(pin.artifact_sha256) &&
      digest(pin.envelope_digest) &&
      decimal(pin.artifact_size_bytes_decimal, true) &&
      decimal(pin.custody_revision_decimal, true) &&
      pin.deletion_epoch_decimal === '0' &&
      ['text/plain', 'application/json'].includes(value.media_type) &&
      pin.evidence_id === value.provenance.evidence_id &&
      pin.artifact_sha256 === value.provenance.artifact_sha256 &&
      value.provenance.subject_sha256 === (selectedUnit.primary_sample?.sha256 ?? null),
  );
  need(
    evidence?.recorded_availability === 'available' &&
      [
        'evidence_id',
        'capture_id',
        'artifact_sha256',
        'envelope_digest',
        'artifact_size_bytes_decimal',
        'custody_revision_decimal',
        'deletion_epoch_decimal',
      ].every((key) => evidence[key] === pin[key]) &&
      evidence.media_type === value.media_type &&
      evidence.source_type === value.provenance.source_type &&
      evidence.source_name === value.provenance.source_name &&
      evidence.subject_sha256 === value.provenance.subject_sha256,
  );
  const eligible =
    value.provenance.source_type === 'manual_import' && value.media_type === 'application/json'
      ? ['text', 'json_pointer_exact']
      : ['text'];
  array(value.locator_kinds, (item) => eligible.includes(item), 1, 2);
  need(canonical(value.locator_kinds) === canonical(eligible));
  const result = display(value);
  citationSources.set(result, { value, owner });
  return result;
}
function copySemantic(value, depth = 0, budget = { nodes: 0, bytes: 0 }) {
  need(depth <= 32 && ++budget.nodes <= 100000);
  if (value === null) return null;
  if (typeof value === 'string') {
    need(scalar(value));
    budget.bytes += byteSize(value);
    need(budget.bytes <= 2 * 1024 * 1024);
    return value;
  }
  need(value && typeof value === 'object');
  if (Array.isArray(value)) {
    need(Object.getPrototypeOf(value) === Array.prototype);
    array(value, () => true, 0, 1000);
    return Object.freeze(value.map((item) => copySemantic(item, depth + 1, budget)));
  }
  need([Object.prototype, null].includes(Object.getPrototypeOf(value)));
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(value);
  need(
    keys.length <= 5000 &&
      keys.every(
        (key) =>
          typeof key === 'string' &&
          key === key.normalize('NFC') &&
          descriptors[key].enumerable &&
          'value' in descriptors[key],
      ),
  );
  return Object.freeze(
    Object.fromEntries(
      keys.map((key) => [key, copySemantic(descriptors[key].value, depth + 1, budget)]),
    ),
  );
}
export function copyDraftInput(input) {
  shape(input, ['confirmed', 'initial_language', 'changes']);
  need(
    input.confirmed === true &&
      (input.initial_language === null || ['en', 'vi'].includes(input.initial_language)),
  );
  const changes = copySemantic(input.changes);
  need(
    !Array.isArray(changes) &&
      changes !== null &&
      Object.keys(changes).every((key) => MANUAL_FIELDS.includes(key)),
  );
  return Object.freeze({ confirmed: true, initial_language: input.initial_language, changes });
}
function normalizedProse(value) {
  if (typeof value === 'string') return value.normalize('NFC');
  if (Array.isArray(value)) return value.map(normalizedProse);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, normalizedProse(child)]),
    );
  return value;
}
function decodedCapsule(value) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    Uint8Array.from(atob(value.data), (char) => char.charCodeAt(0)),
  );
}
function indicatorFields(row, successor) {
  return {
    id: row.id,
    type: row.type,
    normalization_kind: successor
      ? row.normalization_kind
      : row.type === 'hash'
        ? ({ 32: 'md5', 40: 'sha1' }[row.value.length] ?? 'sha256')
        : row.type,
    original: successor ? decodedCapsule(row.original) : row.value,
    role: row.role,
    disposition: row.disposition,
    citation_ids: row.citation_ids,
    original_citation_ids: successor ? row.original_citation_ids : [],
  };
}
function citationFields(row) {
  const loc = row.locator;
  return {
    id: row.id,
    evidence_id: row.evidence_id,
    locator:
      loc.kind === 'json_pointer_exact'
        ? { kind: loc.kind, value: decodedCapsule(loc.pointer) }
        : { ...loc },
  };
}
export function manualDraftFields(view) {
  const base = authoringViews.get(view);
  need(base);
  const content = base.value.content;
  return display(
    Object.fromEntries(
      MANUAL_FIELDS.map((key) => [
        key,
        key === 'indicators'
          ? content.indicators.map((row) => indicatorFields(row, content.schema_version === '1.1'))
          : key === 'citations'
            ? content.citations.map(citationFields)
            : content[key],
      ]),
    ),
  );
}
export function normalizeManualObservable(kind, original) {
  need(typeof kind === 'string' && scalar(original) && byteSize(original) <= 4096);
  const sizes = { md5: 32, sha1: 40, sha256: 64 };
  if (Object.hasOwn(sizes, kind)) {
    const valid = original.length === sizes[kind] && /^[A-Fa-f0-9]+$/.test(original);
    return {
      status: valid ? 'normalized' : 'invalid',
      canonical: valid ? original.toLowerCase() : null,
    };
  }
  if (kind === 'filename')
    return { status: original ? 'normalized' : 'invalid', canonical: original };
  return { status: 'unsupported', canonical: null };
}
async function makeCapsule(value, maximum, allowEmpty, hashBytes) {
  need(scalar(value) && byteSize(value) <= maximum && (allowEmpty || value.length > 0));
  const raw = new TextEncoder().encode(value);
  const hash = await hashBytes(raw);
  need(digest(hash));
  return {
    version: 'exact-utf8-v1',
    encoding: 'base64',
    data: btoa(String.fromCharCode(...raw)),
    byte_length: numericToken(String(raw.length)),
    sha256: hash,
  };
}
async function changedIndicator(row, successor, existing, hashBytes) {
  shape(row, [
    'id',
    'type',
    'normalization_kind',
    'original',
    'role',
    'disposition',
    'citation_ids',
    'original_citation_ids',
  ]);
  if (existing && canonical(indicatorFields(existing, successor)) === canonical(row))
    return rawClone(existing);
  need(
    identifier(row.id) &&
      INDICATOR_TYPES.includes(row.type) &&
      (row.type === 'hash'
        ? ['md5', 'sha1', 'sha256'].includes(row.normalization_kind)
        : row.normalization_kind === row.type),
  );
  if (!successor) {
    need(text(row.original) && row.original_citation_ids.length === 0);
    return {
      id: row.id,
      type: row.type,
      value: row.original,
      role: row.role,
      disposition: row.disposition,
      citation_ids: [...row.citation_ids],
    };
  }
  const normalized = normalizeManualObservable(row.normalization_kind, row.original);
  return {
    id: row.id,
    type: row.type,
    original: await makeCapsule(row.original, 4096, false, hashBytes),
    normalization_version: 'reporter-observable-exact-v1',
    normalization_kind: row.normalization_kind,
    normalization_status: normalized.status,
    canonical:
      normalized.canonical === null
        ? null
        : await makeCapsule(normalized.canonical, 4096, true, hashBytes),
    role: row.role,
    disposition: row.disposition,
    citation_ids: [...row.citation_ids],
    original_citation_ids: [...row.original_citation_ids],
  };
}
async function changedCitation(row, successor, existing, sourceMap, used, hashBytes) {
  shape(row, ['id', 'evidence_id', 'locator']);
  if (existing && canonical(citationFields(existing)) === canonical(row)) return rawClone(existing);
  const source = sourceMap.get(row.evidence_id);
  need(source && identifier(row.id));
  const loc = row.locator;
  let result;
  if (loc.kind === 'text') {
    shape(loc, ['kind', 'value']);
    need(source.locator_kinds.includes('text') && text(loc.value));
    result = { ...loc };
  } else if (loc.kind === 'json_pointer_exact') {
    shape(loc, ['kind', 'value']);
    need(successor && source.locator_kinds.includes('json_pointer_exact'));
    pointer(loc.value);
    result = { kind: loc.kind, pointer: await makeCapsule(loc.value, 2048, true, hashBytes) };
  } else {
    shape(loc, ['kind', 'value']);
    need(
      !successor &&
        loc.kind === 'json_pointer' &&
        source.locator_kinds.includes('json_pointer_exact'),
    );
    need(loc.value === loc.value.normalize('NFC'));
    pointer(loc.value);
    result = { ...loc };
  }
  const provenanceFields = Object.fromEntries(
    Object.entries(source.provenance).filter(([key]) => key !== 'schema_version'),
  );
  used.set(source.source_pin.evidence_id, source.source_pin);
  return { id: row.id, ...rawClone(provenanceFields), locator: result, availability: 'available' };
}
function checkSample(content, unit) {
  need(
    content.analysis_unit_id === unit.analysis_unit_id &&
      content.subject_kind === unit.subject_kind &&
      content.primary_sample_id === unit.primary_sample_id,
  );
  if (unit.primary_sample) {
    need(
      content.sample &&
        content.sample.sha256 === unit.primary_sample.sha256 &&
        (content.sample.size_bytes === null ? null : integer(content.sample.size_bytes)) ===
          unit.primary_sample.size_bytes_decimal &&
        content.sample.name === unit.primary_sample.name &&
        content.sample.identity_status === unit.primary_sample.identity_status,
    );
  } else need(content.sample === null);
}
export async function composeDraftSave(scope, unit, sources, baseView, input, hashBytes = sha256) {
  const owner = ownerPins(scope);
  scope = owner;
  const selectedUnit = unitCopy(unit, scope);
  const copied = copyDraftInput(input);
  array(sources, () => true, 0, 1000);
  const sourceMap = new Map();
  for (const source of sources) {
    const entry = citationSources.get(source);
    need(entry);
    sameOwner(entry.owner, owner);
    need(entry.value.analysis_unit.analysis_unit_id === selectedUnit.analysis_unit_id);
    need(!sourceMap.has(entry.value.source_pin.evidence_id));
    sourceMap.set(entry.value.source_pin.evidence_id, entry.value);
  }
  let content, base;
  if (baseView === null) {
    need(['en', 'vi'].includes(copied.initial_language));
    need(
      MANUAL_FIELDS.filter((key) => key !== 'language').every((key) =>
        Object.hasOwn(copied.changes, key),
      ),
    );
    need(
      !Object.hasOwn(copied.changes, 'language') ||
        copied.changes.language === copied.initial_language,
    );
    const sample = selectedUnit.primary_sample;
    content = {
      schema_version: '1.1',
      canonicalization_profile: 'analysis-nfc-capsules-v1',
      workspace_id: scope.workspace_id,
      customer_id: scope.customer_id,
      case_id: scope.case_id,
      analysis_unit_id: selectedUnit.analysis_unit_id,
      subject_kind: selectedUnit.subject_kind,
      primary_sample_id: selectedUnit.primary_sample_id,
      analysis_revision: numericToken('1', true),
      language: copied.initial_language,
      sample: sample
        ? {
            sha256: sample.sha256,
            size_bytes:
              sample.size_bytes_decimal === null ? null : numericToken(sample.size_bytes_decimal),
            identity_status: sample.identity_status,
            name: sample.name,
          }
        : null,
    };
    base = { draft_id: null, revision: '0', draft_digest: null, evidence_set_digest: null };
  } else {
    const entry = authoringViews.get(baseView);
    need(entry && copied.initial_language === null && Object.keys(copied.changes).length > 0);
    sameOwner(entry.owner, owner);
    scopeMatch(entry.value.content, scope);
    content = rawClone(entry.value.content);
    checkSample(content, selectedUnit);
    const revision = integer(content.analysis_revision, true, '9223372036854775806');
    base = {
      draft_id: entry.value.draft_id,
      revision,
      draft_digest: entry.value.draft_digest,
      evidence_set_digest: entry.value.evidence_set_digest,
    };
    content.analysis_revision = numericToken(String(BigInt(revision) + 1n), true);
  }
  const used = new Map();
  const successor = content.schema_version === '1.1';
  const originalCitations = new Map((content.citations ?? []).map((row) => [row.id, row]));
  const originalIndicators = new Map((content.indicators ?? []).map((row) => [row.id, row]));
  // Input, unit and source observations are copied before the first async hash.
  for (const [key, value] of Object.entries(copied.changes)) {
    if (key !== 'citations' && key !== 'indicators') content[key] = normalizedProse(value);
  }
  if (Object.hasOwn(copied.changes, 'citations')) {
    array(copied.changes.citations, () => true, 1);
    content.citations = [];
    for (const row of copied.changes.citations)
      content.citations.push(
        await changedCitation(
          row,
          successor,
          originalCitations.get(row.id),
          sourceMap,
          used,
          hashBytes,
        ),
      );
  }
  if (Object.hasOwn(copied.changes, 'indicators')) {
    array(copied.changes.indicators, () => true);
    content.indicators = [];
    for (const row of copied.changes.indicators)
      content.indicators.push(
        await changedIndicator(row, successor, originalIndicators.get(row.id), hashBytes),
      );
  }
  checkSample(content, selectedUnit);
  const capsules = [];
  const revision = integer(content.analysis_revision, true);
  validateContent(
    content,
    scope,
    { analysis_unit_id: selectedUnit.analysis_unit_id, analysis_revision_decimal: revision },
    capsules,
  );
  for (const entry of capsules) need((await hashBytes(entry.bytes)) === entry.value.sha256);
  if (successor) {
    for (const row of content.indicators) {
      const expected = normalizeManualObservable(
        row.normalization_kind,
        decodedCapsule(row.original),
      );
      need(
        row.normalization_status === expected.status &&
          (row.canonical === null ? null : decodedCapsule(row.canonical)) === expected.canonical,
      );
    }
  }
  const contentWire = canonical(content);
  need(byteSize(contentWire) <= 2 * 1024 * 1024);
  const evidence = [...content.citations].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  const draftDigest = await hashBytes(new TextEncoder().encode(contentWire));
  const evidenceDigest = await hashBytes(new TextEncoder().encode(canonical(evidence)));
  need(digest(draftDigest) && digest(evidenceDigest));
  const body = canonical({
    content,
    base_revision: numericToken(base.revision),
    evidence_set_digest: evidenceDigest,
  });
  need(byteSize(contentWire) <= 2 * 1024 * 1024 && byteSize(body) <= 2 * 1024 * 1024);
  return Object.freeze({
    body,
    base: display(base),
    schema_version: content.schema_version,
    analysis_revision_decimal: revision,
    draft_digest: draftDigest,
    evidence_set_digest: evidenceDigest,
    initial_language: copied.initial_language,
    edited_fields: Object.freeze(Object.keys(copied.changes).sort()),
    source_pins: display(
      [...used.values()].sort((left, right) =>
        left.evidence_id < right.evidence_id ? -1 : left.evidence_id > right.evidence_id ? 1 : 0,
      ),
    ),
  });
}
export function readDraftSaveReceipt(raw, pins) {
  const value = rawDraftJSON(raw);
  shape(value, ['draft_id', 'analysis_revision', 'draft_digest', 'evidence_set_digest', 'state']);
  need(
    uuid(value.draft_id) &&
      value.draft_id !== pins.base.draft_id &&
      integer(value.analysis_revision, true) === pins.analysis_revision_decimal &&
      value.draft_digest === pins.draft_digest &&
      value.evidence_set_digest === pins.evidence_set_digest &&
      value.state === 'proposed',
  );
  return display(metadataDTO(value));
}

// Internal primitives shared by the closed report-context codec.
export const reportContextCodec = Object.freeze({
  scalar,
  raw: rawDraftJSON,
  canonical,
  integer,
  numericToken,
  shape,
  array,
  display,
  decimal,
  digest,
  utc,
  scopeMatch,
  sha256,
});
