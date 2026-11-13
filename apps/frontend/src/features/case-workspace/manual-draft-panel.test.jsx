import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManualDraftPanel } from './ManualDraftPanel.jsx';

vi.mock('./draft-authoring-protocol.js', () => ({
  manualDraftFields: (view) => structuredClone(view.fields),
}));

const id = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const hash = 'a'.repeat(64);
const scope = { workspace_id: id(1), customer_id: id(2), case_id: id(3) };
const unit = { analysis_unit_id: id(4), subject_kind: 'sample', primary_sample_id: id(5) };
const source = {
  scope,
  analysis_unit: unit,
  source_pin: { evidence_id: id(6) },
  provenance: { source_name: 'Inert analyst source' },
  media_type: 'text/plain',
  locator_kinds: ['text'],
};
function content() {
  return {
    language: 'en',
    summary: { text: 'Base summary', claim_ids: ['claim-1'], citation_ids: ['citation-1'] },
    claims: [
      {
        id: 'claim-1',
        text: 'Observed quote',
        kind: 'direct_observation',
        confidence: 'unknown',
        citation_ids: ['citation-1'],
        contradicting_citation_ids: [],
      },
    ],
    citations: [
      { id: 'citation-1', evidence_id: id(6), locator: { kind: 'text', value: 'Evidence quote' } },
    ],
    methods: [],
    scope_explanation: 'Manual inspection',
    indicators: [],
    behaviors: { status: 'not_assessed', reason: 'No behavior assessment', items: [] },
    conclusion: {
      status: 'not_assessed',
      reason: 'No conclusion',
      text: null,
      claim_ids: [],
      citation_ids: [],
    },
    recommendations: { status: 'not_assessed', reason: 'No recommendations', items: [] },
    limitations: ['Only one retained source'],
    narrative_variants: [],
    attack_mappings: [],
  };
}
const row = {
  draft_id: id(10),
  analysis_unit_id: unit.analysis_unit_id,
  analysis_revision_decimal: '9223372036854775806',
  draft_digest: hash,
  evidence_set_digest: hash,
};
const base = { ...row, content: { schema_version: '1.1' }, fields: content() };
function setup(patch = {}) {
  const state = {
    auth: 'ready',
    context: { workspace_id: scope.workspace_id },
    session: { principal_id: id(7) },
    selected: { ...scope, state: 'open' },
    subjects: { selectedUnit: unit },
    evidence: { selected: { evidence_id: id(6) } },
    drafts: { status: 'ready', items: [row], selected: row },
    draftDetail: { status: 'ready', mode: 'content', value: base },
    authoringSources: [source],
    authoringSource: { status: 'ready', value: source, error: '' },
    authoringEpoch: 0,
    authoringPending: null,
    authoringRecovery: 'ready',
    authoringReceipt: null,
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
      'loadAuthoringSource',
      'createDraftSave',
      'replayDraftSave',
      'discardDraftSave',
      'recheckAuthoringStorage',
    ].map((name) => [name, vi.fn()]),
  );
  const element = () => <ManualDraftPanel state={state} controller={controller} />;
  const result = render(element());
  return {
    controller,
    state,
    update: (next) => {
      Object.assign(state, next);
      result.rerender(element());
    },
  };
}
const click = (name) => fireEvent.click(screen.getByRole('button', { name, exact: true }));
const change = (label, value) =>
  fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
const check = (label) =>
  fireEvent.click(screen.getByRole('checkbox', { name: label, exact: true }));
const open = (label) =>
  fireEvent.click(screen.getByText(label, { selector: 'summary', exact: true }));
const disabled = (name) => screen.getByRole('button', { name, exact: true }).disabled;
const confirm = 'I confirm this analysis, sources and draft basis.';

