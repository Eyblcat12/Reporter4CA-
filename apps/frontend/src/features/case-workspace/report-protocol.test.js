import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { parseApprovedAnalysisPage, parseApprovedAnalysisView } from './report-protocol.js';
const source = JSON.parse(
  readFileSync('../../tests/fixtures/malware_analysis/draft_content_v1.json', 'utf8'),
);
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const scope = {
  workspace_id: source.workspace_id,
  customer_id: source.customer_id,
  case_id: source.case_id,
};
function canonical(v) {
  if (typeof v === 'bigint') return String(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object')
    return (
      '{' +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(v);
}
const hash = (v) => createHash('sha256').update(canonical(v)).digest('hex');
function fixture() {
  const content = structuredClone(source);
  content.analysis_revision = 9007199254740993n;
  const review = {
    approval_id: id(3),
    reviewer_id: id(4),
    approved_at: '2027-01-01T00:00:00Z',
    draft_digest: hash(content),
    evidence_set_digest: hash(
      [...content.citations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    ),
    policy_version: 1,
    contributor_principal_ids: [id(5)],
  };
  const snapshot = { ...content, snapshot_id: id(2), created_at: '2027-01-01T00:00:00Z', review };
  const row = {
    snapshot_id: id(2),
    analysis_unit_id: content.analysis_unit_id,
    primary_sample_id: content.primary_sample_id,
    schema_version: content.schema_version,
    content_digest: hash(snapshot),
    approval_id: id(3),
    approved_draft_id: id(6),
    analysis_revision_decimal: '9007199254740993',
    recorded_status: 'active',
    status_revision_decimal: '1',
    created_at: '2027-01-01T00:00:00.000000Z',
  };
  return { snapshot, row };
}
const page = (row) => ({
  contract_version: 'case-approved-analysis-index-page-v1',
  scope: { ...scope },
  items: [row],
  next_after: null,
});
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());
it('validates frozen page and lossless snapshot', async () => {
  const { snapshot, row } = fixture();
  const p = parseApprovedAnalysisPage(page(row), scope);
  const result = await parseApprovedAnalysisView(canonical(snapshot), scope, p.items[0]);
  expect(result.content.analysis_revision).toBe('9007199254740993');
  expect(result.review.policy_version).toBe('1');
  expect(Object.isFrozen(result.content)).toBe(true);
});
it.each(['scope', 'extra', 'duplicate', 'cursor', 'revision', 'digest', 'timestamp'])(
  'rejects invalid page %s',
  (kind) => {
    const p = page(fixture().row);
    if (kind === 'scope') p.scope.case_id = id(9);
    if (kind === 'extra') p.items[0].extra = true;
    if (kind === 'duplicate') p.items.push(p.items[0]);
    if (kind === 'cursor') p.next_after = id(9);
    if (kind === 'revision') p.items[0].analysis_revision_decimal = '9223372036854775808';
    if (kind === 'digest') p.items[0].content_digest += '\n';
    if (kind === 'timestamp') p.items[0].created_at = '2027-01-01T00:00:00Z';
    expect(() => parseApprovedAnalysisPage(p, scope)).toThrow();
  },
);
it.each(['digest', 'approval', 'scope', 'self', 'content', 'review', 'sample', 'time', 'inactive'])(
  'rejects invalid detail %s',
  async (kind) => {
    const { snapshot, row } = fixture();
    if (kind === 'digest') row.content_digest = '0'.repeat(64);
    if (kind === 'approval') row.approval_id = id(9);
    if (kind === 'scope') snapshot.case_id = id(9);
    if (kind === 'self')
      snapshot.review.contributor_principal_ids.push(snapshot.review.reviewer_id);
    if (kind === 'content') snapshot.summary.text += ' changed';
    if (kind === 'review') snapshot.review.draft_digest = '0'.repeat(64);
    if (kind === 'sample') row.primary_sample_id = id(9);
    if (kind === 'time') row.created_at = '2027-01-01T00:00:00.000001Z';
    if (kind === 'inactive') row.recorded_status = 'revoked';
    await expect(parseApprovedAnalysisView(canonical(snapshot), scope, row)).rejects.toThrow();
  },
);
function capsule(value) {
  const bytes = Buffer.from(value, 'utf8');
  return {
    version: 'exact-utf8-v1',
    encoding: 'base64',
    data: bytes.toString('base64'),
    byte_length: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
it('verifies exact decomposed capsule bytes independently of enclosing digests', async () => {
  const { snapshot, row } = fixture();
  snapshot.schema_version = '1.1';
  row.schema_version = '1.1';
  snapshot.canonicalization_profile = 'analysis-nfc-capsules-v1';
  snapshot.indicators = [];
  snapshot.citations[0].locator = { kind: 'json_pointer_exact', pointer: capsule('/e\u0301') };
  const { snapshot_id, created_at, review, ...content } = snapshot;
  review.draft_digest = hash(content);
  review.evidence_set_digest = hash(
    [...content.citations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  );
  row.content_digest = hash(snapshot);
  const value = await parseApprovedAnalysisView(canonical(snapshot), scope, row);
  expect(value.content.citations[0].locator.pointer.text).toBe('/e\u0301');
  snapshot.citations[0].locator.pointer.sha256 = '0'.repeat(64);
  const { snapshot_id: i, created_at: t, review: r, ...changed } = snapshot;
  expect(i).toBe(snapshot_id);
  expect(t).toBe(created_at);
  r.draft_digest = hash(changed);
  r.evidence_set_digest = hash(
    [...changed.citations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  );
  row.content_digest = hash(snapshot);
  await expect(parseApprovedAnalysisView(canonical(snapshot), scope, row)).rejects.toThrow();
});
