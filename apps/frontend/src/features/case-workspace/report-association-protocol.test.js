import { createHash, webcrypto } from 'node:crypto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  parseReportAssociationPage,
  reportAssociationDetailPath,
  parseReportAssociationDetail,
  prepareReportAssociation,
  rebuildReportAssociation,
  parseReportAssociationPending,
  reportAssociationMutationPath,
  parseReportAssociationReceipt,
} from './report-association-protocol.js';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const scope = {
  origin: 'https://reporter.example.invalid',
  workspace_id: id(1),
  principal_id: id(2),
  customer_id: id(3),
  case_id: id(4),
  snapshot_id: id(5),
  snapshot_content_digest: 'a'.repeat(64),
};
const wireScope = {
  workspace_id: scope.workspace_id,
  customer_id: scope.customer_id,
  case_id: scope.case_id,
};
const canonical = (v) =>
  typeof v === 'bigint'
    ? String(v)
    : Array.isArray(v)
      ? '[' + v.map(canonical).join(',') + ']'
      : v && typeof v === 'object'
        ? '{' +
          Object.keys(v)
            .sort()
            .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
            .join(',') +
          '}'
        : JSON.stringify(v);
const hash = (v) => createHash('sha256').update(canonical(v)).digest('hex');
const hashBytes = async (v) => createHash('sha256').update(v).digest('hex');
const citations = ['c1', 'c2'];
const snapshot = {
  snapshot_id: id(5),
  content_digest: 'a'.repeat(64),
  content: {
    ...wireScope,
    citations: [
      { id: 'c1', asset_id: id(8), source_type: 'local_static' },
      { id: 'c2', asset_id: null, source_type: 'provider_report' },
    ],
  },
};
const context = {
  scope: wireScope,
  report_context_id: id(6),
  revision_decimal: '9007199254740993',
  current_revision_decimal: '9007199254740993',
  context_digest: 'b'.repeat(64),
  authority_digest: 'c'.repeat(64),
  assets: [{ asset_id: id(8), type: 'server' }],
};
const proposalBody = {
  ...wireScope,
  report_context_id: id(6),
  context_revision: 9007199254740993n,
  context_digest: 'b'.repeat(64),
  context_authority_digest: 'c'.repeat(64),
  snapshot_id: id(5),
  snapshot_content_digest: 'a'.repeat(64),
  asset_id: id(8),
  asset_kind: 'server',
  relation: 'relevant_to',
  supporting_citation_ids: citations,
  created_by: scope.principal_id,
};
const row = {
  proposal_id: id(7),
  report_context_id: id(6),
  context_revision_decimal: '9007199254740993',
  snapshot_id: id(5),
  snapshot_content_digest: 'a'.repeat(64),
  asset_id: id(8),
  asset_kind: 'server',
  relation: 'relevant_to',
  proposal_digest: hash(proposalBody),
  citation_set_digest: hash(citations),
  created_at: '2026-11-17T00:00:00.000000Z',
  association_decision_id: null,
  recorded_decision: 'pending',
  recorded_status: 'pending',
  status_revision_decimal: null,
};
const detail = (header = row) => ({
  contract_version: 'case-association-proposal-detail-v1',
  scope: wireScope,
  header,
  context_digest: 'b'.repeat(64),
  context_authority_digest: 'c'.repeat(64),
  asset: { asset_id: id(8), asset_kind: 'server', hostname: 'host', ip: '', os: 'Linux' },
  supporting_citation_ids: citations,
});
const page = () => ({
  contract_version: 'case-association-proposal-index-page-v1',
  scope: wireScope,
  items: [row],
  next_after: null,
});
let n;
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  n = 20;
});
afterEach(() => vi.unstubAllGlobals());
const randomUUID = () => id(n++);
it('validates case page and exact detail, permitting current decision status', async () => {
  const parsed = parseReportAssociationPage(page(), scope);
  expect(parsed.items[0].context_revision_decimal).toBe('9007199254740993');
  expect(reportAssociationDetailPath(scope, row)).toContain('proposal_digest=');
  const changed = {
    ...row,
    association_decision_id: id(10),
    recorded_decision: 'accepted',
    recorded_status: 'revoked',
    status_revision_decimal: '2',
  };
  const d = await parseReportAssociationDetail(JSON.stringify(detail(changed)), scope, row);
  expect(d.header.recorded_status).toBe('revoked');
  expect(Object.isFrozen(d.supporting_citation_ids)).toBe(true);
});
it.each(['scope', 'duplicate', 'extra', 'status', 'digest'])('rejects invalid pages %s', (kind) => {
  const p = structuredClone(page());
  if (kind === 'scope') p.scope.case_id = id(99);
  if (kind === 'duplicate') p.items.push(p.items[0]);
  if (kind === 'extra') p.items[0].extra = 1;
  if (kind === 'status') p.items[0].recorded_status = 'active';
  if (kind === 'digest') p.items[0].proposal_digest += '\n';
  expect(() => parseReportAssociationPage(p, scope)).toThrow();
});
it('rejects mismatched citations even with unchanged pins', async () => {
  const d = detail();
  d.supporting_citation_ids = [...citations].reverse();
  await expect(parseReportAssociationDetail(JSON.stringify(d), scope, row)).rejects.toThrow();
});
it('reconstructs exact proposal body and checks proposal/citation digests', async () => {
  const target = { operation: 'propose', context, snapshot },
    input = { asset_id: id(8), relation: 'relevant_to', supporting_citation_ids: citations };
  const { pending, body } = await prepareReportAssociation(
    scope,
    target,
    input,
    randomUUID,
    hashBytes,
  );
  expect(body).toContain('9007199254740993');
  expect(JSON.stringify(pending)).not.toContain('c1');
  expect(reportAssociationMutationPath(pending)).toContain('/association-proposals');
  expect(
    parseReportAssociationPending(JSON.stringify(pending), {
      origin: scope.origin,
      workspace_id: scope.workspace_id,
      principal_id: scope.principal_id,
    }),
  ).toEqual(pending);
  expect(
    await rebuildReportAssociation(
      pending,
      scope,
      { ...target, context: { ...context, current_revision_decimal: '9007199254740994' } },
      input,
      hashBytes,
    ),
  ).toBe(body);
  const receipt = {
    proposal_id: id(7),
    proposal_digest: hash(proposalBody),
    citation_set_digest: hash(citations),
  };
  expect(
    (await parseReportAssociationReceipt(JSON.stringify(receipt), pending, body, hashBytes))
      .proposal_id,
  ).toBe(id(7));
  receipt.proposal_digest = '0'.repeat(64);
  await expect(
    parseReportAssociationReceipt(JSON.stringify(receipt), pending, body, hashBytes),
  ).rejects.toThrow();
});
it('requires eligible asset-specific citation for discovered relation', async () => {
  const target = { operation: 'propose', context, snapshot };
  await expect(
    prepareReportAssociation(
      scope,
      target,
      { asset_id: id(8), relation: 'discovered_on', supporting_citation_ids: ['c2'] },
      randomUUID,
      hashBytes,
    ),
  ).rejects.toThrow();
  await expect(
    prepareReportAssociation(
      scope,
      target,
      { asset_id: id(8), relation: 'confirmed_on', supporting_citation_ids: [] },
      randomUUID,
      hashBytes,
    ),
  ).rejects.toThrow();
});
it('replays exact decision against the now-decided proposal', async () => {
  const d = await parseReportAssociationDetail(JSON.stringify(detail()), scope, row);
  const input = { decision: 'accepted', reason: 'Independent review', audience: 'internal' };
  const { pending, body } = await prepareReportAssociation(
    scope,
    { operation: 'decision', detail: d, snapshot },
    input,
    randomUUID,
    hashBytes,
  );
  expect(JSON.stringify(pending)).not.toContain(input.reason);
  const decided = {
    ...row,
    recorded_decision: 'accepted',
    recorded_status: 'active',
    status_revision_decimal: '1',
    association_decision_id: id(11),
  };
  const next = await parseReportAssociationDetail(JSON.stringify(detail(decided)), scope, row);
  expect(
    await rebuildReportAssociation(
      pending,
      scope,
      { operation: 'decision', detail: next, snapshot },
      input,
      hashBytes,
    ),
  ).toBe(body);
  const receipt = {
    proposal_id: row.proposal_id,
    proposal_digest: row.proposal_digest,
    citation_set_digest: row.citation_set_digest,
    association_decision_id: id(11),
    decision: 'accepted',
  };
  expect(
    (await parseReportAssociationReceipt(JSON.stringify(receipt), pending, body, hashBytes))
      .decision,
  ).toBe('accepted');
  receipt.decision = 'rejected';
  await expect(
    parseReportAssociationReceipt(JSON.stringify(receipt), pending, body, hashBytes),
  ).rejects.toThrow();
});
it('copies inputs before asynchronous hashing and rejects cross-session replay', async () => {
  const input = { asset_id: id(8), relation: 'relevant_to', supporting_citation_ids: ['c1'] };
  let go;
  const wait = new Promise((r) => {
    go = r;
  });
  const task = prepareReportAssociation(
    scope,
    { operation: 'propose', context, snapshot },
    input,
    randomUUID,
    async (b) => {
      await wait;
      return hashBytes(b);
    },
  );
  input.supporting_citation_ids.push('c2');
  go();
  const { pending, body } = await task;
  expect(body).not.toContain('c2');
  expect(() =>
    parseReportAssociationPending(JSON.stringify(pending), { ...scope, principal_id: id(99) }),
  ).toThrow();
});
it('reloads exact historical decision recovery without an index row', async () => {
  const parsed = await parseReportAssociationDetail(JSON.stringify(detail()), scope, row);
  const input = { decision: 'rejected', reason: 'Insufficient support', audience: 'customer' };
  const { pending, body } = await prepareReportAssociation(
    scope,
    { operation: 'decision', detail: parsed, snapshot },
    input,
    randomUUID,
    hashBytes,
  );
  const decided = {
    ...row,
    recorded_decision: 'rejected',
    recorded_status: 'rejected',
    association_decision_id: id(13),
  };
  const response = detail(decided);
  expect(reportAssociationDetailPath(scope, pending)).toContain(row.proposal_digest);
  const recovered = await parseReportAssociationDetail(JSON.stringify(response), scope, pending);
  expect(
    await rebuildReportAssociation(
      pending,
      scope,
      { operation: 'decision', detail: recovered, snapshot },
      input,
      hashBytes,
    ),
  ).toBe(body);
  response.context_digest = 'f'.repeat(64);
  await expect(
    parseReportAssociationDetail(JSON.stringify(response), scope, pending),
  ).rejects.toThrow();
});
