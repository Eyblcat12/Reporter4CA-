import { createHash, webcrypto } from 'node:crypto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { reportContextCodec as c } from './draft-protocol.js';
import {
  parseReportTemplateCatalog,
  parseStandalonePackCatalog,
  parseReportBindingPage,
  prepareReportBinding,
  rebuildReportBinding,
  parseReportBindingPending,
  reportBindingMutationPath,
  parseReportBindingReceipt,
} from './report-binding-protocol.js';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const hashBytes = async (bytes) => createHash('sha256').update(bytes).digest('hex');
const hash = (v) => createHash('sha256').update(c.canonical(v)).digest('hex');
const canonical = c.canonical;
const scope = {
  origin: 'https://reporter.example.invalid',
  workspace_id: id(1),
  principal_id: id(2),
  customer_id: id(3),
  case_id: id(4),
  snapshot_id: id(5),
  snapshot_content_digest: 'a'.repeat(64),
};
const wire = { workspace_id: id(1), customer_id: id(3), case_id: id(4) };
const views = ['full', 'server_only', 'client_only'];
const template = (view) => ({
  kind: 'default',
  template_key: `integrated-exact-${view}-v2`,
  template_sha256: 'b'.repeat(64),
  pack_id: null,
  pack_version: null,
  renderer_version: 'integrated-exact-v2',
});
const catalog = () => ({
  contract_version: 'case-integrated-template-catalog-v1',
  scope: { ...wire },
  items: views.map((report_type) => ({ report_type, template_identity: template(report_type) })),
});
const row = (kind, n) => ({
  asset_id: id(n),
  workspace_id: id(1),
  customer_id: id(3),
  type: kind,
  hostname: 'duplicate',
  ip: kind === 'server' ? '192.0.2.1' : '192.0.2.2',
  os: 'Synthetic',
  legacy_payload_json: '{"score":0.5}',
});
function fixture() {
  const assets = [row('server', 8), row('client', 9)];
  const ctx = {
    report_context_id: id(6),
    revision: c.numericToken('9007199254740993', true),
    workspace_id: id(1),
    customer_id: id(3),
    report_type: 'full',
    rows: assets,
  };
  const display = { title: 'Report', organization: 'Synthetic', assessment_date: '2026-11-19' };
  const context = {
    contract_version: 'case-report-context-detail-v1',
    scope: { ...wire },
    report_context_id: id(6),
    revision_decimal: '9007199254740993',
    current_revision_decimal: '9007199254740993',
    context_digest: hash(ctx),
    authority_digest: hash({ context: ctx, display }),
    display,
    assets,
  };
  const snapshot = {
    snapshot_id: id(5),
    content_digest: scope.snapshot_content_digest,
    content: {
      ...wire,
      schema_version: '1.1',
      language: 'vi',
      claims: [{ id: 'c2' }, { id: 'c1' }],
      indicators: [{ id: 'i2' }, { id: 'i1' }],
      citations: [
        { id: 'e2', asset_id: id(8), source_type: 'manual_import' },
        { id: 'e1', asset_id: null, source_type: 'provider_report' },
      ],
      narrative_variants: [{ variant_id: 'english' }, { variant_id: 'executive' }],
    },
  };
  const associations = assets.map((asset, index) => {
    const supporting_citation_ids = ['e2', 'e1'];
    const header = {
      proposal_id: id(20 + index),
      report_context_id: id(6),
      context_revision_decimal: context.revision_decimal,
      snapshot_id: id(5),
      snapshot_content_digest: scope.snapshot_content_digest,
      asset_id: asset.asset_id,
      asset_kind: asset.type,
      relation: 'relevant_to',
      proposal_digest: 'd'.repeat(64),
      citation_set_digest: hash(supporting_citation_ids),
      created_at: '2026-11-19T00:00:00.000000Z',
      association_decision_id: id(30 + index),
      recorded_decision: 'accepted',
      recorded_status: 'active',
      status_revision_decimal: '1',
    };
    return {
      contract_version: 'case-association-proposal-detail-v1',
      scope: { ...wire },
      header,
      context_digest: context.context_digest,
      context_authority_digest: context.authority_digest,
      asset: {
        asset_id: asset.asset_id,
        asset_kind: asset.type,
        hostname: asset.hostname,
        ip: asset.ip,
        os: asset.os,
      },
      supporting_citation_ids,
    };
  });
  return { context, snapshot, associations, catalog: parseReportTemplateCatalog(catalog(), scope) };
}
const input = (view = 'full') => ({
  report_type: view,
  audience: 'internal',
  language: 'vi',
  variant_omission_reason: 'Explicitly use complete approved native-language content.',
});
let count;
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  count = 60;
});
afterEach(() => vi.unstubAllGlobals());
const randomUUID = () => id(count++);
const build = (target = fixture(), value = input()) =>
  prepareReportBinding(scope, target, value, randomUUID, hashBytes);
const mutable = (value) => JSON.parse(JSON.stringify(value));

