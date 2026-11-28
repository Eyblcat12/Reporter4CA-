import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ReportExportPanel } from './ReportExportPanel.jsx';
const metadata = {
  scope: { case_id: 'case', customer_id: 'customer' },
  artifact_id: 'artifact',
  revision_decimal: '1',
  artifact_sha256: 'sha',
  artifact_size_bytes: 3,
  binding_id: 'binding',
  binding_digest: 'bd',
  report_context_id: 'context',
  context_revision_decimal: '1',
  inventory_context_digest: 'inventory',
  authority_digest: 'authority',
  snapshot_id: 'snapshot',
  snapshot_content_digest: 'sd',
  report_type: 'full',
  manifest_digest: 'manifest',
  render_request_digest: 'render',
  projection_digest: 'projection',
  template_identity: { template_key: 'template' },
  candidate_only: true,
  release_certified: false,
  status: 'available',
  integrity_outcome: 'verified',
};
const ack = { ...metadata, acknowledgement_id: 'ack', artifact_revision_decimal: '1' };
const row = {
  export_id: 'export',
  artifact_id: 'artifact',
  artifact_sha256: 'sha',
  report_type: 'full',
  status: 'ready',
  state_revision_decimal: '1',
};
const detail = {
  ...row,
  grant_status: 'active',
  observed_at: '2027-01-01T00:00:00Z',
  attempt_no: 1,
  max_attempts: 3,
};
const pending = {
  case_id: 'case',
  customer_id: 'customer',
  snapshot_id: 'snapshot',
  snapshot_content_digest: 'sd',
  retry_of_export_id: null,
  artifact_id: 'artifact',
  artifact_revision_decimal: '1',
  artifact_sha256: 'sha',
  artifact_size_bytes_decimal: '3',
  binding_id: 'binding',
  binding_digest: 'bd',
  report_context_id: 'context',
  context_revision_decimal: '1',
  inventory_context_digest: 'inventory',
  authority_digest: 'authority',
  report_type: 'full',
  language: 'vi',
  acknowledgement_id: 'ack',
};
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:export');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function setup(extra = {}) {
  const state = {
    auth: 'ready',
    session: { principal_id: 'human' },
    context: { workspace_id: 'workspace' },
    selected: { case_id: 'case', customer_id: 'customer', state: 'open' },
    sending: false,
    approvedAnalysisDetail: {
      status: 'ready',
      value: { snapshot_id: 'snapshot', content_digest: 'sd' },
    },
    reportBindingDetail: {
      status: 'ready',
      value: {
        header: {
          binding_id: 'binding',
          binding_digest: 'bd',
          snapshot_id: 'snapshot',
          content_digest: 'sd',
          schema_version: '1.1',
          binding_contract_version: 'integrated-exact-binding-v2',
        },
        binding: {
          report_context_id: 'context',
          report_context_revision: '1',
          inventory_context_digest: 'inventory',
          authority_digest: 'authority',
          report_type: 'full',
          language: 'vi',
          template_identity: metadata.template_identity,
        },
      },
    },
    reportCandidateMetadata: { status: 'ready', value: metadata },
    reportCandidateAcknowledgement: ack,
    reportExportRecovery: 'ready',
    reportExports: {
      status: 'ready',
      items: [row],
      selected: row,
      history: ['old'],
      next_cursor: 'next',
      has_more: true,
    },
    reportExportDetail: { status: 'ready', value: detail },
    reportExportDownload: { status: 'idle', value: null },
    ...extra,
  };
  const controller = Object.fromEntries(
    [
      'requestReportExport',
      'refreshReportExports',
      'nextReportExports',
      'previousReportExports',
      'openReportExport',
      'closeReportExport',
      'refreshReportExportStatus',
      'loadReportExportDownload',
      'recheckReportExportStorage',
      'discardReportExport',
      'replayReportExport',
      'openReportExportRecovery',
    ].map((n) => [n, vi.fn()]),
  );
  return {
    state,
    controller,
    ...render(<ReportExportPanel state={state} controller={controller} />),
  };
}
function choose(form = screen.getByRole('form', { name: 'Request report export' })) {
  fireEvent.change(within(form).getByLabelText('Export audience'), {
    target: { value: 'internal' },
  });
  fireEvent.change(within(form).getByLabelText('Export purpose'), {
    target: { value: 'Customer incident report' },
  });
}
it('admits only explicit audience and purpose after exact ACK without automatic export', () => {
  const { controller } = setup();
  expect(controller.requestReportExport).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Request report export' }).disabled).toBe(true);
  choose();
  fireEvent.click(screen.getByRole('button', { name: 'Request report export' }));
  expect(controller.requestReportExport).toHaveBeenCalledWith({
    audience: 'internal',
    purpose: 'Customer incident report',
    retry_of_export_id: null,
  });
});
it.each([
  'artifact_sha256',
  'binding_digest',
  'authority_digest',
  'projection_digest',
  'artifact_revision_decimal',
])('refuses mismatched ACK %s', (field) => {
  setup({ reportCandidateAcknowledgement: { ...ack, [field]: 'other' } });
  choose();
  expect(screen.getByRole('button', { name: 'Request report export' }).disabled).toBe(true);
});
it('shows case-owned history without filtering on snapshot and opens/pages only explicitly', () => {
  const { controller } = setup({ approvedAnalysisDetail: { status: 'idle', value: null } });
  expect(screen.getByRole('rowheader', { name: 'export' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open export export' }));
  expect(controller.openReportExport).toHaveBeenCalledWith(row);
  for (const [label, method] of [
    ['Refresh export history', 'refreshReportExports'],
    ['Next exports', 'nextReportExports'],
    ['Previous exports', 'previousReportExports'],
    ['Refresh selected export status', 'refreshReportExportStatus'],
  ]) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(controller[method]).toHaveBeenCalledOnce();
  }
});
it.each([
  'queued',
  'transferring',
  'receipt_pending',
  'restricted',
  'blocked',
  'failed',
  'cancelled',
  'expired',
])('does not invent ready bytes for %s status', (status) => {
  setup({ reportExportDetail: { status: 'ready', value: { ...detail, status } } });
  expect(screen.getByRole('button', { name: 'Load exported DOCX' }).disabled).toBe(true);
  expect(screen.queryByRole('link')).toBeNull();
});
it.each(['expired', 'revoked'])(
  'ready export with historical %s grant permits explicit current-authorized loading',
  (grant_status) => {
    const { controller } = setup({
      reportExportDetail: { status: 'ready', value: { ...detail, grant_status } },
      reportExportDownload: {
        status: 'ready',
        value: {
          bytes: new Uint8Array([1, 2, 3]),
          verified: true,
          export_id: 'export',
          state_revision_decimal: '1',
          artifact_sha256: 'sha',
        },
      },
    });
    expect(controller.loadReportExportDownload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Load exported DOCX' }).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Load exported DOCX' }));
    expect(controller.loadReportExportDownload).toHaveBeenCalledOnce();
    expect(screen.getByRole('link', { name: 'Download exported DOCX' })).toBeTruthy();
    expect(screen.getByText(/checks your current download rights again/)).toBeTruthy();
  },
);
it('removes verified bytes when refreshed export becomes restricted or selected scope changes', () => {
  const download = {
    status: 'ready',
    value: {
      bytes: new Uint8Array([1, 2, 3]),
      verified: true,
      export_id: 'export',
      state_revision_decimal: '1',
      artifact_sha256: 'sha',
    },
  };
  const { state, controller, rerender } = setup({ reportExportDownload: download });
  expect(screen.getByRole('link')).toBeTruthy();
  rerender(
    <ReportExportPanel
      state={{
        ...state,
        reportExportDetail: {
          status: 'ready',
          value: { ...detail, status: 'restricted', state_revision_decimal: '2' },
        },
      }}
      controller={controller}
    />,
  );
  expect(screen.queryByRole('link')).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:export');
  expect(screen.getByRole('button', { name: 'Load exported DOCX' }).disabled).toBe(true);
  rerender(
    <ReportExportPanel
      state={{
        ...state,
        selected: { ...state.selected, case_id: 'other' },
        reportExportDetail: { status: 'idle', value: null },
        reportExports: { ...state.reportExports, selected: null },
      }}
      controller={controller}
    />,
  );
  expect(screen.queryByRole('link')).toBeNull();
});
it('loads and downloads only verified matching bytes with a local name and revokes on authority change/unmount', () => {
  const { state, controller, rerender, unmount } = setup({
    reportExportDownload: {
      status: 'ready',
      value: {
        bytes: new Uint8Array([1, 2, 3]),
        verified: true,
        export_id: 'export',
        state_revision_decimal: '1',
        artifact_sha256: 'sha',
      },
    },
  });
  const link = screen.getByRole('link', { name: 'Download exported DOCX' });
  expect(link.getAttribute('download')).toBe('report-export-export.docx');
  expect(controller.loadReportExportDownload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Load exported DOCX' }));
  expect(controller.loadReportExportDownload).toHaveBeenCalledOnce();
  rerender(
    <ReportExportPanel
      state={{ ...state, session: { principal_id: 'other' } }}
      controller={controller}
    />,
  );
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});
it('rejects stale download identity or oversized bytes', () => {
  setup({
    reportExportDownload: {
      status: 'ready',
      value: {
        bytes: new Uint8Array([1]),
        verified: true,
        export_id: 'foreign',
        state_revision_decimal: '1',
        artifact_sha256: 'sha',
      },
    },
  });
  expect(screen.queryByRole('link')).toBeNull();
});
it('recovery remains available without selected case and replay is disabled', () => {
  const { controller } = setup({
    selected: null,
    reportExportPending: pending,
    reportExportRecovery: 'unavailable',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Recheck export recovery storage' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard pending export request' }));
  expect(controller.recheckReportExportStorage).toHaveBeenCalledOnce();
  expect(controller.discardReportExport).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Replay original export request' }).disabled).toBe(
    true,
  );
});
it('preserves volatile admission inputs during sending/pending and explicitly replays', () => {
  const { state, controller, rerender } = setup();
  choose();
  rerender(<ReportExportPanel state={{ ...state, sending: true }} controller={controller} />);
  expect(screen.getByLabelText('Export purpose').value).toBe('Customer incident report');
  rerender(
    <ReportExportPanel
      state={{ ...state, reportExportPending: pending }}
      controller={controller}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Replay original export request' }));
  expect(controller.replayReportExport).toHaveBeenCalledWith({
    audience: 'internal',
    purpose: 'Customer incident report',
    retry_of_export_id: null,
  });
});
it.each([
  { reportCandidatePending: {} },
  { reportBindingRecovery: 'unavailable' },
  { manualPending: {} },
  { reportAssociationPending: {} },
])('blocks competing mutation recovery %j', (extra) => {
  setup(extra);
  choose();
  expect(screen.getByRole('button', { name: 'Request report export' }).disabled).toBe(true);
});
it('shows retry unavailable without original receipt and requires explicit retry input when guarded', () => {
  const { state, controller, rerender } = setup({
    reportExportDetail: { status: 'ready', value: { ...detail, status: 'failed' } },
  });
  expect(screen.getByText(/Explicit retry is unavailable/)).toBeTruthy();
  const receipt = {
    export_id: 'export',
    artifact_id: 'artifact',
    artifact_sha256: 'sha',
    acknowledgement_id: 'ack',
    render_request_digest: 'render',
    projection_digest: 'projection',
  };
  rerender(
    <ReportExportPanel
      state={{ ...state, reportExportReceipt: receipt }}
      controller={controller}
    />,
  );
  const form = screen.getByRole('form', { name: 'Retry exact report export' });
  choose(form);
  fireEvent.click(within(form).getByRole('button', { name: 'Request explicit export retry' }));
  expect(controller.requestReportExport).toHaveBeenCalledWith({
    audience: 'internal',
    purpose: 'Customer incident report',
    retry_of_export_id: 'export',
  });
});

it('replays with original saved acknowledgement and fresh exact binding metadata when ACK display is absent', () => {
  const { controller } = setup({
    reportExportPending: pending,
    reportCandidateAcknowledgement: null,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Load original export inputs' }));
  expect(controller.openReportExportRecovery).toHaveBeenCalledOnce();
  choose();
  fireEvent.click(screen.getByRole('button', { name: 'Replay original export request' }));
  expect(controller.replayReportExport).toHaveBeenCalledWith({
    audience: 'internal',
    purpose: 'Customer incident report',
    retry_of_export_id: null,
  });
});
it.each([
  { artifact_id: 'other' },
  { revision_decimal: '2' },
  { binding_digest: 'other' },
  { authority_digest: 'other' },
])('refuses replay metadata changed from saved pins %j', (change) => {
  setup({
    reportExportPending: pending,
    reportCandidateAcknowledgement: null,
    reportCandidateMetadata: { status: 'ready', value: { ...metadata, ...change } },
  });
  choose();
  expect(screen.getByRole('button', { name: 'Replay original export request' }).disabled).toBe(
    true,
  );
});
it('requires guarded original binding for replay and enables explicit recovery without loaded metadata', () => {
  const { controller } = setup({
    reportExportPending: pending,
    reportCandidateAcknowledgement: null,
    reportBindingDetail: { status: 'idle', value: null },
    reportCandidateMetadata: { status: 'idle', value: null },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Load original export inputs' }));
  expect(controller.openReportExportRecovery).toHaveBeenCalledOnce();
  choose();
  expect(screen.getByRole('button', { name: 'Replay original export request' }).disabled).toBe(
    true,
  );
});
it('preserves retry parent during lost explicit retry replay without creating a new inspection', () => {
  const { controller } = setup({
    reportExportPending: { ...pending, retry_of_export_id: 'original-parent' },
    reportCandidateAcknowledgement: null,
  });
  const form = screen.getByRole('form', { name: 'Retry exact report export' });
  choose(form);
  fireEvent.click(within(form).getByRole('button', { name: 'Replay original export request' }));
  expect(controller.replayReportExport).toHaveBeenCalledWith({
    audience: 'internal',
    purpose: 'Customer incident report',
    retry_of_export_id: 'original-parent',
  });
});
it('new export still requires a real current acknowledgement and wrong recovery scope cannot load', () => {
  const { state, controller, rerender } = setup({ reportCandidateAcknowledgement: null });
  choose();
  expect(screen.getByRole('button', { name: 'Request report export' }).disabled).toBe(true);
  rerender(
    <ReportExportPanel
      state={{ ...state, reportExportPending: { ...pending, case_id: 'other' } }}
      controller={controller}
    />,
  );
  expect(screen.getByRole('button', { name: 'Load original export inputs' }).disabled).toBe(true);
});
