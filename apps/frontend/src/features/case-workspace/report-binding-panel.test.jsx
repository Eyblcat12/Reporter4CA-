import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReportBindingPanel } from './ReportBindingPanel.jsx';

afterEach(cleanup);
const pin = {
  report_context_id: 'context-1',
  revision_decimal: '1',
  context_digest: 'context-digest',
  authority_digest: 'authority',
};
const context = {
  ...pin,
  current_revision_decimal: '1',
  assets: [{ asset_id: 'asset-1', type: 'server', hostname: 'host' }],
};
const snapshot = {
  snapshot_id: 'snapshot-1',
  content_digest: 'snapshot-digest',
  content: {
    schema_version: '1.1',
    language: 'vi',
    claims: [{ id: 'claim' }],
    indicators: [{ id: 'ioc' }],
    citations: [{ id: 'citation' }],
    narrative_variants: [],
  },
};
const detail = {
  scope: { customer_id: 'customer-1', case_id: 'case-1' },
  header: {
    proposal_id: 'proposal-1',
    proposal_digest: 'proposal-digest',
    association_decision_id: 'decision-1',
    asset_id: 'asset-1',
    asset_kind: 'server',
    report_context_id: 'context-1',
    context_revision_decimal: '1',
    snapshot_id: 'snapshot-1',
    snapshot_content_digest: 'snapshot-digest',
    recorded_decision: 'accepted',
    recorded_status: 'active',
    relation: 'relevant_to',
  },
  context_digest: 'context-digest',
  context_authority_digest: 'authority',
  asset: { asset_id: 'asset-1', asset_kind: 'server', hostname: 'host', ip: '192.0.2.1' },
};
const pending = {
  case_id: 'case-1',
  customer_id: 'customer-1',
  snapshot_id: 'snapshot-1',
  snapshot_content_digest: 'snapshot-digest',
  report_context_id: 'context-1',
  context_revision_decimal: '1',
  context_digest: 'context-digest',
  context_authority_digest: 'authority',
  report_type: 'full',
};
function setup(extra = {}) {
  const state = {
    auth: 'ready',
    selected: { case_id: 'case-1', customer_id: 'customer-1', state: 'open' },
    sending: false,
    reportTemplates: {
      status: 'ready',
      value: {
        items: [
          { report_type: 'full' },
          { report_type: 'server_only' },
          { report_type: 'client_only' },
        ],
      },
    },
    reportContextDetail: { status: 'ready', value: context },
    reportContexts: { status: 'ready', selected: pin, items: [pin] },
    approvedAnalysisDetail: { status: 'ready', value: snapshot },
    reportAssociationDetail: { status: 'ready', value: detail },
    reportBindingAssociations: [detail],
    reportBindingRecovery: 'ready',
    reportBindingPending: null,
    reportContextRecovery: 'ready',
    reportAssociationRecovery: 'ready',
    ...extra,
  };
  const controller = Object.fromEntries(
    [
      'refreshReportTemplates',
      'refreshStandalonePacks',
      'requestStandaloneExport',
      'loadStandaloneExportHistory',
      'loadStandaloneExportDownload',
      'refreshStandaloneExport',
      'openReportContextRecovery',
      'addReportBindingAssociation',
      'removeReportBindingAssociation',
      'createReportBinding',
      'replayReportBinding',
      'discardReportBinding',
      'recheckReportBindingStorage',
    ].map((name) => [name, vi.fn()]),
  );
  const view = render(<ReportBindingPanel state={state} controller={controller} />);
  return { state, controller, ...view };
}
it('loads a standalone catalog independently and reports the empty case', () => {
  const { controller, state, rerender } = setup({
    standalonePacks: { status: 'idle', value: null },
    reportContextDetail: { status: 'idle' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Load configured Pack' }));
  expect(controller.refreshStandalonePacks).toHaveBeenCalledOnce();
  expect(controller.refreshReportTemplates).not.toHaveBeenCalled();
  rerender(
    <ReportBindingPanel
      controller={controller}
      state={{ ...state, standalonePacks: { status: 'ready', value: { items: [] } } }}
    />,
  );
  expect(screen.getByText('No standalone Pack is configured for this case.')).toBeTruthy();
});

it('shows standalone export controls after acknowledgement and announces completion', () => {
  const artifact = { artifact_id: 'artifact', artifact_size_bytes: 15 };
  const { state, controller, rerender } = setup({
    standalonePacks: { status: 'ready', value: { items: [{ pack_id: 'sample' }] } },
    standaloneArtifact: { status: 'ready', value: artifact },
    standaloneAck: { status: 'idle', value: null },
    standaloneBindingReceipt: { binding_id: 'binding' },
  });
  expect(screen.queryByRole('button', { name: 'Request standalone export' })).toBeNull();
  const acknowledged = {
    ...state,
    standaloneAck: { status: 'ready', value: { acknowledgement_id: 'ack' } },
  };
  rerender(<ReportBindingPanel state={acknowledged} controller={controller} />);
  const request = screen.getByRole('button', { name: 'Request standalone export' });
  expect(request.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Standalone export purpose'), {
    target: { value: 'Incident report' },
  });
  fireEvent.click(request);
  expect(controller.requestStandaloneExport).toHaveBeenCalledWith('Incident report');
  const receipt = { export_id: 'export' };
  const queued = {
    ...acknowledged,
    standaloneExport: { status: 'ready', value: { receipt, detail: null } },
  };
  rerender(<ReportBindingPanel state={queued} controller={controller} />);
  expect(screen.getByText('Standalone export queued.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Check export status' }));
  expect(controller.refreshStandaloneExport).toHaveBeenCalledOnce();
  rerender(
    <ReportBindingPanel
      state={{
        ...queued,
        standaloneExport: {
          status: 'ready',
          value: { receipt, detail: { status: 'completed' } },
        },
      }}
      controller={controller}
    />,
  );
  expect(screen.getByText('Standalone export completed.').getAttribute('role')).toBe('status');
});

it('loads saved standalone history before an approved analysis or DOCX is selected', () => {
  const { controller, rerender, state } = setup({
    approvedAnalysisDetail: { status: 'idle' },
    standaloneExportHistory: { status: 'idle', value: null },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Load standalone export history' }));
  expect(controller.loadStandaloneExportHistory).toHaveBeenCalledOnce();
  const row = {
    export_id: 'export',
    queued_at: '2026-10-20T00:00:00Z',
    status: 'completed',
    audience: 'internal',
  };
  rerender(
    <ReportBindingPanel
      controller={controller}
      state={{
        ...state,
        standaloneExportHistory: {
          status: 'ready',
          value: { items: [row], next_after: row.export_id },
        },
      }}
    />,
  );
  expect(screen.getByRole('list', { name: 'Standalone exports' }).textContent).toContain(
    'Completed',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Older exports' }));
  expect(controller.loadStandaloneExportHistory).toHaveBeenLastCalledWith(true);
});

it('offers a save link only after a completed standalone DOCX is verified', () => {
  const row = {
    export_id: 'export',
    artifact_sha256: 'a'.repeat(64),
    queued_at: '2026-10-20T00:00:00Z',
    completed_at: '2026-10-20T00:01:00Z',
    status: 'completed',
    audience: 'internal',
  };
  const queued = { ...row, export_id: 'queued', status: 'queued', completed_at: null };
  const history = { status: 'ready', value: { items: [row, queued], next_after: null } };
  URL.createObjectURL = vi.fn(() => 'blob:standalone-export');
  URL.revokeObjectURL = vi.fn();
  const { controller, rerender, state } = setup({
    approvedAnalysisDetail: { status: 'idle' },
    standaloneExportHistory: history,
    standaloneExportDownload: { status: 'idle', value: null },
  });
  const buttons = screen.getAllByRole('button', { name: 'Download DOCX' });
  expect(buttons).toHaveLength(1);
  fireEvent.click(buttons[0]);
  expect(controller.loadStandaloneExportDownload).toHaveBeenCalledWith('export');
  expect(screen.queryByRole('link', { name: 'Save verified DOCX' })).toBeNull();
  const show = (download) =>
    rerender(
      <ReportBindingPanel
        controller={controller}
        state={{ ...state, standaloneExportHistory: history, standaloneExportDownload: download }}
      />,
    );
  show({ status: 'error', value: { export_id: 'export' }, error: 'Export revoked.' });
  expect(screen.getByRole('alert').textContent).toBe('Export revoked.');
  expect(screen.queryByRole('link', { name: 'Save verified DOCX' })).toBeNull();
  show({
    status: 'ready',
    value: {
      export_id: 'export',
      artifact_sha256: 'b'.repeat(64),
      bytes: new Uint8Array([1]),
      verified: true,
    },
  });
  expect(screen.queryByRole('link', { name: 'Save verified DOCX' })).toBeNull();
  show({
    status: 'ready',
    value: {
      export_id: 'export',
      artifact_sha256: row.artifact_sha256,
      bytes: new Uint8Array([1]),
      verified: true,
    },
  });
  const link = screen.getByRole('link', { name: 'Save verified DOCX' });
  expect(link.getAttribute('href')).toBe('blob:standalone-export');
  expect(link.getAttribute('download')).toBe('standalone-export-export.docx');
});

function choose() {
  fireEvent.change(screen.getByLabelText('Report view'), { target: { value: 'full' } });
  fireEvent.change(screen.getByLabelText('Audience'), { target: { value: 'internal' } });
  fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'vi' } });
}
it('requires explicit choices then creates complete approved selection without report/export claims', () => {
  const { controller } = setup();
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
  expect(
    screen.getByText(/All approved claims, indicators and citations are selected/),
  ).toBeTruthy();
  choose();
  fireEvent.click(screen.getByRole('button', { name: 'Create proposed binding' }));
  expect(controller.createReportBinding).toHaveBeenCalledWith({
    report_type: 'full',
    audience: 'internal',
    language: 'vi',
    variant_omission_reason: '',
  });
});
it('requires an omission reason only for preapproved variants', () => {
  const { controller } = setup({
    approvedAnalysisDetail: {
      status: 'ready',
      value: {
        ...snapshot,
        content: { ...snapshot.content, narrative_variants: [{ variant_id: 'v1' }] },
      },
    },
  });
  choose();
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Variant omission reason'), {
    target: { value: 'Use original detailed content.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create proposed binding' }));
  expect(controller.createReportBinding).toHaveBeenCalledWith(
    expect.objectContaining({ variant_omission_reason: 'Use original detailed content.' }),
  );
});
it('adds guarded current association explicitly and removes by exact proposal ID', () => {
  const { controller } = setup({ reportBindingAssociations: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Add current association' }));
  expect(controller.addReportBindingAssociation).toHaveBeenCalledOnce();
  cleanup();
  const second = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Remove association proposal-1' }));
  expect(second.controller.removeReportBindingAssociation).toHaveBeenCalledWith('proposal-1');
});
it.each(['revoked', 'pending'])(
  'refuses %s decisions and mismatched context selection',
  (status) => {
    setup({
      reportAssociationDetail: {
        status: 'ready',
        value: { ...detail, header: { ...detail.header, recorded_status: status } },
      },
      reportBindingAssociations: [],
    });
    expect(screen.getByRole('button', { name: 'Add current association' }).disabled).toBe(true);
  },
);
it('refuses stale contexts, foreign selected associations and legacy snapshots', () => {
  const { rerender, state, controller } = setup({
    reportContextDetail: { status: 'ready', value: { ...context, current_revision_decimal: '2' } },
  });
  choose();
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
  rerender(
    <ReportBindingPanel
      state={{
        ...state,
        reportContextDetail: { status: 'ready', value: context },
        reportBindingAssociations: [{ ...detail, context_digest: 'foreign' }],
      }}
      controller={controller}
    />,
  );
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
  rerender(
    <ReportBindingPanel
      state={{
        ...state,
        approvedAnalysisDetail: {
          status: 'ready',
          value: { ...snapshot, content: { ...snapshot.content, schema_version: '1.0' } },
        },
      }}
      controller={controller}
    />,
  );
  expect(screen.queryByRole('form', { name: 'Create report binding' })).toBeNull();
  expect(screen.getByText(/legacy snapshot/)).toBeTruthy();
});
it('preserves volatile choices while sending and pending; replays the exact original view', () => {
  const { state, controller, rerender } = setup();
  choose();
  rerender(<ReportBindingPanel state={{ ...state, sending: true }} controller={controller} />);
  expect(screen.getByLabelText('Report view').value).toBe('full');
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
  rerender(
    <ReportBindingPanel
      state={{ ...state, reportBindingPending: pending }}
      controller={controller}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Replay original binding' }));
  expect(controller.replayReportBinding).toHaveBeenCalledWith({
    report_type: 'full',
    audience: 'internal',
    language: 'vi',
    variant_omission_reason: '',
  });
  fireEvent.change(screen.getByLabelText('Report view'), { target: { value: 'server_only' } });
  expect(screen.getByRole('button', { name: 'Replay original binding' }).disabled).toBe(true);
});
it('allows explicit association reconstruction for a matching own pending request', () => {
  const { controller } = setup({ reportBindingPending: pending, reportBindingAssociations: [] });
  expect(screen.getByRole('button', { name: 'Add current association' }).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Add current association' }));
  expect(controller.addReportBindingAssociation).toHaveBeenCalledOnce();
});
it('shows unavailable storage recovery without a selected case and never submits', () => {
  const { controller } = setup({
    selected: null,
    reportBindingRecovery: 'unavailable',
    reportBindingPending: pending,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Recheck binding recovery storage' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard pending binding' }));
  expect(controller.recheckReportBindingStorage).toHaveBeenCalledOnce();
  expect(controller.discardReportBinding).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Replay original binding' }).disabled).toBe(true);
});
it.each([
  { reportContextPending: {} },
  { reportAssociationPending: {} },
  { recovery: 'unavailable' },
  { pending: {} },
])('blocks other mutation recovery lanes %j', (extra) => {
  setup(extra);
  choose();
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
});
it('loads configured catalog explicitly, shows safe errors and proposed-only receipt', () => {
  const { controller } = setup({
    reportTemplates: { status: 'unavailable', value: null, error: 'Catalog unavailable.' },
    reportBindingReceipt: {
      binding_id: 'binding-1',
      binding_digest: 'binding-digest',
      status: 'proposed',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Load configured templates' }));
  expect(controller.refreshReportTemplates).toHaveBeenCalledOnce();
  expect(screen.getByText('Catalog unavailable.')).toBeTruthy();
  expect(screen.getByText('binding-1')).toBeTruthy();
  expect(screen.getByText('binding-digest')).toBeTruthy();
  expect(screen.getByText(/Explicitly open guarded binding content/)).toBeTruthy();
  choose();
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
});

it.each([
  { subjectPending: {} },
  { manualRecovery: 'unknown' },
  { authoringPending: {} },
  { offlineRecovery: 'unavailable' },
  { reviewPending: {} },
])('blocks all other recovery lanes %j', (extra) => {
  setup(extra);
  choose();
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
});
it('requires a selected view actually present in the configured catalog', () => {
  setup({
    reportTemplates: { status: 'ready', value: { items: [{ report_type: 'server_only' }] } },
  });
  choose();
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
});
it('rejects replay pins from another case and keeps recovery actions reachable', () => {
  const { controller } = setup({ reportBindingPending: { ...pending, case_id: 'foreign' } });
  choose();
  expect(screen.getByRole('button', { name: 'Replay original binding' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Add current association' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Recheck binding recovery storage' }));
  expect(controller.recheckReportBindingStorage).toHaveBeenCalledOnce();
});

it('loads exact pending context with no current context selected and refuses foreign scope', () => {
  const { controller, state, rerender } = setup({
    reportBindingPending: pending,
    reportContextDetail: { status: 'idle', value: null },
    reportContexts: { status: 'ready', selected: null, items: [] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Load original binding context' }));
  expect(controller.openReportContextRecovery).toHaveBeenCalledOnce();
  rerender(
    <ReportBindingPanel
      state={{ ...state, selected: { ...state.selected, case_id: 'foreign' } }}
      controller={controller}
    />,
  );
  expect(screen.getByRole('button', { name: 'Load original binding context' }).disabled).toBe(true);
  rerender(
    <ReportBindingPanel
      state={{ ...state, reportBindingRecovery: 'unavailable' }}
      controller={controller}
    />,
  );
  expect(screen.getByRole('button', { name: 'Load original binding context' }).disabled).toBe(true);
});
it('requires an applicable selected asset kind for the chosen scoped report view', () => {
  const { controller } = setup();
  choose();
  fireEvent.change(screen.getByLabelText('Report view'), { target: { value: 'client_only' } });
  expect(screen.getByRole('button', { name: 'Create proposed binding' }).disabled).toBe(true);
  expect(screen.getByText(/at least one accepted active client association/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Report view'), { target: { value: 'server_only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create proposed binding' }));
  expect(controller.createReportBinding).toHaveBeenCalledWith(
    expect.objectContaining({ report_type: 'server_only' }),
  );
});
