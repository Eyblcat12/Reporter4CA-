import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfflineVtPanel } from './OfflineVtPanel.jsx';

const hash = 'a'.repeat(64);
const id = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const scope = { workspace_id: id(1), case_id: id(2), customer_id: id(3) };
const unit = {
  subject_kind: 'sample',
  analysis_unit_id: id(4),
  primary_sample_id: id(5),
  primary_sample: { sample_id: id(5), sha256: hash },
};
const evidence = {
  evidence_id: id(6),
  capture_id: id(7),
  artifact_sha256: hash,
  envelope_digest: hash,
  custody_revision_decimal: '1',
  deletion_epoch_decimal: '0',
  subject_sha256: hash,
  source_type: 'manual_import',
  manual_origin: 'provider_export',
  media_type: 'application/json',
  recorded_availability: 'available',
};
const inspection = {
  source_binding: {
    scope,
    analysis_unit_id: unit.analysis_unit_id,
    evidence_id: evidence.evidence_id,
    capture_id: evidence.capture_id,
    artifact_sha256: evidence.artifact_sha256,
    envelope_digest: evidence.envelope_digest,
    custody_revision: evidence.custody_revision_decimal,
  },
  source_pin: { capture_id: evidence.capture_id, preview_digest: hash },
  preview: {
    preview_digest: hash,
    expected_subject_match: 'match',
    reported_subject_sha256: hash,
    completeness: { status: 'unknown' },
    provider_assessments: [],
    warnings: [],
    typed_observations: Array.from({ length: 21 }, (_, index) => ({
      json_pointer: '/data/attributes/names/' + index,
      value: { kind: 'filename', status: 'normalized', original_value: 'sample-' + index },
    })),
  },
};
const draftRow = {
  draft_id: id(10),
  analysis_unit_id: unit.analysis_unit_id,
  analysis_revision_decimal: '9223372036854775806',
  draft_digest: hash,
  evidence_set_digest: hash,
};
const detail = { ...draftRow, content: { schema_version: '1.1' } };

function setup(patch = {}) {
  const state = {
    auth: 'ready',
    context: { workspace_id: scope.workspace_id },
    session: { principal_id: id(8) },
    selected: { ...scope, state: 'open' },
    subjects: { selectedUnit: unit },
    evidence: { selected: evidence },
    drafts: { status: 'ready', items: [draftRow], selected: draftRow },
    draftDetail: { status: 'ready', mode: 'content', value: detail },
    offlinePreview: { status: 'ready', value: inspection, error: '' },
    offlinePending: null,
    sending: false,
    recovery: 'ready',
    subjectRecovery: 'ready',
    manualRecovery: 'ready',
    reviewRecovery: 'ready',
    offlineRecovery: 'ready',
    ...patch,
  };
  const controller = Object.fromEntries(
    [
      'loadOfflinePreview',
      'createOfflineSelection',
      'replayOfflineSelection',
      'recheckOfflineStorage',
      'discardOfflineSelection',
    ].map((method) => [method, vi.fn()]),
  );
  const element = (extra) => (
    <OfflineVtPanel controller={controller} state={{ ...state, ...extra }} />
  );
  const result = render(element());
  return {
    controller,
    update: (extra) => result.rerender(element(extra)),
  };
}
const change = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const check = (name) => fireEvent.click(screen.getByRole('checkbox', { name }));
const disabled = (name) => screen.getByRole('button', { name }).disabled;

afterEach(cleanup);

