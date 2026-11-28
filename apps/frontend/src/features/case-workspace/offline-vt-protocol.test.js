import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OFFLINE_STORAGE_KEY,
  offlinePreviewPath,
  offlineSelectionBody,
  offlineSelectionPath,
  parseOfflinePending,
  parseOfflinePreview,
  parseOfflineSelectionReceipt,
  prepareOfflineSelection,
} from './offline-vt-protocol.js';

const id = (value) => '00000000-0000-0000-0000-' + String(value).padStart(12, '0');
const a = 'a'.repeat(64);
const b = 'b'.repeat(64);
const c = 'c'.repeat(64);
const d = 'd'.repeat(64);
const artifact = '475c1c8cee8d532ce640400834f2cf26ea63dc06a4a2bca14e0397f9b04578e5';
const lastRevision = '9223372036854775806';
const nextRevision = '9223372036854775807';
const literal = 're\u0301sum\u00e9\u2028.txt';
const caseScope = { workspace_id: id(1), customer_id: id(3), case_id: id(4) };
const scope = { ...caseScope, origin: 'https://reporter.test', principal_id: id(2) };
const unit = {
  analysis_unit_id: id(5),
  subject_kind: 'sample',
  primary_sample_id: id(6),
  primary_sample: { sample_id: id(6), sha256: a, identity_status: 'user_asserted' },
};
const evidence = {
  evidence_id: id(7),
  capture_id: id(8),
  artifact_sha256: artifact,
  artifact_size_bytes_decimal: '310',
  custody_revision_decimal: lastRevision,
  deletion_epoch_decimal: '0',
  envelope_digest: b,
  source_type: 'manual_import',
  manual_origin: 'provider_export',
  source_name: 'Synthetic offline VT',
  subject_sha256: a,
  media_type: 'application/json',
  recorded_availability: 'available',
};
const row = {
  draft_id: id(9),
  analysis_unit_id: id(5),
  analysis_revision_decimal: lastRevision,
  draft_digest: c,
  evidence_set_digest: d,
  recorded_state: 'proposed',
  created_at: '2027-01-01T00:00:00Z',
};
const detail = {
  status: 'ready',
  mode: 'content',
  value: {
    draft_id: row.draft_id,
    analysis_revision_decimal: row.analysis_revision_decimal,
    draft_digest: c,
    evidence_set_digest: d,
    content: {
      ...caseScope,
      schema_version: '1.1',
      analysis_unit_id: id(5),
      primary_sample_id: id(6),
      sample: { sha256: a },
    },
  },
};

const occurrence = (kind, original, normalized, pointer) => ({
  disposition: 'unconfirmed',
  json_pointer: pointer,
  raw_sha256: artifact,
  relation: kind === 'filename' ? 'reported_filename' : 'reported_file_hash',
  role: 'artifact',
  value: {
    canonical_value: normalized,
    kind,
    normalization_version: 'reporter-observable-exact-v1',
    original_value: original,
    status: 'normalized',
    warnings: [],
  },
});

// Server-generated fixture hashes are pinned independently of the browser code.
// Source JSON used a decomposed filename with U+2028 and two integers above 2^53.
const preview = {
  acquisition: 'manual_unverified',
  completeness: { reason: 'offline-export-scope-unverified', status: 'unknown' },
  digest_profile: 'reporter-offline-preview-exact-json-v1',
  expected_subject_match: 'match',
  identity_status: 'user_asserted',
  parser_version: 'vt-v3-file-offline-v1',
  preview_digest: 'ffb8700470d1859fd78b86cf5274372afbdd71498aa21c5f802609980d092372',
  provider_analysis_time: null,
  provider_assessments: [
    {
      category: 'malicious',
      count: lastRevision,
      json_pointer: '/data/attributes/last_analysis_stats/malicious',
      kind: 'provider_aggregate_assessment',
      raw_sha256: artifact,
    },
  ],
  provider_id: 'virustotal',
  provider_modified_time: null,
  provider_report_id: a.toUpperCase(),
  raw_sha256: artifact,
  raw_size_bytes: 310,
  reported_size_bytes: nextRevision,
  reported_subject_sha256: a,
  typed_observations: [
    occurrence('sha256', a.toUpperCase(), a, '/data/id'),
    occurrence('sha256', a, a, '/data/attributes/sha256'),
    occurrence('filename', literal, literal, '/data/attributes/names/0'),
  ],
  warnings: [
    { code: 'missing-analysis-time', json_pointer: '/data/attributes/last_analysis_date' },
    { code: 'missing-engine-results', json_pointer: '/data/attributes/last_analysis_results' },
  ],
};
const source_binding = {
  contract_version: 'offline-vt-inspection-v1',
  scope: caseScope,
  analysis_unit_id: id(5),
  primary_sample_id: id(6),
  expected_subject_sha256: a,
  sample_identity_origin: 'user_asserted',
  evidence_id: id(7),
  capture_id: id(8),
  artifact_sha256: artifact,
  artifact_size_bytes: 310,
  envelope_digest: b,
  custody_revision: lastRevision,
  deletion_epoch: 0,
  source_type: 'manual_import',
  source_name: evidence.source_name,
  source_subject_sha256: a,
  rights_policy_ref: { policy_id: 'offline-source', version: 1 },
  collected_at: '2027-01-01T00:00:00.123456Z',
};
function wire(value) {
  return JSON.stringify(value).replace(/"(922337203685477580[67])"/g, '$1');
}
const raw = wire({ preview, source_binding });
const choice = (language = null) => ({
  confirmed: true,
  initial_language: language,
  selected: [
    {
      observation_index: 2,
      role: 'c2',
      disposition: 'suspicious',
      human_assessment: {
        kind: 'hypothesis',
        text: 'Possible \u{1f608} file in the analyst notes',
        confidence: 'unknown',
      },
    },
  ],
});

