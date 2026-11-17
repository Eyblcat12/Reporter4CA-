import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ReportAssociationPanel } from './ReportAssociationPanel.jsx';

afterEach(cleanup);
const contextRow = {
  report_context_id: 'context-1',
  revision_decimal: '1',
  context_digest: 'context-digest',
  authority_digest: 'authority',
};
const context = {
  ...contextRow,
  current_revision_decimal: '1',
  assets: [
    { asset_id: 'asset-1', type: 'server', hostname: 'host' },
    { asset_id: 'asset-2', type: 'client', hostname: 'client' },
  ],
};
const snapshot = {
  snapshot_id: 'snapshot-1',
  content_digest: 'snapshot-digest',
  content: {
    citations: [
      { id: 'citation-1', asset_id: 'asset-1', source_type: 'manual_import' },
      { id: 'citation-2', asset_id: 'asset-2', source_type: 'manual_import' },
      { id: 'citation-3', asset_id: 'asset-1', source_type: 'provider_lookup' },
    ],
  },
};
const row = {
  proposal_id: 'proposal-1',
  report_context_id: 'context-1',
  asset_kind: 'server',
  proposal_digest: 'proposal-digest',
  citation_set_digest: 'citations-digest',
  context_revision_decimal: '1',
  snapshot_id: 'snapshot-1',
  snapshot_content_digest: 'snapshot-digest',
  asset_id: 'asset-1',
  relation: 'relevant_to',
  recorded_decision: 'pending',
  recorded_status: 'pending',
};
const detail = {
  header: row,
  asset: {
    asset_id: 'asset-1',
    asset_kind: 'server',
    hostname: 'historical-host',
    ip: '',
    os: 'Linux',
  },
  context_digest: 'context-digest',
  context_authority_digest: 'authority',
  supporting_citation_ids: ['citation-1'],
};
const page = (extra = {}) => ({
  items: [row],
  selected: null,
  status: 'ready',
  history: [],
  next_after: null,
  error: '',
  ...extra,
});
function setup(extra = {}) {
  const state = {
    auth: 'ready',
    selected: { case_id: 'case-1', customer_id: 'customer-1', state: 'open' },
    sending: false,
    approvedAnalysisDetail: { status: 'ready', value: snapshot },
    reportContexts: { selected: contextRow, items: [contextRow], status: 'ready' },
    reportContextDetail: { status: 'ready', value: context },
    reportContextRecovery: 'ready',
    reportAssociationRecovery: 'ready',
    reportAssociationPending: null,
    reportAssociationReceipt: null,
    reportAssociations: page(),
    reportAssociationDetail: { status: 'idle', value: null },
    ...extra,
  };
  const names = [
    'refreshReportAssociations',
    'nextReportAssociations',
    'previousReportAssociations',
    'openReportAssociation',
    'closeReportAssociation',
    'openReportAssociationRecovery',
    'replayReportAssociation',
    'discardReportAssociation',
    'recheckReportAssociationStorage',
    'proposeReportAssociation',
    'decideReportAssociation',
  ];
  const controller = Object.fromEntries(names.map((name) => [name, vi.fn()]));
  return {
    state,
    controller,
    ...render(<ReportAssociationPanel state={state} controller={controller} />),
  };
}
function chooseProposal() {
  fireEvent.change(screen.getByLabelText('Asset'), { target: { value: 'asset-1' } });
  fireEvent.change(screen.getByLabelText('Relation'), { target: { value: 'discovered_on' } });
}
it('requires explicit asset and eligible citations for strong relations', () => {
  const { controller } = setup();
  chooseProposal();
  const first = screen.getByRole('checkbox', { name: /Citation citation-1/ });
  const other = screen.getByRole('checkbox', { name: /Citation citation-2/ });
  const provider = screen.getByRole('checkbox', { name: /Citation citation-3/ });
  expect(first.disabled).toBe(false);
  expect(other.disabled).toBe(true);
  expect(provider.disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Propose association' }).disabled).toBe(true);
  fireEvent.click(first);
  fireEvent.click(screen.getByRole('button', { name: 'Propose association' }));
  expect(controller.proposeReportAssociation).toHaveBeenCalledWith({
    asset_id: 'asset-1',
    relation: 'discovered_on',
    supporting_citation_ids: ['citation-1'],
  });
  fireEvent.change(screen.getByLabelText('Asset'), { target: { value: 'asset-2' } });
  expect(first.checked).toBe(false);
});
it('requires exact current context and never proposes from stale selection', () => {
  setup({
    reportContexts: {
      status: 'ready',
      items: [{ ...contextRow, revision_decimal: '2' }],
      selected: contextRow,
    },
  });
  expect(screen.queryByRole('form', { name: 'Propose asset association' })).toBeNull();
  expect(screen.getByText(/Open an owned current context/)).toBeTruthy();
});
it('filters pages by exact snapshot and opens only explicitly', () => {
  const other = { ...row, proposal_id: 'other', snapshot_content_digest: 'wrong' };
  const { controller } = setup({
    reportAssociations: page({ items: [row, other], history: ['before'], next_after: 'next' }),
  });
  expect(screen.queryByText('other')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open proposal proposal-1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
  expect(controller.openReportAssociation).toHaveBeenCalledWith(row);
  expect(controller.nextReportAssociations).toHaveBeenCalledOnce();
  expect(controller.previousReportAssociations).toHaveBeenCalledOnce();
});
it('permits independent reviewer decision from guarded proposal without owner context', () => {
  const { controller } = setup({
    reportContexts: { status: 'ready', selected: null, items: [] },
    reportContextDetail: { status: 'idle', value: null },
    reportAssociations: page({ selected: row }),
    reportAssociationDetail: { status: 'ready', value: detail },
  });
  const panel = screen.getByRole('region', { name: 'Selected association proposal' });
  expect(within(panel).getByText('historical-host')).toBeTruthy();
  expect(within(panel).getByText('citation-1')).toBeTruthy();
  expect(within(panel).getByText('Relevant to')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Decision'), { target: { value: 'rejected' } });
  fireEvent.change(screen.getByLabelText('Audience'), { target: { value: 'internal' } });
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Insufficient evidence' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit decision' }));
  expect(controller.decideReportAssociation).toHaveBeenCalledWith({
    decision: 'rejected',
    audience: 'internal',
    reason: 'Insufficient evidence',
  });
});
it('retains proposal choices through pending and replays only explicitly', () => {
  const { state, controller, rerender } = setup();
  chooseProposal();
  fireEvent.click(screen.getByRole('checkbox', { name: /Citation citation-1/ }));
  rerender(<ReportAssociationPanel state={{ ...state, sending: true }} controller={controller} />);
  expect(screen.getByLabelText('Asset').value).toBe('asset-1');
  const pending = {
    operation: 'propose',
    case_id: 'case-1',
    customer_id: 'customer-1',
    snapshot_id: 'snapshot-1',
    snapshot_content_digest: 'snapshot-digest',
    report_context_id: 'context-1',
    context_revision_decimal: '1',
    context_digest: 'context-digest',
    context_authority_digest: 'authority',
  };
  rerender(
    <ReportAssociationPanel
      state={{ ...state, reportAssociationPending: pending }}
      controller={controller}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Replay original proposal' }));
  expect(controller.replayReportAssociation).toHaveBeenCalledWith({
    asset_id: 'asset-1',
    relation: 'discovered_on',
    supporting_citation_ids: ['citation-1'],
  });
});
it('blocks mutation on context recovery and allows storage recheck without snapshot', () => {
  const { controller, state, rerender } = setup({ reportContextPending: { operation: 'save' } });
  chooseProposal();
  expect(screen.getByRole('button', { name: 'Propose association' }).disabled).toBe(true);
  rerender(
    <ReportAssociationPanel
      controller={controller}
      state={{
        ...state,
        approvedAnalysisDetail: { status: 'idle' },
        reportAssociationRecovery: 'unavailable',
      }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Recheck association storage' }));
  expect(controller.recheckReportAssociationStorage).toHaveBeenCalledOnce();
});
it('suppresses mismatched guarded detail and supports recovery for decided proposal', () => {
  const wrong = { ...detail, header: { ...row, proposal_digest: 'wrong' } };
  const { state, controller, rerender } = setup({
    reportAssociations: page({ selected: row }),
    reportAssociationDetail: { status: 'ready', value: wrong },
  });
  expect(screen.queryByRole('form', { name: 'Review asset association' })).toBeNull();
  const pending = {
    operation: 'decision',
    case_id: 'case-1',
    customer_id: 'customer-1',
    snapshot_id: 'snapshot-1',
    snapshot_content_digest: 'snapshot-digest',
    proposal_id: row.proposal_id,
    proposal_digest: row.proposal_digest,
    citation_set_digest: row.citation_set_digest,
    report_context_id: 'context-1',
    context_revision_decimal: '1',
    asset_kind: 'server',
    context_digest: 'context-digest',
    context_authority_digest: 'authority',
  };
  const decided = {
    ...detail,
    header: { ...row, recorded_decision: 'accepted', recorded_status: 'active' },
  };
  rerender(
    <ReportAssociationPanel
      controller={controller}
      state={{
        ...state,
        reportAssociationPending: pending,
        reportAssociations: page({ items: [], selected: null }),
        reportAssociationDetail: { status: 'ready', value: decided },
      }}
    />,
  );
  expect(
    within(screen.getByRole('region', { name: 'Selected association proposal' })).getByText(
      'Relevant to',
    ),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Decision'), { target: { value: 'accepted' } });
  fireEvent.change(screen.getByLabelText('Audience'), { target: { value: 'customer' } });
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Reviewed source' } });
  fireEvent.click(screen.getByRole('button', { name: 'Replay original decision' }));
  expect(controller.replayReportAssociation).toHaveBeenCalledWith({
    decision: 'accepted',
    audience: 'customer',
    reason: 'Reviewed source',
  });
});

it('does not allow replay under a different approved snapshot', () => {
  const pending = {
    operation: 'propose',
    case_id: 'case-1',
    customer_id: 'customer-1',
    snapshot_id: 'other',
    snapshot_content_digest: 'snapshot-digest',
    report_context_id: 'context-1',
    context_revision_decimal: '1',
    context_digest: 'context-digest',
    context_authority_digest: 'authority',
  };
  setup({ reportAssociationPending: pending });
  expect(screen.getByRole('button', { name: 'Load original association' }).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Replay original proposal' })).toBeNull();
});

it('hides replay when browsing another proposal or context', () => {
  const pending = {
    operation: 'decision',
    case_id: 'case-1',
    customer_id: 'customer-1',
    snapshot_id: 'snapshot-1',
    snapshot_content_digest: 'snapshot-digest',
    proposal_id: 'original',
    proposal_digest: 'original-digest',
    citation_set_digest: 'original-citations',
    report_context_id: 'context-1',
    context_revision_decimal: '1',
    asset_kind: 'server',
    context_digest: 'context-digest',
    context_authority_digest: 'authority',
  };
  const { state, controller, rerender } = setup({
    reportAssociations: page({ selected: row }),
    reportAssociationDetail: { status: 'ready', value: detail },
    reportAssociationPending: pending,
  });
  expect(screen.getByRole('region', { name: 'Selected association proposal' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Replay original decision' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Load original association' })).toBeTruthy();
  const pendingProposal = { ...pending, operation: 'propose', report_context_id: 'other-context' };
  rerender(
    <ReportAssociationPanel
      state={{ ...state, reportAssociationPending: pendingProposal }}
      controller={controller}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Replay original proposal' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Load original association' })).toBeTruthy();
});