describe('offline draft authoring', () => {
  it('keeps the original occurrence index on later pages and requires an explicit nonneutral assessment', () => {
    const { controller } = setup();
    click('Next occurrences');
    check('Select occurrence 21 (filename)');
    change('Draft basis', 'initial');
    change('Draft language', 'vi');
    expect(disabled('Save proposed draft')).toBe(true);
    change('Occurrence 21 role', 'c2');
    change('Occurrence 21 disposition', 'unconfirmed');
    expect(disabled('Save proposed draft')).toBe(true);
    change('Occurrence 21 assessment kind', 'hypothesis');
    change('Occurrence 21 confidence', 'low');
    change('Occurrence 21 assessment', 'Needs independent corroboration');
    check('I confirm these occurrences, assessments and draft basis.');
    click('Save proposed draft');
    expect(controller.createOfflineSelection).toHaveBeenCalledWith({
      confirmed: true,
      initial_language: 'vi',
      selected: [
        {
          observation_index: 20,
          role: 'c2',
          disposition: 'unconfirmed',
          human_assessment: {
            kind: 'hypothesis',
            confidence: 'low',
            text: 'Needs independent corroboration',
          },
        },
      ],
    });
  });

  it('invalidates append consent when the guarded base changes', () => {
    const { controller, update } = setup();
    check('Select occurrence 1 (filename)');
    change('Occurrence 1 role', 'artifact');
    change('Occurrence 1 disposition', 'unconfirmed');
    change('Draft basis', 'append');
    check('I confirm these occurrences, assessments and draft basis.');
    expect(disabled('Save proposed draft')).toBe(false);
    const next = { ...draftRow, draft_id: id(11), analysis_revision_decimal: '1' };
    update({
      drafts: { status: 'ready', items: [next], selected: next },
      draftDetail: { status: 'ready', mode: 'content', value: { ...detail, ...next } },
    });
    expect(disabled('Save proposed draft')).toBe(true);
    expect(controller.createOfflineSelection).not.toHaveBeenCalled();
    check('I confirm these occurrences, assessments and draft basis.');
    click('Save proposed draft');
    expect(controller.createOfflineSelection).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmed: true,
        initial_language: null,
      }),
    );
  });

  it('requires reconstruction and fresh consent for the original preview and hides stale source content', () => {
    const pending = {
      ...scope,
      analysis_unit_id: unit.analysis_unit_id,
      evidence_id: evidence.evidence_id,
      request_id: id(9),
      base: { revision: '0' },
      initial_language: 'en',
      selected_count: 1,
      source_pin: inspection.source_pin,
    };
    const { controller, update } = setup({ offlinePending: pending });
    expect(disabled('Replay original offline selection')).toBe(true);
    check('Select occurrence 2 (filename)');
    change('Occurrence 2 role', 'artifact');
    change('Occurrence 2 disposition', 'unconfirmed');
    check('I confirm replay of the exact original offline selection.');
    update({ evidence: { selected: { ...evidence, custody_revision_decimal: '2' } } });
    expect(screen.queryByText('sample-1')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Replay original offline selection' })).toBeNull();
    update({});
    expect(disabled('Replay original offline selection')).toBe(true);
    check('Select occurrence 2 (filename)');
    change('Occurrence 2 role', 'artifact');
    change('Occurrence 2 disposition', 'unconfirmed');
    check('I confirm replay of the exact original offline selection.');
    click('Replay original offline selection');
    expect(controller.replayOfflineSelection).toHaveBeenCalledWith({
      confirmed: true,
      initial_language: 'en',
      selected: [
        {
          observation_index: 1,
          role: 'artifact',
          disposition: 'unconfirmed',
          human_assessment: null,
        },
      ],
    });
  });

  it.each(['verified save', 'verified save with receipt hidden', 'access refusal'])(
    'clears analyst inputs after %s',
    (event) => {
      const { update } = setup();
      check('Select occurrence 1 (filename)');
      change('Occurrence 1 role', 'c2');
      change('Occurrence 1 disposition', 'suspicious');
      change('Occurrence 1 assessment kind', 'hypothesis');
      change('Occurrence 1 confidence', 'low');
      change('Occurrence 1 assessment', 'Private draft assessment');
      if (event.startsWith('verified save')) {
        update({
          offlinePreview: { status: 'idle', value: null, error: '' },
          offlineReceipt:
            event === 'verified save' ? { case_id: scope.case_id, draft: detail } : null,
        });
      } else {
        update({
          offlinePreview: { status: 'unavailable', value: null, error: 'Source unavailable' },
        });
      }
      update({});
      expect(screen.getByRole('checkbox', { name: 'Select occurrence 1 (filename)' }).checked).toBe(
        false,
      );
      expect(screen.queryByDisplayValue('Private draft assessment')).toBeNull();
    },
  );

  it('shows provider assessment records as inert context with their own pages', () => {
    const inert = '<a href="https://example.invalid">provider result</a>';
    const assessments = Array.from({ length: 21 }, (_, index) => ({
      engine_key: 'Engine ' + index,
      category: 'suspicious',
      result: index === 20 ? inert : null,
      json_pointer: '/data/attributes/last_analysis_results/engine-' + index,
    }));
    setup({
      offlinePreview: {
        status: 'ready',
        error: '',
        value: {
          ...inspection,
          preview: { ...inspection.preview, provider_assessments: assessments },
        },
      },
    });
    fireEvent.click(screen.getByText('Provider context and validation warnings'));
    expect(screen.queryByText(inert)).toBeNull();
    click('Next assessments');
    expect(screen.getByText(inert)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'provider result' })).toBeNull();
    expect(screen.getAllByRole('checkbox', { name: /^Select occurrence / })).toHaveLength(20);
  });
});