let serial;
const randomUUID = () => id(serial++);
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  serial = 20;
});
afterEach(() => vi.unstubAllGlobals());

const inspect = () => parseOfflinePreview(raw, scope, unit, evidence);
const prepare = async (input = choice(), inspection = null) =>
  prepareOfflineSelection(scope, inspection ?? (await inspect()), row, detail, input, randomUUID);

describe('offline VirusTotal exact preview', () => {
  it('preserves literal and int64 values and matches the Python-server digest', async () => {
    const inspection = await inspect();
    expect(inspection.preview.typed_observations[2].value.original_value).toBe(literal);
    expect(inspection.preview.provider_assessments[0].count).toBe(lastRevision);
    expect(inspection.preview.reported_size_bytes).toBe(nextRevision);
    expect(inspection.source_pin.custody_revision).toBe(lastRevision);
    expect(Object.isFrozen(inspection.preview.typed_observations[2].value)).toBe(true);
    expect(offlinePreviewPath(scope, unit, evidence)).toBe(
      ['/cases', id(4), 'analysis-units', id(5), 'evidence', id(7), 'offline-vt-preview'].join('/'),
    );
  });

  it.each([
    raw.replace('re\u0301sum', 'r\u00e9sum'),
    raw.replace('"count":9223372036854775806', '"count":9223372036854775807'),
    raw.replace('"count":9223372036854775806', '"count":9223372036854775808'),
    raw.replace('"count":9223372036854775806', '"count":1e0'),
    raw.replace('"raw_size_bytes":310', '"raw_size_bytes":310,"raw\\u005fsize_bytes":310'),
    raw.replace('"source_name":', '"foreign":true,"source_name":'),
  ])('rejects altered exact data, numbers and unexpected shape', async (tampered) => {
    await expect(parseOfflinePreview(tampered, scope, unit, evidence)).rejects.toThrow();
  });

  it('keeps a Python-parsed empty filename inspectable but unselectable', async () => {
    const raw_sha256 = 'f1641905626b837c1b19a8ff39e64c846b68f7674300b5a01cc19ad1d88ad9e3';
    const json_pointer = '/data/attributes/names/1';
    const empty = occurrence('filename', '', '', json_pointer);
    empty.value.status = 'invalid';
    empty.value.warnings = ['empty-filename'];
    const inspection = await parseOfflinePreview(
      wire({
        source_binding: {
          ...source_binding,
          artifact_sha256: raw_sha256,
          artifact_size_bytes: 313,
        },
        preview: {
          ...preview,
          raw_sha256,
          raw_size_bytes: 313,
          preview_digest: '87fb92705c29675747d1b0aba7d645d6e3281f2ba09385fbf230bb2da3d5308c',
          provider_assessments: preview.provider_assessments.map((item) => ({
            ...item,
            raw_sha256,
          })),
          typed_observations: [...preview.typed_observations, empty].map((item) => ({
            ...item,
            raw_sha256,
          })),
          warnings: [{ code: 'invalid-observable', json_pointer }, ...preview.warnings],
        },
      }),
      scope,
      unit,
      { ...evidence, artifact_sha256: raw_sha256, artifact_size_bytes_decimal: '313' },
    );
    expect(inspection.preview.typed_observations[3].value).toMatchObject({
      original_value: '',
      canonical_value: '',
      status: 'invalid',
      warnings: ['empty-filename'],
    });
    const input = choice();
    input.selected[0].observation_index = 3;
    await expect(prepare(input, inspection)).rejects.toThrow();
  });

  it('requires the chosen source and scope, including exact custody revision', async () => {
    await expect(
      parseOfflinePreview(raw, scope, unit, {
        ...evidence,
        custody_revision_decimal: nextRevision,
      }),
    ).rejects.toThrow();
    await expect(
      parseOfflinePreview(raw, { ...scope, case_id: id(99) }, unit, evidence),
    ).rejects.toThrow();
    expect(() =>
      offlinePreviewPath(scope, unit, { ...evidence, media_type: 'text/plain' }),
    ).toThrow();
  });
});

