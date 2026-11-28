import { createHash, webcrypto } from 'node:crypto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  parseReportContextPage,
  reportContextDetailPath,
  parseReportContextDetail,
  prepareReportContext,
  rebuildReportContext,
  parseReportContextPending,
  parseReportContextReceipt,
  reportContextMutationPath,
} from './report-context-protocol.js';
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
const viewScope = {
  workspace_id: scope.workspace_id,
  customer_id: scope.customer_id,
  case_id: scope.case_id,
};
const asset = {
  asset_id: id(8),
  workspace_id: scope.workspace_id,
  customer_id: scope.customer_id,
  type: 'server',
  hostname: 'host',
  ip: '192.0.2.1',
  os: 'Linux',
  legacy_payload_json: '{"assessment":"giữ","score":0.5}',
};
const display = { title: 'Report', organization: 'Example', assessment_date: '2026-11-17' };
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
function detail() {
  const context = {
    report_context_id: id(6),
    revision: 9007199254740993n,
    workspace_id: scope.workspace_id,
    customer_id: scope.customer_id,
    report_type: 'full',
    rows: [asset],
  };
  return {
    contract_version: 'case-report-context-detail-v1',
    scope: viewScope,
    report_context_id: id(6),
    revision_decimal: '9007199254740993',
    current_revision_decimal: '9007199254740993',
    context_digest: hash(context),
    authority_digest: hash({ context, display }),
    display,
    assets: [asset],
  };
}
const input = () => ({
  display: { ...display },
  rows: [
    { asset_id: asset.asset_id, type: 'server', hostname: 'host', ip: '192.0.2.1', os: 'Linux' },
  ],
});
const pins = () => {
  let d = detail();
  return {
    report_context_id: d.report_context_id,
    revision_decimal: d.revision_decimal,
    authority_digest: d.authority_digest,
  };
};
let count;
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  count = 20;
});
afterEach(() => vi.unstubAllGlobals());
const randomUUID = () => id(count++);
it('validates closed index and exact detail preserving legacy bytes', async () => {
  const d = detail(),
    p = {
      contract_version: 'case-report-context-index-page-v1',
      scope: viewScope,
      items: [
        {
          report_context_id: d.report_context_id,
          revision_decimal: d.revision_decimal,
          context_digest: d.context_digest,
          authority_digest: d.authority_digest,
          asset_count: 1,
          created_at: '2026-11-17T00:00:00.000000Z',
        },
      ],
      next_after: null,
    };
  expect(parseReportContextPage(p, scope).items[0].revision_decimal).toBe('9007199254740993');
  expect(reportContextDetailPath(scope, pins())).toContain(
    'revision=9007199254740993&authority_digest=',
  );
  const v = await parseReportContextDetail(JSON.stringify(d), scope, pins());
  expect(v.assets[0].legacy_payload_json).toBe(asset.legacy_payload_json);
  expect(Object.isFrozen(v.assets)).toBe(true);
});
it('pins exact save and replays original body without persisting data', async () => {
  const base = await parseReportContextDetail(JSON.stringify(detail()), scope, pins());
  const prepared = await prepareReportContext(scope, base, input(), randomUUID, hashBytes);
  expect(prepared.body).toContain('9007199254740993');
  expect(prepared.body).toContain('legacy_payload_json');
  expect(JSON.stringify(prepared.pending)).not.toContain('giữ');
  expect(reportContextMutationPath(prepared.pending)).toContain('/revisions');
  expect(
    parseReportContextPending(JSON.stringify(prepared.pending), {
      origin: scope.origin,
      workspace_id: scope.workspace_id,
      principal_id: scope.principal_id,
    }),
  ).toEqual(prepared.pending);
  expect(await rebuildReportContext(prepared.pending, scope, base, input(), hashBytes)).toBe(
    prepared.body,
  );
  const modified = input();
  modified.rows[0].hostname = 'different';
  await expect(
    rebuildReportContext(prepared.pending, scope, base, modified, hashBytes),
  ).rejects.toThrow();
});
it('validates returned identity, mapping and both exact context hashes', async () => {
  const base = await parseReportContextDetail(JSON.stringify(detail()), scope, pins());
  const { pending, body } = await prepareReportContext(scope, base, input(), randomUUID, hashBytes);
  const context = {
    report_context_id: id(6),
    revision: 9007199254740994n,
    workspace_id: scope.workspace_id,
    customer_id: scope.customer_id,
    report_type: 'full',
    rows: [asset],
  };
  const receipt = {
    report_context_id: id(6),
    revision: 9007199254740994n,
    context_digest: hash(context),
    authority_digest: hash({ context, display }),
    asset_mapping: [{ client_row_key: 'row-1', asset_id: id(8) }],
  };
  const result = await parseReportContextReceipt(canonical(receipt), pending, body, hashBytes);
  expect(result.revision_decimal).toBe('9007199254740994');
  receipt.asset_mapping[0].asset_id = id(9);
  await expect(
    parseReportContextReceipt(canonical(receipt), pending, body, hashBytes),
  ).rejects.toThrow();
});
it.each(['wrong-scope', 'digest', 'asset', 'revision'])(
  'rejects invalid detail %s',
  async (kind) => {
    const v = structuredClone(detail());
    if (kind === 'wrong-scope') v.scope.case_id = id(99);
    if (kind === 'digest') v.context_digest = 'f'.repeat(64);
    if (kind === 'asset') v.assets[0].hostname = 'changed';
    if (kind === 'revision') v.current_revision_decimal = '1';
    await expect(parseReportContextDetail(JSON.stringify(v), scope, pins())).rejects.toThrow();
  },
);
it('copies input before async hashing', async () => {
  const source = input();
  source.rows[0].asset_id = null;
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const task = prepareReportContext(scope, null, source, randomUUID, async (bytes) => {
    await wait;
    return hashBytes(bytes);
  });
  source.rows[0].hostname = 'changed';
  release();
  const value = await task;
  expect(value.body).toContain('host');
  expect(value.body).not.toContain('changed');
  expect(value.body).toContain('"legacy_payload_json":"{}"');
});
it('verifies create receipt for a new server-assigned asset', async () => {
  const v = input();
  v.rows[0].asset_id = null;
  const { pending, body } = await prepareReportContext(scope, null, v, randomUUID, hashBytes);
  const row = { ...asset, asset_id: id(9), legacy_payload_json: '{}' };
  const context = {
    report_context_id: id(7),
    revision: 1,
    workspace_id: scope.workspace_id,
    customer_id: scope.customer_id,
    report_type: 'full',
    rows: [row],
  };
  const receipt = {
    report_context_id: id(7),
    revision: 1,
    context_digest: hash(context),
    authority_digest: hash({ context, display }),
    asset_mapping: [{ client_row_key: 'row-1', asset_id: id(9) }],
  };
  expect(
    (await parseReportContextReceipt(canonical(receipt), pending, body, hashBytes))
      .revision_decimal,
  ).toBe('1');
  receipt.authority_digest = 'b'.repeat(64);
  await expect(
    parseReportContextReceipt(canonical(receipt), pending, body, hashBytes),
  ).rejects.toThrow();
});
it('rejects untrusted base, modified context scope and changed recovery owner', async () => {
  const d = detail();
  await expect(prepareReportContext(scope, d, input(), randomUUID, hashBytes)).rejects.toThrow();
  const base = await parseReportContextDetail(JSON.stringify(d), scope, pins());
  const data = await prepareReportContext(scope, base, input(), randomUUID, hashBytes);
  const changed = { ...scope, principal_id: id(99) };
  expect(() => parseReportContextPending(JSON.stringify(data.pending), changed)).toThrow();
  const kind = input();
  kind.rows[0].type = 'client';
  await expect(rebuildReportContext(data.pending, scope, base, kind, hashBytes)).rejects.toThrow();
});
