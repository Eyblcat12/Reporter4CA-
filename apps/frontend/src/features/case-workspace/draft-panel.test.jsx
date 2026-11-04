import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { DraftPanel } from './DraftPanel.jsx';

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
});
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hostile = '<img src=x onerror=alert(1)><script>hostile()</script>';
const row = {
  draft_id: id(1),
  analysis_unit_id: id(2),
  analysis_revision_decimal: '9223372036854775807',
  draft_digest: 'a'.repeat(64),
  evidence_set_digest: 'b'.repeat(64),
  recorded_state: 'proposed',
  created_at: '2026-11-04T12:34:56.123456Z',
};
const meta = {
  draft_id: row.draft_id,
  analysis_revision_decimal: row.analysis_revision_decimal,
  draft_digest: row.draft_digest,
  evidence_set_digest: row.evidence_set_digest,
  state: 'in_review',
};
const page = (extra = {}) => ({
  items: [row],
  selected: null,
  next_after: null,
  after: null,
  history: [],
  status: 'ready',
  error: '',
  ...extra,
});
const references = { claim_ids: ['claim-1'], citation_ids: ['citation-1'] };
const content = {
  schema_version: '1.0',
  workspace_id: id(3),
  customer_id: id(4),
  case_id: id(5),
  analysis_unit_id: id(2),
  primary_sample_id: id(6),
  subject_kind: 'sample',
  analysis_revision: '9223372036854775807',
  language: 'en',
  scope_explanation: 'Manual static scope only.',
  sample: {
    sha256: 'c'.repeat(64),
    size_bytes: '9007199254740993',
    identity_status: 'user_asserted',
    name: hostile,
  },
  summary: { text: 'Synthetic analyst summary.', ...references },
  methods: [{ id: 'method-1', kind: 'manual', tool: 'Synthetic evidence review', version: '1' }],
  claims: [
    {
      id: 'claim-1',
      text: 'A synthetic URL is present.',
      kind: 'direct_observation',
      confidence: 'high',
      citation_ids: ['citation-1'],
      contradicting_citation_ids: ['citation-2'],
    },
  ],
  indicators: [
    {
      id: 'ioc-1',
      type: 'url',
      value: 'https://hostile.invalid/Path?Key=Value',
      role: 'static_string',
      disposition: 'unconfirmed',
      citation_ids: ['citation-1'],
    },
  ],
  behaviors: { status: 'not_assessed', reason: 'No runtime evidence was collected.', items: [] },
  conclusion: {
    status: 'assessed',
    reason: null,
    text: 'No execution is established.',
    ...references,
  },
  recommendations: {
    status: 'assessed',
    reason: null,
    items: [
      {
        id: 'recommendation-1',
        text: 'Review the exact source.',
        related_claim_ids: ['claim-1'],
        rationale: 'Evidence is limited.',
        priority: 'medium',
        action_status: 'proposed',
      },
    ],
  },
  narrative_variants: [
    {
      variant_id: 'executive-en',
      language: 'en',
      detail_level: 'executive',
      sections: [{ section: 'summary', text: 'A synthetic executive narrative.', ...references }],
      ...references,
    },
  ],
  attack_mappings: [
    {
      id: 'attack-1',
      technique_id: 'T1059.001',
      catalogue_version: 'Synthetic ATT&CK 1',
      confidence: 'low',
      ...references,
    },
  ],
  limitations: ['Synthetic fixture; no sample was executed.'],
  citations: [
    {
      id: 'citation-1',
      evidence_id: id(7),
      workspace_id: id(3),
      customer_id: id(4),
      case_id: id(5),
      subject_sha256: 'c'.repeat(64),
      artifact_sha256: 'd'.repeat(64),
      locator: { kind: 'address', value: '0x401000', address_space: 'rva' },
      rights_policy_ref: { policy_id: 'reviewed-policy', version: '9007199254740993' },
      source_type: 'manual_import',
      source_name: hostile,
      collected_at: '2026-11-03T01:02:03Z',
      observed_at: null,
      availability: 'available',
      asset_id: null,
      attribution: 'Analyst source declaration',
    },
  ],
};
const view = (body = content) => ({
  ...meta,
  content: body,
  author_principal_id: id(8),
  contributor_principal_ids: [id(8), id(9)],
  created_at: row.created_at,
});
function setup(overrides = {}, enclosingForm = false) {
  let state = {
    auth: 'ready',
    selected: { case_id: id(5), state: 'open' },
    sending: false,
    drafts: page(),
    draftDetail: { status: 'idle', mode: null, value: null, error: '' },
    ...overrides,
  };
  const controller = Object.fromEntries(
    [
      'refreshDrafts',
      'nextDrafts',
      'previousDrafts',
      'selectDraft',
      'openDraftContent',
      'closeDraftContent',
      'refreshDraftMetadata',
    ].map((name) => [name, vi.fn()]),
  );
  const submitted = vi.fn((event) => event.preventDefault());
  const element = () =>
    enclosingForm
      ? React.createElement(
          'form',
          { onSubmit: submitted },
          React.createElement(DraftPanel, { controller, state }),
        )
      : React.createElement(DraftPanel, { controller, state });
  const rendered = render(element());
  return {
    ...rendered,
    controller,
    submitted,
    update(next) {
      state = { ...state, ...next };
      rendered.rerender(element());
    },
  };
}