it('accepts only one exact v2 standalone Pack of the selected case', () => {
  const item = {
    kind: 'pack',
    pack_id: 'example-pack',
    pack_version: '2.0.0-pilot.1',
    template_key: `rptpack:example-pack:2.0.0-pilot.1:${'a'.repeat(64)}`,
    template_sha256: 'b'.repeat(64),
    renderer_version: 'malware-analysis-v2',
  };
  const catalog = {
    contract_version: 'case-standalone-pack-catalog-v1',
    scope: wire,
    items: [item],
  };
  expect(parseStandalonePackCatalog(catalog, scope).items).toEqual([item]);
  expect(parseStandalonePackCatalog({ ...catalog, items: [] }, scope).items).toEqual([]);
  for (const invalid of [
    { ...catalog, scope: { ...wire, case_id: id(99) } },
    { ...catalog, items: [item, item] },
    { ...catalog, items: [{ ...item, pack_version: '3.0.0' }] },
    { ...catalog, items: [{ ...item, renderer_version: 'malware-analysis-v1' }] },
    { ...catalog, items: [{ ...item, file_handle: id(99) }] },
  ]) {
    expect(() => parseStandalonePackCatalog(invalid, scope)).toThrow();
  }
});

it('validates exactly ordered signed catalog identities with no caller capability', () => {
  const parsed = parseReportTemplateCatalog(catalog(), scope);
  expect(Object.isFrozen(parsed.items[0].template_identity)).toBe(true);
  for (const change of [
    (v) => v.items.reverse(),
    (v) => v.items.push(v.items[0]),
    (v) => (v.scope.case_id = id(99)),
    (v) => (v.items[0].template_identity.pack_id = 'local'),
    (v) => (v.items[0].template_identity.template_key = 'unknown'),
    (v) => (v.items[0].template_identity.path = 'C:/x'),
    (v) => (v.items[0].template_identity.template_sha256 = 'A'.repeat(64)),
    (v) => (v.files = []),
  ]) {
    const value = catalog();
    change(value);
    expect(() => parseReportTemplateCatalog(value, scope)).toThrow();
  }
});
it('preserves complete original selection and exact large revision for all three views', async () => {
  const target = fixture(),
    selections = [];
  for (const view of views) {
    const result = await build(target, input(view)),
      command = c.raw(result.body);
    expect(result.body).toContain('"context_revision":9007199254740993');
    expect(command.requested_template_identity.template_key).toBe(`integrated-exact-${view}-v2`);
    expect(command.selection.selected_claim_ids).toEqual(['c2', 'c1']);
    expect(command.selection.selected_indicator_ids).toEqual(['i2', 'i1']);
    expect(command.selection.selected_citation_ids).toEqual(['e2', 'e1']);
    expect(command.selection.omissions.map((x) => x.id)).toEqual(['english', 'executive']);
    expect(command.selection.narrative_variant_id).toBeNull();
    expect(command.association_decision_ids).toEqual([id(30), id(31)]);
    selections.push(canonical(command.selection));
  }
  expect(new Set(selections).size).toBe(1);
});
it('refuses legacy snapshot, implicit choices, translation and blank omission reason', async () => {
  const legacy = fixture();
  legacy.snapshot.content.schema_version = '1.0';
  await expect(build(legacy)).rejects.toThrow();
  for (const delta of [
    { report_type: '' },
    { report_type: 'summary' },
    { audience: '' },
    { language: 'en' },
    { variant_omission_reason: '' },
    { variant_omission_reason: '\u0000' },
    { extra: true },
  ])
    await expect(build(fixture(), { ...input(), ...delta })).rejects.toThrow();
  const noVariants = fixture();
  noVariants.snapshot.content.narrative_variants = [];
  await expect(
    build(noVariants, { ...input(), variant_omission_reason: '' }),
  ).resolves.toBeTruthy();
});
it('rejects copied catalogs, wrong snapshot scope and altered context digest', async () => {
  const copied = fixture();
  copied.catalog = mutable(copied.catalog);
  await expect(build(copied)).rejects.toThrow();
  for (const change of [
    (t) => (t.snapshot.content.case_id = id(99)),
    (t) => (t.snapshot.snapshot_id = id(99)),
    (t) => (t.context.display.title = 'Changed'),
    (t) => (t.context.current_revision_decimal = '9007199254740994'),
    (t) => t.snapshot.content.claims.push(t.snapshot.content.claims[0]),
  ]) {
    const t = fixture();
    change(t);
    await expect(build(t)).rejects.toThrow();
  }
});
it('requires unique active decisions matched to exact context, snapshot and inventory', async () => {
  for (const change of [
    (t) => t.associations.push(t.associations[0]),
    (t) => (t.associations[0].header.recorded_status = 'revoked'),
    (t) => (t.associations[0].header.status_revision_decimal = '2'),
    (t) => (t.associations[0].header.recorded_decision = 'rejected'),
    (t) => (t.associations[0].header.snapshot_content_digest = 'e'.repeat(64)),
    (t) => (t.associations[0].context_authority_digest = 'e'.repeat(64)),
    (t) => (t.associations[0].asset.hostname = 'wrong'),
    (t) => (t.associations[0].supporting_citation_ids = ['e1', 'e2']),
    (t) => (t.associations[0].header.asset_kind = 'client'),
    (t) => (t.associations[1].header.association_decision_id = id(30)),
  ]) {
    const t = fixture();
    change(t);
    await expect(build(t)).rejects.toThrow();
  }
});
it('requires applicable asset per view and qualifying evidence for observed relations', async () => {
  const t = fixture();
  t.associations = t.associations.slice(0, 1);
  await expect(build(t, input('client_only'))).rejects.toThrow();
  await expect(build(t, input('server_only'))).resolves.toBeTruthy();
  t.associations[0].header.relation = 'confirmed_on';
  await expect(build(t)).rejects.toThrow();
  t.associations[0].supporting_citation_ids = ['e2'];
  t.associations[0].header.citation_set_digest = hash(['e2']);
  await expect(build(t)).resolves.toBeTruthy();
});
it('persists only bodyless pins and restores same HUMAN then strict selected scope', async () => {
  const { pending, body } = await build();
  const raw = JSON.stringify(pending);
  expect(raw).not.toContain('omission');
  expect(raw).not.toContain(id(30));
  expect(raw).not.toContain('selected_claim_ids');
  expect(raw).not.toContain('duplicate');
  expect(
    parseReportBindingPending(raw, {
      origin: scope.origin,
      workspace_id: scope.workspace_id,
      principal_id: scope.principal_id,
    }),
  ).toEqual(pending);
  for (const delta of [{ principal_id: id(90) }, { snapshot_id: id(90) }, { case_id: id(90) }])
    expect(() => parseReportBindingPending(raw, { ...scope, ...delta })).toThrow();
  expect(reportBindingMutationPath(pending)).toBe(
    `/cases/${id(4)}/integrated-contexts/${id(6)}/bindings`,
  );
  expect(body).toContain('Explicitly use');
});
it('replays exact original body with sorted set and historical base, denying any drift', async () => {
  const target = fixture(),
    { pending, body } = await build(target);
  target.context.current_revision_decimal = '9007199254740994';
  target.associations.reverse();
  expect(await rebuildReportBinding(pending, scope, target, input(), hashBytes)).toBe(body);
  for (const value of [
    { ...input(), audience: 'customer' },
    input('server_only'),
    { ...input(), variant_omission_reason: 'Changed reason' },
  ])
    await expect(rebuildReportBinding(pending, scope, target, value, hashBytes)).rejects.toThrow();
  target.associations.pop();
  await expect(rebuildReportBinding(pending, scope, target, input(), hashBytes)).rejects.toThrow();
});
it('validates only actual binding receipt fields and does not fabricate digest proof', async () => {
  const { pending, body } = await build();
  const receipt = {
    binding_id: id(77),
    report_context_id: id(6),
    binding_digest: 'f'.repeat(64),
    revision: 1,
    status: 'proposed',
  };
  expect(await parseReportBindingReceipt(canonical(receipt), pending, body, hashBytes)).toEqual({
    ...receipt,
    revision: undefined,
    revision_decimal: '1',
  });
});
it('refuses malformed, contradictory or expanded receipt and altered recovered body', async () => {
  const { pending, body } = await build();
  const receipt = {
    binding_id: id(77),
    report_context_id: id(6),
    binding_digest: 'f'.repeat(64),
    revision: 1,
    status: 'proposed',
  };
  for (const delta of [
    { revision: '1' },
    { revision: 2 },
    { report_context_id: id(99) },
    { status: 'validated' },
    { authority: 'yes' },
    { binding_digest: 'F'.repeat(64) },
  ])
    await expect(
      parseReportBindingReceipt(canonical({ ...receipt, ...delta }), pending, body, hashBytes),
    ).rejects.toThrow();
  await expect(
    parseReportBindingReceipt(canonical(receipt), pending, body + ' ', hashBytes),
  ).rejects.toThrow();
});
it('validates bounded ordered binding headers while retaining legacy metadata', () => {
  const row = {
    binding_id: id(70),
    report_context_id: id(6),
    revision_decimal: '1',
    report_context_revision_decimal: '9007199254740993',
    current_context_revision_decimal: '9007199254740994',
    binding_digest: 'f'.repeat(64),
    recorded_status: 'proposed',
    snapshot_id: id(5),
    content_digest: 'a'.repeat(64),
    schema_version: '1.1',
    binding_contract_version: 'integrated-exact-binding-v2',
    report_type: 'server_only',
  };
  const page = {
    contract_version: 'case-report-binding-index-page-v1',
    scope: { ...wire },
    items: [row],
    next_after: id(70),
  };
  expect(parseReportBindingPage(page, scope).items[0].report_context_revision_decimal).toBe(
    '9007199254740993',
  );
  for (const change of [
    (v) => v.items.push({ ...row }),
    (v) => (v.next_after = id(71)),
    (v) => (v.items[0].schema_version = '1.0'),
    (v) => (v.items[0].report_type = 'summary'),
    (v) => (v.items[0].revision_decimal = 1),
  ]) {
    const value = mutable(page);
    change(value);
    expect(() => parseReportBindingPage(value, scope)).toThrow();
  }
});