describe('offline VirusTotal exact command, recovery and receipt', () => {
  it('matches Python-server command and route digests for an int64 successor', async () => {
    const { pending, body } = await prepare();
    expect(pending.body_sha256).toBe(
      '776338bc1655174e3eec8bd4943575798bc0d25c6adfe24f042a20b43d793b96',
    );
    expect(pending.selection_digest).toBe(
      '39f327316006ad671e7895352cb6af5c1fba091440de06d07a26db29f589d217',
    );
    expect(createHash('sha256').update(body).digest('hex')).toBe(pending.body_sha256);
    expect(body).toContain('"revision":9223372036854775806');
    expect(pending.base.revision).toBe(lastRevision);
    expect(pending.contract_version).toBe(OFFLINE_STORAGE_KEY);
    expect(offlineSelectionPath(pending)).toContain('/offline-vt-selections');
    expect(JSON.stringify(pending)).not.toContain('analyst notes');
    expect(JSON.stringify(pending)).not.toContain('observation_index');
    expect(JSON.stringify(pending)).not.toContain('/data/attributes');
    expect(Object.isFrozen(pending.source_pin)).toBe(true);
  });

  it('does not reuse a verified preview under another principal in the same case', async () => {
    await expect(
      prepareOfflineSelection(
        { ...scope, principal_id: id(77) },
        await inspect(),
        row,
        detail,
        choice(),
        randomUUID,
      ),
    ).rejects.toThrow();
  });

  it('reconstructs exact body after reload with the same preview and analyst choices', async () => {
    const { pending, body } = await prepare();
    const restored = parseOfflinePending(JSON.stringify(pending), scope);
    expect(await offlineSelectionBody(restored, await inspect(), choice())).toBe(body);
    const changed = choice();
    changed.selected[0].human_assessment.text = 'Different assertion';
    await expect(offlineSelectionBody(restored, await inspect(), changed)).rejects.toThrow();
    expect(() =>
      parseOfflinePending(JSON.stringify(pending), { ...scope, principal_id: id(77) }),
    ).toThrow();
    expect(() =>
      parseOfflinePending(JSON.stringify({ ...pending, selected: [] }), scope),
    ).toThrow();
  });

  it('uses explicit first-draft input and refuses unsupported or malformed choices', async () => {
    const first = await prepare(choice('vi'));
    expect(first.pending.base).toEqual({
      revision: '0',
      draft_id: null,
      draft_digest: null,
      evidence_set_digest: null,
    });
    await expect(prepare(choice('fr'))).rejects.toThrow();
    await expect(prepare({ ...choice(), confirmed: false })).rejects.toThrow();
    const duplicate = choice();
    duplicate.selected.push(duplicate.selected[0]);
    await expect(prepare(duplicate)).rejects.toThrow();
    const noAssessment = choice();
    noAssessment.selected[0].human_assessment = null;
    await expect(prepare(noAssessment)).rejects.toThrow();
    const inspection = await inspect();
    await expect(prepare(choice(), { ...inspection })).rejects.toThrow();
    const oldBase = {
      ...detail,
      value: { ...detail.value, content: { ...detail.value.content, schema_version: '1.0' } },
    };
    await expect(
      prepareOfflineSelection(scope, inspection, row, oldBase, choice(), randomUUID),
    ).rejects.toThrow();
  });

  it('verifies the exact returned source, route digest and successor revision', async () => {
    const { pending } = await prepare();
    const receipt = {
      contract_version: 'offline-vt-selection-receipt-v1',
      selection_digest: pending.selection_digest,
      selected_count: 1,
      source_pin: { ...pending.source_pin, artifact_size_bytes: 310, deletion_epoch: 0 },
      draft: {
        draft_id: id(80),
        analysis_revision: nextRevision,
        draft_digest: c,
        evidence_set_digest: d,
        state: 'proposed',
      },
    };
    expect(
      parseOfflineSelectionReceipt(wire(receipt), pending).draft.analysis_revision_decimal,
    ).toBe(nextRevision);
    expect(() =>
      parseOfflineSelectionReceipt(wire({ ...receipt, selection_digest: b }), pending),
    ).toThrow();
    expect(() =>
      parseOfflineSelectionReceipt(
        wire({ ...receipt, draft: { ...receipt.draft, analysis_revision: lastRevision } }),
        pending,
      ),
    ).toThrow();
    expect(() =>
      parseOfflineSelectionReceipt(
        wire({ ...receipt, source_pin: { ...receipt.source_pin, custody_revision: nextRevision } }),
        pending,
      ),
    ).toThrow();
  });
});