describe('recorded draft discovery and explicit reads', () => {
  it.each(['error', 'unavailable'])(
    'allows Previous after a %s page failure with retained history',
    (status) => {
      const { controller } = setup({
        drafts: page({
          status,
          error: 'Page unavailable',
          history: [null],
          after: id(30),
          items: [],
          selected: null,
        }),
      });
      const pagination = screen.getByRole('navigation', { name: 'Draft pages' });
      const previous = within(pagination).getByRole('button', { name: 'Previous', exact: true });
      expect(previous.disabled).toBe(false);
      fireEvent.click(previous);
      expect(controller.previousDrafts).toHaveBeenCalledTimes(1);
      expect(within(pagination).getByRole('button', { name: 'Next', exact: true }).disabled).toBe(
        true,
      );
    },
  );

  it('is benign without new state and removes detail after authentication ends', () => {
    const { container, update } = setup({ drafts: undefined });
    expect(container.textContent).toBe('');
    update({
      drafts: page({ selected: row }),
      draftDetail: { status: 'ready', mode: 'content', value: view() },
    });
    expect(screen.getByText('Synthetic analyst summary.')).toBeTruthy();
    update({ auth: 'expired' });
    expect(container.textContent).toBe('');
  });

  it('shows every recorded state and historical revision without selecting or fetching content', () => {
    const rows = ['proposed', 'in_review', 'approved', 'rejected', 'superseded'].map(
      (recorded_state, i) => ({
        ...row,
        draft_id: id(10 + i),
        recorded_state,
        analysis_revision_decimal: String(i + 1),
      }),
    );
    const { controller } = setup({ drafts: page({ items: rows }) });
    const table = screen.getByRole('table');
    for (const state of ['proposed', 'in_review', 'approved', 'rejected', 'superseded'])
      expect(within(table).getByText(state)).toBeTruthy();
    expect(within(table).getAllByText(row.analysis_unit_id)).toHaveLength(5);
    expect(screen.getByText(/does not establish source access/)).toBeTruthy();
    expect(controller.selectDraft).not.toHaveBeenCalled();
    expect(controller.openDraftContent).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /approve|submit|export/i })).toBeNull();
  });

  it('selects an actual row for metadata only and opens/closes content through separate actions', () => {
    const { controller, update } = setup();
    const select = screen.getByRole('button', { name: `Inspect draft metadata ${row.draft_id}` });
    select.focus();
    expect(document.activeElement).toBe(select);
    fireEvent.click(select);
    expect(controller.selectDraft).toHaveBeenCalledExactlyOnceWith(row);
    expect(controller.openDraftContent).not.toHaveBeenCalled();
    update({
      drafts: page({ selected: row }),
      draftDetail: { status: 'ready', mode: 'metadata', value: meta },
    });
    const metadata = screen.getByRole('region', { name: 'Guarded draft metadata' });
    expect(metadata.textContent).toContain(row.analysis_revision_decimal);
    expect(metadata.textContent).toContain('in_review');
    expect(screen.queryByRole('region', { name: 'Guarded draft content' })).toBeNull();
    const open = screen.getByRole('button', { name: 'Open draft content' });
    open.focus();
    expect(document.activeElement).toBe(open);
    fireEvent.click(open);
    expect(controller.openDraftContent).toHaveBeenCalledExactlyOnceWith();
    update({ draftDetail: { status: 'ready', mode: 'content', value: view() } });
    fireEvent.click(screen.getByRole('button', { name: 'Close draft content' }));
    expect(controller.closeDraftContent).toHaveBeenCalledExactlyOnceWith();
    update({ draftDetail: { status: 'idle', mode: null, value: null } });
    expect(screen.queryByText('Synthetic analyst summary.')).toBeNull();
    expect(screen.getByRole('region', { name: 'Selected recorded draft' }).textContent).toContain(
      row.draft_id,
    );
  });

  it('shows distinct loading, list error, empty and pagination states with explicit retry', () => {
    const { controller, update } = setup({ drafts: page({ status: 'loading' }) });
    expect(screen.getByRole('status').textContent).toContain('Loading case drafts');
    expect(screen.getByRole('button', { name: 'Refresh drafts' }).disabled).toBe(true);
    update({ drafts: page({ status: 'error', error: 'Draft list unavailable.' }) });
    expect(screen.getByRole('alert').textContent).toContain('Draft list unavailable.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry drafts' }));
    expect(controller.refreshDrafts).toHaveBeenCalledExactlyOnceWith();
    update({ drafts: page({ items: [] }) });
    expect(screen.getByRole('status').textContent).toContain('No recorded drafts');
    update({ drafts: page({ history: [null], next_after: id(55) }) });
    const nav = screen.getByRole('navigation', { name: 'Draft pages' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Previous' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Next' }));
    expect(controller.previousDrafts).toHaveBeenCalledExactlyOnceWith();
    expect(controller.nextDrafts).toHaveBeenCalledExactlyOnceWith();
    expect(controller.openDraftContent).not.toHaveBeenCalled();
  });

  it('keeps exact recorded headers while failed content loses narrative and can be explicitly retried', () => {
    const { controller, update } = setup({
      drafts: page({ selected: row }),
      draftDetail: { status: 'loading', mode: 'metadata', value: null },
    });
    expect(screen.getByRole('status').textContent).toContain('Loading guarded draft metadata');
    update({
      draftDetail: {
        status: 'error',
        mode: 'metadata',
        error: 'Metadata transport failed.',
        value: null,
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Retry draft metadata' }));
    expect(controller.refreshDraftMetadata).toHaveBeenCalledExactlyOnceWith();
    update({ draftDetail: { status: 'ready', mode: 'content', value: view() } });
    update({
      draftDetail: {
        status: 'unavailable',
        mode: 'content',
        error: 'Content unavailable with current source rights.',
        value: view(),
      },
    });
    expect(screen.queryByText('Synthetic analyst summary.')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(
      'Content unavailable with current source rights.',
    );
    const selected = screen.getByRole('region', { name: 'Selected recorded draft' });
    for (const text of [
      row.draft_id,
      row.draft_digest,
      row.evidence_set_digest,
      row.analysis_revision_decimal,
    ])
      expect(selected.textContent).toContain(text);
    fireEvent.click(screen.getByRole('button', { name: 'Retry draft content' }));
    expect(controller.openDraftContent).toHaveBeenCalledExactlyOnceWith();
    expect(screen.queryByText(/benign outcome|no findings/i)).toBeNull();
  });
});

describe('guarded analyst content inspection', () => {
  it('renders every v1 analyst section, references, provenance and exact decimal fields as inert text', () => {
    const { container } = setup({
      drafts: page({ selected: row }),
      draftDetail: { status: 'ready', mode: 'content', value: view() },
    });
    const narrative = screen.getByRole('region', { name: 'Guarded draft content' });
    for (const name of [
      'Draft scope',
      'Summary',
      'Sample identity',
      'Methods',
      'Claims',
      'Indicators',
      'Behaviors',
      'Conclusion',
      'Recommendations',
      'Narrative variants',
      'ATT&CK mappings',
      'Limitations',
      'Provenance citations',
    ])
      expect(within(narrative).getByRole('region', { name, exact: true })).toBeTruthy();
    for (const text of [
      hostile,
      '9007199254740993',
      '9223372036854775807',
      'Manual static scope only.',
      'user_asserted',
      'direct_observation',
      'high',
      'citation-2',
      'https://hostile.invalid/Path?Key=Value',
      'static_string',
      'unconfirmed',
      'not_assessed',
      'No runtime evidence was collected.',
      'No execution is established.',
      'Review the exact source.',
      'Evidence is limited.',
      'A synthetic executive narrative.',
      'T1059.001',
      'Synthetic ATT&CK 1',
      'Synthetic fixture; no sample was executed.',
      '0x401000',
      'rva',
      'reviewed-policy',
      '2026-11-03T01:02:03Z',
      'Analyst source declaration',
    ])
      expect(narrative.textContent).toContain(text);
    expect(within(narrative).getByText('Contradicting citation IDs')).toBeTruthy();
    expect(container.querySelector('a,img,script,iframe')).toBeNull();
    expect(screen.getByRole('region', { name: 'Guarded draft metadata' }).textContent).toContain(
      id(9),
    );
  });

  it('preserves exact v1.1 originals, canonical values and JSON pointers with capsule metadata', () => {
    const capsule = (text) => ({
      version: 'exact-utf8-v1',
      encoding: 'base64',
      data: btoa(unescape(encodeURIComponent(text))),
      byte_length: String(new TextEncoder().encode(text).length),
      sha256: 'e'.repeat(64),
      text,
    });
    const original = ' HTTPS://Example.invalid/e\u0301?x=1\t';
    const canonical = 'https://example.invalid/e%CC%81?x=1';
    const pointer = '/e\u0301/~0source';
    const body = {
      ...content,
      schema_version: '1.1',
      canonicalization_profile: 'analysis-nfc-capsules-v1',
      indicators: [
        {
          id: 'ioc-exact',
          type: 'url',
          original: capsule(original),
          canonical: capsule(canonical),
          normalization_version: 'reporter-observable-exact-v1',
          normalization_kind: 'url',
          normalization_status: 'normalized',
          role: 'static_string',
          disposition: 'unconfirmed',
          citation_ids: ['citation-1'],
          original_citation_ids: ['citation-1'],
        },
      ],
      citations: [
        {
          ...content.citations[0],
          locator: { kind: 'json_pointer_exact', pointer: capsule(pointer) },
        },
      ],
    };
    const { container } = setup({
      drafts: page({ selected: row }),
      draftDetail: { status: 'ready', mode: 'content', value: view(body) },
    });
    expect(screen.getByLabelText('Original exact text').textContent).toBe(original);
    expect(screen.getByLabelText('Canonical exact text').textContent).toBe(canonical);
    expect(screen.getByLabelText('Pointer exact text').textContent).toBe(pointer);
    for (const name of ['Original', 'Canonical', 'Pointer']) {
      const details = screen.getByText(`${name} exact byte metadata`).closest('details');
      fireEvent.click(within(details).getByText(`${name} exact byte metadata`));
      expect(details.textContent).toContain('e'.repeat(64));
      expect(details.textContent).toContain('Base64 bytes');
      expect(details.textContent).toContain('Byte length');
    }
    expect(container.textContent).toContain('Original-value citation IDs');
    expect(container.textContent).toContain('normalized');
    expect(container.querySelector('a')).toBeNull();
  });

  it('makes all large claims, citations and references reachable through bounded explicit chunks', () => {
    const body = {
      ...content,
      claims: Array.from({ length: 11 }, (_, i) => ({
        ...content.claims[0],
        id: `claim-${i + 1}`,
        text: `Claim text ${i + 1}`,
      })),
      citations: Array.from({ length: 11 }, (_, i) => ({
        ...content.citations[0],
        id: `citation-${i + 1}`,
        source_name: `Source ${i + 1}`,
      })),
      summary: {
        text: 'Large reference example',
        claim_ids: Array.from({ length: 11 }, (_, i) => `claim-${i + 1}`),
        citation_ids: ['citation-1'],
      },
    };
    setup({
      drafts: page({ selected: row }),
      draftDetail: { status: 'ready', mode: 'content', value: view(body) },
    });
    const claims = screen.getByRole('region', { name: 'Claims collection' });
    expect(claims.textContent).toContain('11 claims · showing 1–10');
    expect(within(claims).queryByText('Claim text 11')).toBeNull();
    fireEvent.click(within(claims).getByRole('button', { name: 'Next claims' }));
    expect(within(claims).getByText('Claim text 11')).toBeTruthy();
    fireEvent.click(within(claims).getByRole('button', { name: 'Previous claims' }));
    expect(within(claims).getByText('Claim text 1')).toBeTruthy();
    const citations = screen.getByRole('region', { name: 'Provenance citations collection' });
    fireEvent.click(within(citations).getByRole('button', { name: 'Next provenance citations' }));
    expect(within(citations).getByText('Source 11')).toBeTruthy();
    const summary = screen.getByRole('region', { name: 'Summary', exact: true });
    const refs = within(summary).getByRole('region', { name: 'Supporting claim IDs collection' });
    fireEvent.click(within(refs).getByRole('button', { name: 'Next supporting claim ids' }));
    expect(within(refs).getByText('claim-11')).toBeTruthy();
  });

  it('does not display a mismatched response as selected content or carry content to another case', () => {
    const { update } = setup({
      drafts: page({ selected: row }),
      draftDetail: { status: 'ready', mode: 'content', value: { ...view(), draft_id: id(99) } },
    });
    expect(screen.queryByText('Synthetic analyst summary.')).toBeNull();
    update({
      draftDetail: { status: 'ready', mode: 'content', value: view() },
      selected: { case_id: id(99), state: 'open' },
    });
    expect(screen.queryByText('Synthetic analyst summary.')).toBeNull();
  });

  it('retains semantic focusable controls and shared themes without submitting enclosing forms', () => {
    for (const theme of ['light', 'dark']) {
      document.documentElement.dataset.theme = theme;
      const { controller, submitted, container, unmount } = setup(
        {
          drafts: page({ selected: row, next_after: id(99), history: [null] }),
          draftDetail: { status: 'ready', mode: 'metadata', value: meta },
        },
        true,
      );
      for (const name of ['Refresh drafts', 'Next', 'Previous', 'Open draft content']) {
        const button = screen.getByRole('button', { name, exact: true });
        button.focus();
        expect(document.activeElement).toBe(button);
        fireEvent.click(button);
      }
      expect(submitted).not.toHaveBeenCalled();
      expect(controller.openDraftContent).toHaveBeenCalledExactlyOnceWith();
      expect(container.querySelector('.panel')).toBeTruthy();
      expect(
        [...container.querySelectorAll('[style]')].every(
          (node) => !node.style.color && !node.style.background,
        ),
      ).toBe(true);
      unmount();
    }
  });
});