function firstDraft() {
  click('Start first manual draft');
  change('Draft language', 'en');
  click('Add citation');
  change('Citation 1 source', id(6));
  change('Citation 1 locator value', 'Evidence quote');
  click('Add claim');
  change('Claim 1 Text', 'Observed quote');
  change('Claim 1 Kind', 'direct_observation');
  change('Claim 1 Confidence', 'unknown');
  change('Claim 1 Supporting citation IDs', 'citation-1');
  change('Summary text', 'Analyst summary');
  change('Summary claim IDs', 'claim-1');
  change('Summary citation IDs', 'citation-1');
  change('Scope explanation', 'Manual inspection');
  for (const name of ['Behaviors', 'Conclusion', 'Recommendations']) {
    change(name + ' status', 'not_assessed');
    change(name + ' non-assessment reason', 'Not assessed from this source');
  }
  open('Limitations');
  click('Add limitation');
  change('Limitation 1 text', 'Only one retained source');
}

afterEach(cleanup);

describe('guided manual draft panel', () => {
  it('renders the signed-in workspace before selecting a case without a saved receipt', () => {
    const { controller } = setup({
      selected: null,
      subjects: { selectedUnit: null },
      evidence: { selected: null },
      drafts: { status: 'idle', items: [], selected: null },
      draftDetail: { status: 'idle', value: null },
      authoringSources: [],
      authoringSource: { status: 'idle', value: null, error: '' },
      authoringReceipt: null,
    });
    expect(screen.getByRole('region', { name: 'Manual analysis draft' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start first manual draft' })).toBeNull();
    expect(controller.createDraftSave).not.toHaveBeenCalled();
  });

  it('explains broken references and duplicate IDs before sending', () => {
    const { controller } = setup();
    firstDraft();
    change('Summary claim IDs', 'claim-missing');
    click('Check manual draft');
    expect(
      screen.getByText('Narrative claims contains duplicate or unknown references.'),
    ).toBeTruthy();
    expect(disabled('Save manual draft')).toBe(true);
    change('Summary claim IDs', 'claim-1');
    click('Add claim');
    change('Claim 2 ID', 'claim-1');
    click('Check manual draft');
    expect(screen.getByText('Claims contains duplicate IDs.')).toBeTruthy();
    expect(controller.createDraftSave).not.toHaveBeenCalled();
  });
  it('creates explicit source-linked content with deterministic row IDs and fresh consent', () => {
    const { controller } = setup();
    firstDraft();
    expect(disabled('Save manual draft')).toBe(true);
    check(confirm);
    expect(disabled('Save manual draft')).toBe(false);
    change('Summary text', 'Revised analyst summary');
    expect(disabled('Save manual draft')).toBe(true);
    check(confirm);
    click('Save manual draft');
    const input = controller.createDraftSave.mock.calls[0][0];
    expect(input).toMatchObject({
      confirmed: true,
      initial_language: 'en',
      changes: {
        summary: {
          text: 'Revised analyst summary',
          claim_ids: ['claim-1'],
          citation_ids: ['citation-1'],
        },
        claims: [
          {
            id: 'claim-1',
            kind: 'direct_observation',
            confidence: 'unknown',
            citation_ids: ['citation-1'],
          },
        ],
        citations: [
          {
            id: 'citation-1',
            evidence_id: id(6),
            locator: { kind: 'text', value: 'Evidence quote' },
          },
        ],
      },
    });
    expect(Object.keys(input.changes)).toHaveLength(13);
    expect(input.changes.citations[0]).not.toHaveProperty('rights_policy_ref');
  });

  it('submits only explicitly changed fields from an exact guarded base', () => {
    const { controller } = setup();
    click('Edit selected draft');
    expect(disabled('Save manual draft')).toBe(true);
    open('Summary');
    check('Change summary');
    change('Summary text', 'Edited summary');
    check(confirm);
    click('Save manual draft');
    expect(controller.createDraftSave).toHaveBeenCalledWith({
      confirmed: true,
      initial_language: null,
      changes: {
        summary: { text: 'Edited summary', claim_ids: ['claim-1'], citation_ids: ['citation-1'] },
      },
    });
  });

  it('retains fields across evidence changes in the same unit and clears them on an epoch change', () => {
    const { update, controller } = setup();
    click('Start first manual draft');
    change('Summary text', 'Private in-progress summary');
    const another = {
      ...source,
      source_pin: { evidence_id: id(8) },
      provenance: { source_name: 'Second source' },
    };
    update({
      evidence: { selected: { evidence_id: id(8) } },
      authoringSource: { status: 'ready', value: another, error: '' },
      authoringSources: [source, another],
    });
    expect(screen.getByDisplayValue('Private in-progress summary')).toBeTruthy();
    expect(screen.getByText('Inert analyst source · ' + id(6))).toBeTruthy();
    expect(screen.getByText('Second source · ' + id(8))).toBeTruthy();
    click('Load selected citation source');
    expect(controller.loadAuthoringSource).toHaveBeenCalledOnce();
    update({
      authoringEpoch: 1,
      authoringSource: { status: 'unavailable', value: null, error: 'Source denied' },
      authoringSources: [],
    });
    expect(screen.queryByDisplayValue('Private in-progress summary')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start first manual draft' })).toBeTruthy();
  });

  it('keeps exact form inputs after an uncertain reply and requires new replay confirmation', () => {
    const { controller, update } = setup();
    firstDraft();
    check(confirm);
    click('Save manual draft');
    const original = controller.createDraftSave.mock.calls[0][0];
    const pending = {
      ...scope,
      analysis_unit_id: unit.analysis_unit_id,
      initial_language: 'en',
      base: { revision: '0', draft_id: null },
      request_id: id(20),
      edited_fields: Object.keys(original.changes),
    };
    update({ authoringPending: pending });
    expect(screen.getByDisplayValue('Analyst summary')).toBeTruthy();
    expect(disabled('Replay original manual draft')).toBe(true);
    check('I confirm replay of the exact original manual draft.');
    click('Replay original manual draft');
    expect(controller.replayDraftSave).toHaveBeenCalledWith(original);
  });

  it('blocks a stale selected draft while preserving the analyst input', () => {
    const { controller, update } = setup();
    click('Edit selected draft');
    open('Summary');
    check('Change summary');
    change('Summary text', 'Private draft edit');
    check(confirm);
    const other = { ...row, draft_id: id(11) };
    update({
      drafts: { status: 'ready', items: [other], selected: other },
      draftDetail: { status: 'ready', mode: 'content', value: { ...base, ...other } },
    });
    expect(disabled('Save manual draft')).toBe(true);
    expect(screen.getByDisplayValue('Private draft edit')).toBeTruthy();
    expect(controller.createDraftSave).not.toHaveBeenCalled();
  });

  it('requires the original pending base before enabling reconstruction', () => {
    const original = {
      draft_id: row.draft_id,
      revision: row.analysis_revision_decimal,
      draft_digest: row.draft_digest,
      evidence_set_digest: row.evidence_set_digest,
    };
    const { controller, update } = setup({
      authoringPending: {
        ...scope,
        analysis_unit_id: unit.analysis_unit_id,
        base: original,
        initial_language: null,
      },
    });
    expect(disabled('Edit selected draft')).toBe(false);
    const other = { ...row, draft_id: id(11) };
    update({
      drafts: { status: 'ready', items: [other], selected: other },
      draftDetail: { status: 'ready', mode: 'content', value: { ...base, ...other } },
    });
    expect(disabled('Edit selected draft')).toBe(true);
    click('Edit selected draft');
    expect(screen.queryByText('Editing draft ' + other.draft_id, { exact: false })).toBeNull();
    expect(controller.replayDraftSave).not.toHaveBeenCalled();
    update({ authoringPending: null });
    expect(disabled('Edit selected draft')).toBe(false);
  });

  it('keeps displayed reference fields aligned when the first collection row is removed', () => {
    const { controller } = setup();
    firstDraft();
    click('Add citation');
    change('Citation 2 source', id(6));
    change('Citation 2 locator value', 'Second quote');
    click('Add claim');
    change('Claim 2 Text', 'Second observation');
    change('Claim 2 Kind', 'direct_observation');
    change('Claim 2 Confidence', 'low');
    change('Claim 2 Supporting citation IDs', 'citation-2');
    change('Claim 1 Supporting citation IDs', 'citation-1, citation-2');
    click('Remove Claim 1');
    expect(screen.getByLabelText('Claim 1 ID').value).toBe('claim-2');
    expect(screen.getByLabelText('Claim 1 Supporting citation IDs').value).toBe('citation-2');
    change('Summary claim IDs', 'claim-2');
    change('Summary citation IDs', 'citation-2');
    check(confirm);
    click('Save manual draft');
    expect(controller.createDraftSave.mock.calls[0][0].changes.claims).toEqual([
      expect.objectContaining({ id: 'claim-2', citation_ids: ['citation-2'] }),
    ]);
  });

  it('preserves existing address locators and hides their editing controls', () => {
    const fields = content();
    fields.citations[0].locator = { kind: 'address', value: '0x1234', address_space: 'rva' };
    setup({ draftDetail: { status: 'ready', mode: 'content', value: { ...base, fields } } });
    click('Edit selected draft');
    open('Citations');
    check('Change citations');
    expect(screen.getByText('Preserved address locator 0x1234 (rva).')).toBeTruthy();
    expect(screen.getByLabelText('Citation 1 ID').disabled).toBe(true);
    expect(screen.queryByLabelText('Citation 1 locator kind')).toBeNull();
  });

  it('permits an unrelated summary edit with a valid empty JSON root pointer', () => {
    const fields = content();
    fields.citations[0].locator = { kind: 'json_pointer_exact', value: '' };
    const { controller } = setup({
      draftDetail: { status: 'ready', mode: 'content', value: { ...base, fields } },
    });
    click('Edit selected draft');
    open('Summary');
    check('Change summary');
    change('Summary text', 'Root-cited summary edit');
    check(confirm);
    expect(disabled('Save manual draft')).toBe(false);
    click('Save manual draft');
    expect(controller.createDraftSave.mock.calls[0][0].changes).toEqual({
      summary: {
        text: 'Root-cited summary edit',
        claim_ids: ['claim-1'],
        citation_ids: ['citation-1'],
      },
    });
  });

  it('supports editing legacy IOC originals across the full version 1.0 text range', () => {
    const fields = content();
    fields.indicators = [
      {
        id: 'indicator-1',
        type: 'filename',
        normalization_kind: 'filename',
        original: 'a'.repeat(5000),
        role: 'artifact',
        disposition: 'unconfirmed',
        citation_ids: ['citation-1'],
        original_citation_ids: [],
      },
    ];
    const { controller } = setup({
      draftDetail: {
        status: 'ready',
        mode: 'content',
        value: {
          ...base,
          content: { schema_version: '1.0' },
          fields,
        },
      },
    });
    click('Edit selected draft');
    open('Indicators');
    check('Change indicators');
    const original = screen.getByLabelText('Indicator 1 original value');
    expect(original.value).toHaveLength(5000);
    expect(original.maxLength).toBeGreaterThanOrEqual(8000);
    change('Indicator 1 original value', 'b'.repeat(8000));
    check(confirm);
    click('Save manual draft');
    expect(controller.createDraftSave.mock.calls[0][0].changes.indicators[0].original).toHaveLength(
      8000,
    );
  });

  it('offers new legacy JSON pointers only for a source with exact JSON eligibility', () => {
    const fields = content();
    fields.citations[0].locator = { kind: 'json_pointer', value: '' };
    setup({
      authoringSources: [{ ...source, media_type: 'application/json', locator_kinds: ['text'] }],
      draftDetail: {
        status: 'ready',
        mode: 'content',
        value: {
          ...base,
          content: { schema_version: '1.0' },
          fields,
        },
      },
    });
    click('Edit selected draft');
    open('Citations');
    check('Change citations');
    expect(
      [...screen.getByLabelText('Citation 1 locator kind').options].map((option) => option.value),
    ).toContain('json_pointer');
    click('Add citation');
    change('Citation 2 source', id(6));
    expect(
      [...screen.getByLabelText('Citation 2 locator kind').options].map((option) => option.value),
    ).not.toContain('json_pointer');
  });

  it.each(['manualPending', 'reviewPending', 'offlinePending'])(
    'blocks authoring while %s exists',
    (name) => {
      setup({ [name]: { request_id: id(30) } });
      expect(disabled('Start first manual draft')).toBe(true);
    },
  );
});
