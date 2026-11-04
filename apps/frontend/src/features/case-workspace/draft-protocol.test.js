import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDraftPage, parseDraftMetadata, parseDraftView } from './draft-protocol.js';
const source = JSON.parse(
  readFileSync('../../tests/fixtures/malware_analysis/draft_content_v1.json', 'utf8'),
);
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const scope = {
  workspace_id: source.workspace_id,
  customer_id: source.customer_id,
  case_id: source.case_id,
};
function canonical(value) {
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'string') return JSON.stringify(value.normalize('NFC'));
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => canonical(key) + ':' + canonical(value[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
function wire(value) {
  if (typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) return '[' + value.map(wire).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .map((key) => JSON.stringify(key) + ':' + wire(value[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
const hash = (value) => createHash('sha256').update(canonical(value)).digest('hex');
function fixture(edit = () => {}) {
  const content = structuredClone(source);
  edit(content);
  const row = {
    draft_id: id(30),
    analysis_unit_id: content.analysis_unit_id,
    analysis_revision_decimal: String(content.analysis_revision),
    draft_digest: hash(content),
    evidence_set_digest: hash(
      [...content.citations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    ),
    recorded_state: 'proposed',
    created_at: '2027-01-01T00:00:00.123456Z',
  };
  const metadata = {
    draft_id: row.draft_id,
    analysis_revision: content.analysis_revision,
    draft_digest: row.draft_digest,
    evidence_set_digest: row.evidence_set_digest,
    state: 'in_review',
  };
  const view = {
    ...metadata,
    content,
    author_principal_id: id(6),
    contributor_principal_ids: [id(6)],
    created_at: row.created_at,
  };
  return { row, metadata, view };
}
const page = (row) => ({
  contract_version: 'case-draft-index-page-v1',
  scope: { ...scope },
  items: [row],
  next_after: null,
});
function capsule(text) {
  const bytes = Buffer.from(text, 'utf8');
  return {
    version: 'exact-utf8-v1',
    encoding: 'base64',
    data: bytes.toString('base64'),
    byte_length: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
function successor(content) {
  content.schema_version = '1.1';
  content.canonicalization_profile = 'analysis-nfc-capsules-v1';
  content.citations.forEach((c) => {
    c.locator = { kind: 'json_pointer_exact', pointer: capsule('/e\u0301') };
  });
  content.indicators = [
    {
      id: 'domain-exact',
      type: 'domain',
      original: capsule('ExAmPlE.invalid'),
      normalization_version: 'reporter-observable-exact-v1',
      normalization_kind: 'domain',
      normalization_status: 'normalized',
      canonical: capsule('example.invalid'),
      role: 'static_string',
      disposition: 'unconfirmed',
      citation_ids: [content.citations[0].id],
      original_citation_ids: [content.citations[0].id],
    },
  ];
}
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());
describe('closed recorded draft pages', () => {
  it('copies and freezes all five recorded states with exact int64 text and no eligibility', () => {
    const f = fixture(),
      p = page(f.row);
    p.items = ['proposed', 'in_review', 'approved', 'rejected', 'superseded'].map((state, i) => ({
      ...f.row,
      draft_id: id(30 + i),
      recorded_state: state,
      analysis_revision_decimal: '9223372036854775807',
    }));
    p.next_after = p.items.at(-1).draft_id;
    const value = parseDraftPage(p, scope);
    expect(value.items.map((r) => r.recorded_state)).toEqual(p.items.map((r) => r.recorded_state));
    expect(value.items[0].analysis_revision_decimal).toBe('9223372036854775807');
    expect(Object.isFrozen(value.items[0])).toBe(true);
    p.items[0].recorded_state = 'rejected';
    expect(value.items[0].recorded_state).toBe('proposed');
    expect(value.items[0]).not.toHaveProperty('can_approve');
  });
  it.each([
    'foreign',
    'extra',
    'order',
    'duplicate',
    'cursor',
    'over25',
    'symbol',
    'accessor',
    'sparse',
    'alias',
  ])('refuses %s pages before display', (kind) => {
    const p = page(fixture().row);
    if (kind === 'foreign') p.scope.case_id = id(999);
    if (kind === 'extra') p.items[0].can_approve = true;
    if (kind === 'order') p.items.unshift({ ...p.items[0], draft_id: id(31) });
    if (kind === 'duplicate') p.items.push(p.items[0]);
    if (kind === 'cursor') p.next_after = id(999);
    if (kind === 'over25')
      p.items = Array.from({ length: 26 }, (_, i) => ({ ...p.items[0], draft_id: id(i + 30) }));
    if (kind === 'symbol') p[Symbol('hidden')] = true;
    if (kind === 'accessor')
      Object.defineProperty(p.items[0], 'draft_digest', {
        enumerable: true,
        get() {
          throw Error('getter executed');
        },
      });
    if (kind === 'sparse') p.items = new Array(1);
    if (kind === 'alias')
      p.items[0].draft_id = p.items[0].draft_id.toUpperCase().replace('00000000', 'ABCDEFAB');
    expect(() => parseDraftPage(p, scope)).toThrow();
  });
  it.each([
    '2024-01-01T24:00:00Z',
    '1900-02-29T00:00:00Z',
    '0000-01-01T00:00:00Z',
    '2024-01-01T00:00:60Z',
    '2024-01-01T00:00:00.1234567Z',
    '2024-01-01T00:00:00Z\n',
  ])('rejects non-contract UTC %s', (bad) => {
    const p = page(fixture().row);
    p.items[0].created_at = bad;
    expect(() => parseDraftPage(p, scope)).toThrow();
  });
});
describe('raw guarded draft responses', () => {
  it('preserves changed current state independently of recorded state and exact numeric revision', () => {
    const f = fixture((c) => {
      c.analysis_revision = 9223372036854775807n;
    });
    const dto = parseDraftMetadata(wire(f.metadata), scope, f.row);
    expect(dto.analysis_revision_decimal).toBe('9223372036854775807');
    expect(dto.state).toBe('in_review');
    expect(f.row.recorded_state).toBe('proposed');
    expect(dto).not.toHaveProperty('analysis_revision');
  });
  it.each(['"1"', '1.0', '1e0', '-1', '0', '9223372036854775808', '01', 'true', 'null'])(
    'refuses numeric aliases %s',
    (number) => {
      const f = fixture(),
        raw = wire(f.metadata).replace('"analysis_revision":1', '"analysis_revision":' + number);
      expect(() => parseDraftMetadata(raw, scope, f.row)).toThrow();
    },
  );
  it.each(['duplicate', 'normalizedduplicate', 'trailing', 'depth', 'size', 'unknown', 'pin'])(
    'refuses %s raw metadata without parser repair',
    (kind) => {
      const f = fixture();
      let raw = wire(f.metadata);
      if (kind === 'duplicate') raw = raw.replace('{', '{"state":"approved",');
      if (kind === 'normalizedduplicate') raw = raw.replace('{', '{"é":0,"e\\u0301":0,');
      if (kind === 'trailing') raw += '{}';
      if (kind === 'depth') raw = '['.repeat(34) + raw + ']'.repeat(34);
      if (kind === 'size') raw = ' '.repeat(3 * 1024 * 1024) + raw;
      if (kind === 'unknown') raw = raw.replace('{', '{"author_principal_id":"' + id(6) + '",');
      if (kind === 'pin') raw = raw.replace(f.row.draft_digest, 'b'.repeat(64));
      expect(() => parseDraftMetadata(raw, scope, f.row)).toThrow();
    },
  );
  it('validates genuine v1 body and displays all nested int64 fields without rounding', async () => {
    const f = fixture((c) => {
      c.analysis_revision = 9223372036854775807n;
      c.sample.size_bytes = 9007199254740993n;
      c.citations[0].rights_policy_ref.version = 9007199254740993n;
    });
    const dto = await parseDraftView(wire(f.view), scope, f.row);
    expect(dto.content.sample.size_bytes).toBe('9007199254740993');
    expect(dto.content.citations[0].rights_policy_ref.version).toBe('9007199254740993');
    expect(dto.content.analysis_revision).toBe('9223372036854775807');
    expect(Object.isFrozen(dto.content.summary)).toBe(true);
  });
  it('verifies v1.1 exact capsules using actual WebCrypto and preserves original/canonical/pointer bytes', async () => {
    const f = fixture(successor),
      dto = await parseDraftView(wire(f.view), scope, f.row);
    expect(dto.content.indicators[0].original.text).toBe('ExAmPlE.invalid');
    expect(dto.content.indicators[0].canonical.text).toBe('example.invalid');
    expect(dto.content.citations[0].locator.pointer.text).toBe('/e\u0301');
    expect(dto.content.citations[0].locator.pointer.byte_length).toBe('4');
    expect(dto.content.citations[0].locator.pointer.data).toBe(
      Buffer.from('/e\u0301').toString('base64'),
    );
  });
  it.each([
    'bodyhash',
    'evidencehash',
    'reference',
    'scope',
    'unit',
    'author',
    'capsulehash',
    'capsulelength',
    'capsuleutf8',
    'pointer',
    'section',
    'extra',
  ])('refuses %s content rather than displaying a partial draft', async (kind) => {
    const f = fixture(successor);
    if (kind === 'bodyhash') f.view.content.summary.text += ' changed';
    if (kind === 'evidencehash') f.view.content.citations[0].source_name += ' changed';
    if (kind === 'reference') f.view.content.summary.claim_ids = ['missing'];
    if (kind === 'scope') f.view.content.case_id = id(999);
    if (kind === 'unit') f.view.content.analysis_unit_id = id(999);
    if (kind === 'author') f.view.author_principal_id = id(99);
    if (kind === 'capsulehash') f.view.content.indicators[0].original.sha256 = 'a'.repeat(64);
    if (kind === 'capsulelength') f.view.content.indicators[0].original.byte_length++;
    if (kind === 'capsuleutf8')
      f.view.content.indicators[0].original = {
        ...capsule('x'),
        data: '/w==',
        sha256: createHash('sha256')
          .update(Buffer.from([255]))
          .digest('hex'),
      };
    if (kind === 'pointer') f.view.content.citations[0].locator.pointer = capsule('/bad~2');
    if (kind === 'section') {
      f.view.content.behaviors.status = 'assessed';
      f.view.content.behaviors.reason = null;
    }
    if (kind === 'extra') f.view.content.approved = true;
    if (!['bodyhash', 'evidencehash'].includes(kind)) {
      f.view.draft_digest = hash(f.view.content);
      f.row.draft_digest = f.view.draft_digest;
    }
    await expect(parseDraftView(wire(f.view), scope, f.row)).rejects.toThrow();
  });
});
