import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDraftView, normalizeManualObservable } from './draft-protocol.js';
import {
  DRAFT_SAVE_STORAGE_KEY,
  citationSourcePath,
  copyDraftInput,
  parseCitationSource,
  manualDraftFields,
  prepareDraftSave,
  draftSaveBody,
  parseDraftSavePending,
  draftSavePath,
  parseDraftSaveReceipt,
} from './draft-authoring-protocol.js';

const raw = JSON.parse(
  readFileSync('../../tests/fixtures/malware_analysis/draft_content_v1.json', 'utf8'),
);
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const scope = {
  workspace_id: raw.workspace_id,
  customer_id: raw.customer_id,
  case_id: raw.case_id,
  principal_id: id(900),
  origin: 'https://workspace.test',
};
const fields = [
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
const hash = (value) => createHash('sha256').update(value).digest('hex');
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
function unitFor(content, size = content.sample.size_bytes) {
  return {
    analysis_unit_id: content.analysis_unit_id,
    subject_kind: 'sample',
    primary_sample_id: content.primary_sample_id,
    primary_sample: {
      sample_id: content.primary_sample_id,
      sha256: content.sample.sha256,
      size_bytes_decimal: String(size),
      identity_status: content.sample.identity_status,
      name: content.sample.name,
    },
  };
}
function fixture() {
  const unit = unitFor(raw, '9223372036854775807');
  const original = raw.citations[0];
  const evidence = {
    evidence_id: original.evidence_id,
    capture_id: id(20),
    artifact_sha256: original.artifact_sha256,
    artifact_size_bytes_decimal: '100',
    envelope_digest: 'c'.repeat(64),
    custody_revision_decimal: '9223372036854775807',
    deletion_epoch_decimal: '0',
    source_name: 'Synthetic manual proof',
    source_type: 'manual_import',
    subject_sha256: raw.sample.sha256,
    media_type: 'application/json',
    recorded_availability: 'available',
  };
  const provenance = Object.fromEntries([
    ['schema_version', '1.0'],
    ...Object.entries(original).filter(([key]) => !['id', 'locator', 'availability'].includes(key)),
  ]);
  Object.assign(provenance, {
    source_type: 'manual_import',
    source_name: evidence.source_name,
    rights_policy_ref: { ...original.rights_policy_ref, version: 9007199254740993n },
  });
  const sourceRaw = {
    contract_version: 'citation-source-v1',
    scope: Object.fromEntries(
      ['workspace_id', 'customer_id', 'case_id'].map((key) => [key, scope[key]]),
    ),
    analysis_unit: unit,
    source_pin: Object.fromEntries(
      [
        'evidence_id',
        'capture_id',
        'artifact_sha256',
        'artifact_size_bytes_decimal',
        'envelope_digest',
        'custody_revision_decimal',
        'deletion_epoch_decimal',
      ].map((key) => [key, evidence[key]]),
    ),
    provenance,
    media_type: 'application/json',
    locator_kinds: ['text', 'json_pointer_exact'],
  };
  const source = parseCitationSource(canonical(sourceRaw), scope, unit, evidence);
  const changes = Object.fromEntries(fields.map((key) => [key, structuredClone(raw[key])]));
  changes.summary.text = 'Cafe\u0301 🧪';
  changes.citations = [
    {
      id: 'citation-1',
      evidence_id: evidence.evidence_id,
      locator: { kind: 'json_pointer_exact', value: '/e\u0301/🧪' },
    },
  ];
  changes.indicators = [
    {
      id: 'ioc-1',
      type: 'filename',
      normalization_kind: 'filename',
      original: 'e\u0301X.EXE ',
      role: 'artifact',
      disposition: 'unconfirmed',
      citation_ids: ['citation-1'],
      original_citation_ids: ['citation-1'],
    },
  ];
  return {
    unit,
    evidence,
    sourceRaw,
    source,
    input: { confirmed: true, initial_language: 'en', changes },
  };
}
let sequence;
const randomUUID = () => id(++sequence);
beforeEach(() => {
  sequence = 1000;
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => vi.unstubAllGlobals());

async function viewed(body, pending, auth = scope) {
  const row = {
    draft_id: id(100),
    analysis_unit_id: raw.analysis_unit_id,
    analysis_revision_decimal: pending.analysis_revision_decimal,
    draft_digest: pending.draft_digest,
    evidence_set_digest: pending.evidence_set_digest,
    recorded_state: 'superseded',
    created_at: '2026-11-12T00:00:00Z',
  };
  const contentRaw = body.slice(
    body.indexOf(',"content":') + ',"content":'.length,
    body.lastIndexOf(',"evidence_set_digest":'),
  );
  const viewRaw =
    '{"draft_id":"' +
    row.draft_id +
    '","analysis_revision":' +
    row.analysis_revision_decimal +
    ',"draft_digest":"' +
    row.draft_digest +
    '","evidence_set_digest":"' +
    row.evidence_set_digest +
    '","state":"superseded","content":' +
    contentRaw +
    ',"author_principal_id":"' +
    scope.principal_id +
    '","contributor_principal_ids":["' +
    scope.principal_id +
    '"],"created_at":"' +
    row.created_at +
    '"}';
  return parseDraftView(viewRaw, auth, row);
}

describe('manual draft authoring and frozen recovery', () => {
  it('matches independent Python canonical hashes while preserving exact literals and int64', async () => {
    const f = fixture();
    const { body, pending } = await prepareDraftSave(
      scope,
      f.unit,
      [f.source],
      null,
      f.input,
      randomUUID,
    );
    // Computed independently with actual DraftAnalysisContent11 and SaveDraftCommand.
    expect(pending.draft_digest).toBe(
      'ed9626fee8e9331f3833a54537b3df301862094c8a6b103e30289f95af642d3c',
    );
    expect(pending.evidence_set_digest).toBe(
      '2adeb14bcb5bb67245d51a60f7e28fff48256b95a64ae353831440d16c502901',
    );
    expect(pending.body_sha256).toBe(
      '72182e2391ee4677b83ffa93bceeef3ff7e742c914ac87b6d47643433dec226c',
    );
    expect(body).toContain('"size_bytes":9223372036854775807');
    expect(body).toContain('"version":9007199254740993');
    expect(body).toContain('Café 🧪');
    const saved = JSON.stringify(pending);
    for (const secret of ['Cafe', 'X.EXE', '/e', 'contributor', 'csrf'])
      expect(saved.includes(secret)).toBe(false);
    expect(pending.contract_version).toBe(DRAFT_SAVE_STORAGE_KEY);
    expect(pending.base.revision).toBe('0');
    expect(draftSavePath(pending)).toBe('/cases/' + scope.case_id + '/drafts');
    expect(
      await draftSaveBody(parseDraftSavePending(saved, scope), f.unit, [f.source], null, f.input),
    ).toBe(body);
  });

  it('keeps untouched successor capsules, variants and provenance through a partial edit', async () => {
    const f = fixture();
    const first = await prepareDraftSave(scope, f.unit, [f.source], null, f.input, randomUUID);
    const view = await viewed(first.body, first.pending);
    const form = manualDraftFields(view);
    expect(form.indicators[0].original).toBe('e\u0301X.EXE ');
    expect(form.citations[0].locator.value).toBe('/e\u0301/🧪');
    const second = await prepareDraftSave(
      scope,
      f.unit,
      [],
      view,
      {
        confirmed: true,
        initial_language: null,
        changes: { limitations: ['Updated analyst limitation.'] },
      },
      randomUUID,
    );
    const rebuilt = await viewed(second.body, second.pending);
    expect(rebuilt.content.indicators).toEqual(view.content.indicators);
    expect(rebuilt.content.citations).toEqual(view.content.citations);
    expect(rebuilt.content.narrative_variants).toEqual(view.content.narrative_variants);
    expect(second.pending.analysis_revision_decimal).toBe('2');
    expect(second.pending.source_pins).toEqual([]);
    expect(second.body).not.toContain('"text":"e');
    const same = await draftSaveBody(second.pending, f.unit, [], view, {
      confirmed: true,
      initial_language: null,
      changes: { limitations: ['Updated analyst limitation.'] },
    });
    expect(same).toBe(second.body);
  });

  it('reuses unchanged raw rows while another row in their collection changes', async () => {
    const f = fixture();
    const first = await prepareDraftSave(scope, f.unit, [f.source], null, f.input, randomUUID);
    const view = await viewed(first.body, first.pending);
    const form = manualDraftFields(view);
    const next = await prepareDraftSave(
      scope,
      f.unit,
      [],
      view,
      {
        confirmed: true,
        initial_language: null,
        changes: {
          citations: structuredClone(form.citations),
          indicators: structuredClone(form.indicators),
        },
      },
      randomUUID,
    );
    const rebuilt = await viewed(next.body, next.pending);
    expect(rebuilt.content.indicators).toEqual(view.content.indicators);
    expect(rebuilt.content.citations).toEqual(view.content.citations);
  });

  it('preserves legacy 1.0 instead of upgrading from display content', async () => {
    const content = structuredClone(raw);
    const draft_digest = hash(canonical(content));
    const evidence_set_digest = hash(canonical(content.citations));
    const row = {
      draft_id: id(100),
      analysis_unit_id: content.analysis_unit_id,
      analysis_revision_decimal: '1',
      draft_digest,
      evidence_set_digest,
      recorded_state: 'proposed',
      created_at: '2026-11-12T00:00:00Z',
    };
    const value = {
      draft_id: row.draft_id,
      analysis_revision: 1,
      draft_digest,
      evidence_set_digest,
      state: 'proposed',
      content,
      author_principal_id: scope.principal_id,
      contributor_principal_ids: [scope.principal_id],
      created_at: row.created_at,
    };
    const view = await parseDraftView(canonical(value), scope, row);
    const next = await prepareDraftSave(
      scope,
      unitFor(content),
      [],
      view,
      {
        confirmed: true,
        initial_language: null,
        changes: { limitations: ['Manual legacy revision.'] },
      },
      randomUUID,
    );
    expect(next.pending.schema_version).toBe('1.0');
    expect(next.body).toContain('"value":"https://example.invalid/Path?Key=Value"');
    expect(next.body).not.toContain('exact-utf8-v1');
    await expect(
      prepareDraftSave(
        scope,
        unitFor(content),
        [],
        { ...view },
        {
          confirmed: true,
          initial_language: null,
          changes: { limitations: ['Forged display copy'] },
        },
        randomUUID,
      ),
    ).rejects.toThrow();
  });

  it('increments a guarded int64 base exactly and refuses overflow', async () => {
    const f = fixture();
    const first = await prepareDraftSave(scope, f.unit, [f.source], null, f.input, randomUUID);
    const beforeMax = '9223372036854775806';
    const maximum = '9223372036854775807';
    const highBody = first.body.replace(
      '"analysis_revision":1,',
      '"analysis_revision":' + beforeMax + ',',
    );
    const contentRaw = highBody.slice(
      highBody.indexOf(',"content":') + ',"content":'.length,
      highBody.lastIndexOf(',"evidence_set_digest":'),
    );
    const pins = {
      ...first.pending,
      analysis_revision_decimal: beforeMax,
      draft_digest: hash(contentRaw),
    };
    const base = await viewed(highBody, pins);
    const next = await prepareDraftSave(
      scope,
      f.unit,
      [],
      base,
      {
        confirmed: true,
        initial_language: null,
        changes: { limitations: ['Exact final revision.'] },
      },
      randomUUID,
    );
    expect(next.pending.analysis_revision_decimal).toBe(maximum);
    expect(next.body).toContain('"base_revision":' + beforeMax);
    expect(next.body).toContain('"analysis_revision":' + maximum);
    const last = await viewed(next.body, next.pending);
    await expect(
      prepareDraftSave(
        scope,
        f.unit,
        [],
        last,
        {
          confirmed: true,
          initial_language: null,
          changes: { limitations: ['Overflow.'] },
        },
        randomUUID,
      ),
    ).rejects.toThrow();
  });

  it('rejects a changed or malformed source projection before authoring', () => {
    const f = fixture();
    for (const change of [
      (value) => {
        value.source_pin.capture_id = id(999);
      },
      (value) => {
        value.provenance.customer_id = id(999);
      },
      (value) => {
        value.provenance.raw_body = 'forbidden';
      },
      (value) => {
        value.locator_kinds = ['address'];
      },
      (value) => {
        value.analysis_unit.primary_sample.size_bytes_decimal = '9007199254740992';
      },
      (value) => {
        value.provenance.rights_policy_ref.version = '9007199254740993';
      },
    ]) {
      const changed = structuredClone(f.sourceRaw);
      change(changed);
      expect(() => parseCitationSource(canonical(changed), scope, f.unit, f.evidence)).toThrow();
    }
  });

  it('refuses source and raw-view reuse by another HUMAN or unit', async () => {
    const f = fixture();
    await expect(
      prepareDraftSave(
        { ...scope, principal_id: id(999) },
        f.unit,
        [f.source],
        null,
        f.input,
        randomUUID,
      ),
    ).rejects.toThrow();
    await expect(
      prepareDraftSave(
        scope,
        { ...f.unit, analysis_unit_id: id(998) },
        [f.source],
        null,
        f.input,
        randomUUID,
      ),
    ).rejects.toThrow();
    const first = await prepareDraftSave(scope, f.unit, [f.source], null, f.input, randomUUID);
    const caseOnly = Object.fromEntries(
      ['workspace_id', 'customer_id', 'case_id'].map((key) => [key, scope[key]]),
    );
    const view = await viewed(first.body, first.pending, caseOnly);
    await expect(
      prepareDraftSave(
        scope,
        f.unit,
        [],
        view,
        { confirmed: true, initial_language: null, changes: { limitations: ['x'] } },
        randomUUID,
      ),
    ).rejects.toThrow();
    expect(() =>
      parseDraftSavePending(JSON.stringify(first.pending), { ...scope, principal_id: id(999) }),
    ).toThrow();
  });

  it('captures input before asynchronous hashing and rejects changed replay input', async () => {
    const f = fixture();
    let entered, finish;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    let first = true;
    const hashing = async (data) => {
      if (first) {
        first = false;
        entered();
        await new Promise((resolve) => {
          finish = resolve;
        });
      }
      return hash(data);
    };
    const preparing = prepareDraftSave(
      scope,
      f.unit,
      [f.source],
      null,
      f.input,
      randomUUID,
      hashing,
    );
    await started;
    f.input.changes.summary.text = 'Changed after first await';
    finish();
    const result = await preparing;
    expect(result.body).toContain('Café 🧪');
    expect(result.body).not.toContain('Changed after first await');
    await expect(
      draftSaveBody(result.pending, f.unit, [f.source], null, f.input),
    ).rejects.toThrow();
  });

  it.each([
    (f) => {
      delete f.input.changes.limitations;
    },
    (f) => {
      f.input.changes.claims[0].citation_ids = ['missing'];
    },
    (f) => {
      f.input.changes.indicators[0].original_citation_ids = ['missing'];
    },
    (f) => {
      f.input.changes.citations[0].locator = { kind: 'text', value: 'e\u0301' };
    },
    (f) => {
      f.input.changes.citations[0].provenance = { forged: true };
    },
  ])('rejects incomplete, unsupported or unbound content', async (edit) => {
    const f = fixture();
    edit(f);
    await expect(
      prepareDraftSave(scope, f.unit, [f.source], null, f.input, randomUUID),
    ).rejects.toThrow();
  });

  it('rejects getters, exotic arrays, unknown fields and coercible objects before sending', () => {
    for (const changes of [
      { unknown: [] },
      {
        summary: {
          get text() {
            throw new Error('getter ran');
          },
        },
      },
      { claims: Object.assign([], { toJSON: () => [] }) },
      { summary: { text: { toJSON: () => 'text' } } },
    ])
      expect(() => copyDraftInput({ confirmed: true, initial_language: 'en', changes })).toThrow();
  });

  it('checks closed proposed receipts and exact original pins', async () => {
    const f = fixture();
    const { pending } = await prepareDraftSave(
      scope,
      f.unit,
      [f.source],
      null,
      f.input,
      randomUUID,
    );
    const receipt = {
      draft_id: id(200),
      analysis_revision: 1,
      draft_digest: pending.draft_digest,
      evidence_set_digest: pending.evidence_set_digest,
      state: 'proposed',
    };
    expect(parseDraftSaveReceipt(canonical(receipt), pending).analysis_revision_decimal).toBe('1');
    for (const change of [
      { state: 'approved' },
      { draft_digest: '0'.repeat(64) },
      { analysis_revision: 2 },
      { extra: true },
    ])
      expect(() => parseDraftSaveReceipt(canonical({ ...receipt, ...change }), pending)).toThrow();
    expect(citationSourcePath(scope, f.unit, f.evidence)).toContain('/citation-source');
  });
});

describe('backend observable normalization parity', () => {
  const cases = [
    ['md5', 'A'.repeat(32), 'normalized', 'a'.repeat(32)],
    ['md5', 'x'.repeat(32), 'invalid', null],
    ['sha1', 'a'.repeat(40), 'normalized', 'a'.repeat(40)],
    ['sha256', 'A'.repeat(64), 'normalized', 'a'.repeat(64)],
    ['sha256', ' A'.repeat(32), 'invalid', null],
    ['filename', 'e\u0301🧪.EXE ', 'normalized', 'e\u0301🧪.EXE '],
    ['filename', '', 'invalid', ''],
    ...['ip', 'domain', 'url', 'registry_key', 'mutex'].map((kind) => [
      kind,
      'Raw Value',
      'unsupported',
      null,
    ]),
  ];
  it.each(cases)(
    'matches the fixed Python normalizer for %s',
    (kind, original, status, canonicalValue) => {
      expect(normalizeManualObservable(kind, original)).toEqual({
        status,
        canonical: canonicalValue,
      });
    },
  );
});
