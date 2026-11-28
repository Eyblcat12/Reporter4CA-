import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReportCandidatePanel } from './ReportCandidatePanel.jsx';

const header = {
  binding_id: 'binding-1',
  binding_digest: 'binding-digest',
  snapshot_id: 'snapshot-1',
  content_digest: 'snapshot-digest',
  schema_version: '1.1',
  binding_contract_version: 'integrated-exact-binding-v2',
  report_context_id: 'context-1',
  report_type: 'full',
  recorded_status: 'proposed',
};
const detail = {
  header,
  binding: {
    report_type: 'full',
    audience: 'internal',
    language: 'vi',
    asset_links: [{ asset_id: 'asset-1' }],
    selection: [{}],
    template_identity: { template_key: 'full-template', template_sha256: 'template-sha' },
  },
};
const metadata = {
  artifact_id: 'artifact-1',
  artifact_sha256: 'artifact-sha',
  artifact_size_bytes: 3,
  revision_decimal: '1',
  binding_id: 'binding-1',
  binding_digest: 'binding-digest',
  snapshot_id: 'snapshot-1',
  snapshot_content_digest: 'snapshot-digest',
  status: 'available',
  integrity_outcome: 'verified',
};
const preview = {
  bytes: new Uint8Array([1, 2, 3]),
  verified: true,
  artifact_id: 'artifact-1',
  artifact_sha256: 'artifact-sha',
  revision_decimal: '1',
};
const pending = {
  operation: 'register',
  customer_id: 'customer-1',
  case_id: 'case-1',
  snapshot_id: 'snapshot-1',
  snapshot_content_digest: 'snapshot-digest',
  binding_id: 'binding-1',
  binding_digest: 'binding-digest',
};
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:local-candidate');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function setup(extra = {}) {
  const state = {
    auth: 'ready',
    session: { principal_id: 'human-1' },
    context: { workspace_id: 'workspace-1' },
    selected: { case_id: 'case-1', customer_id: 'customer-1', state: 'open' },
    sending: false,
    approvedAnalysisDetail: {
      status: 'ready',
      value: { snapshot_id: 'snapshot-1', content_digest: 'snapshot-digest' },
    },
    reportBindings: {
      status: 'ready',
      items: [header],
      selected: header,
      history: ['previous'],
      next_after: 'next',
    },
    reportBindingDetail: { status: 'ready', value: detail },
    reportCandidateMetadata: { status: 'ready', value: metadata },
    reportCandidatePreview: { status: 'idle', value: null },
    reportCandidateRecovery: 'ready',
    ...extra,
  };
  const controller = Object.fromEntries(
    [
      'refreshReportBindings',
      'nextReportBindings',
      'previousReportBindings',
      'openReportBinding',
      'closeReportBinding',
      'prepareReportCandidate',
      'refreshReportCandidateMetadata',
      'loadReportCandidatePreview',
      'acknowledgeReportCandidate',
      'openReportCandidateRecovery',
      'replayReportCandidate',
      'discardReportCandidate',
      'recheckReportCandidateStorage',
    ].map((name) => [name, vi.fn()]),
  );
  return {
    state,
    controller,
    ...render(<ReportCandidatePanel state={state} controller={controller} />),
  };
}
it('lists exact snapshot bindings and opens, refreshes and pages only explicitly', () => {
  const { controller } = setup();
  expect(controller.openReportBinding).not.toHaveBeenCalled();
  for (const [label, method] of [
    ['Refresh report bindings', 'refreshReportBindings'],
    ['Previous bindings', 'previousReportBindings'],
    ['Next bindings', 'nextReportBindings'],
  ]) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(controller[method]).toHaveBeenCalledOnce();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Open binding binding-1' }));
  expect(controller.openReportBinding).toHaveBeenCalledWith(header);
  expect(screen.getByText('template-sha')).toBeTruthy();
  expect(screen.getByText('binding-digest')).toBeTruthy();
});
it('prepares candidate explicitly and keeps closed legacy binding informational', () => {
  const { controller, state, rerender } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Prepare candidate' }));
  expect(controller.prepareReportCandidate).toHaveBeenCalledOnce();
  rerender(
    <ReportCandidatePanel
      state={{
        ...state,
        reportBindingDetail: {
          status: 'ready',
          value: {
            ...detail,
            header: { ...header, schema_version: '1.0', binding_contract_version: null },
          },
        },
      }}
      controller={controller}
    />,
  );
  expect(screen.getByRole('button', { name: 'Prepare candidate' }).disabled).toBe(true);
  expect(screen.getByText(/Legacy binding metadata is informational/)).toBeTruthy();
});
it('loads bytes explicitly and does not ACK or download automatically', () => {
  const { controller } = setup();
  fireEvent.click(screen.getByRole('button', { name: 'Load candidate DOCX' }));
  expect(controller.loadReportCandidatePreview).toHaveBeenCalledOnce();
  expect(screen.queryByRole('link', { name: 'Download candidate DOCX' })).toBeNull();
  expect(controller.acknowledgeReportCandidate).not.toHaveBeenCalled();
});
it('offers volatile locally named download only for verified exact pins and ACK requires inspection', () => {
  const { controller } = setup({ reportCandidatePreview: { status: 'ready', value: preview } });
  const link = screen.getByRole('link', { name: 'Download candidate DOCX' });
  expect(link.getAttribute('download')).toBe('report-candidate-artifact-1.docx');
  expect(link.getAttribute('href')).toBe('blob:local-candidate');
  expect(controller.acknowledgeReportCandidate).not.toHaveBeenCalled();
  const ack = screen.getByRole('button', { name: 'Acknowledge inspected candidate' });
  expect(ack.disabled).toBe(true);
  fireEvent.click(
    screen.getByRole('checkbox', { name: 'I opened and inspected this exact candidate DOCX' }),
  );
  fireEvent.click(ack);
  expect(controller.acknowledgeReportCandidate).toHaveBeenCalledWith(true);
});
it('revokes Blob URLs on preview/authority/selection changes and unmount', () => {
  const { state, controller, rerender, unmount } = setup({
    reportCandidatePreview: { status: 'ready', value: preview },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  rerender(
    <ReportCandidatePanel
      state={{ ...state, session: { principal_id: 'human-2' } }}
      controller={controller}
    />,
  );
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-candidate');
  expect(screen.getByRole('checkbox').checked).toBe(false);
  rerender(
    <ReportCandidatePanel
      state={{
        ...state,
        reportBindings: { ...state.reportBindings, selected: { ...header, binding_id: 'other' } },
      }}
      controller={controller}
    />,
  );
  expect(screen.queryByRole('link', { name: 'Download candidate DOCX' })).toBeNull();
  unmount();
  expect(URL.revokeObjectURL.mock.calls.length).toBeGreaterThanOrEqual(2);
});
it('resets inspection on sending and requires matching byte metadata', () => {
  const { state, controller, rerender } = setup({
    reportCandidatePreview: { status: 'ready', value: preview },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  rerender(<ReportCandidatePanel state={{ ...state, sending: true }} controller={controller} />);
  expect(screen.getByRole('checkbox').checked).toBe(false);
  rerender(
    <ReportCandidatePanel
      state={{
        ...state,
        reportCandidatePreview: {
          status: 'ready',
          value: { ...preview, artifact_sha256: 'wrong' },
        },
      }}
      controller={controller}
    />,
  );
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.getByRole('checkbox').disabled).toBe(true);
});
it.each(['staging', 'restricted', 'missing', 'cancelled', 'expired', 'deleted'])(
  'shows %s lifecycle without loading bytes or ACK',
  (status) => {
    setup({ reportCandidateMetadata: { status: 'ready', value: { ...metadata, status } } });
    expect(screen.getByRole('button', { name: 'Load candidate DOCX' }).disabled).toBe(true);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText(new RegExp(`Candidate is ${status}`))).toBeTruthy();
  },
);
it('keeps recovery reachable without selection and uses exact pending replay', () => {
  const { controller } = setup({
    selected: null,
    reportCandidatePending: pending,
    reportCandidateRecovery: 'unavailable',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Recheck candidate recovery storage' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard pending candidate request' }));
  expect(controller.recheckReportCandidateStorage).toHaveBeenCalledOnce();
  expect(controller.discardReportCandidate).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Load original candidate inputs' }).disabled).toBe(
    true,
  );
});
it('replays registration only with exact binding and ACK only after reopened bytes and inspection', () => {
  const first = setup({ reportCandidatePending: pending });
  fireEvent.click(screen.getByRole('button', { name: 'Load original candidate inputs' }));
  expect(first.controller.openReportCandidateRecovery).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Replay original candidate request' }));
  expect(first.controller.replayReportCandidate).toHaveBeenCalledWith();
  cleanup();
  const second = setup({
    reportCandidatePending: { ...pending, operation: 'ack' },
    reportCandidatePreview: { status: 'ready', value: preview },
  });
  expect(screen.getByRole('button', { name: 'Replay original candidate request' }).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Replay original candidate request' }));
  expect(second.controller.replayReportCandidate).toHaveBeenCalledWith(true);
});
it.each([
  { reportBindingPending: {} },
  { reportContextRecovery: 'unavailable' },
  { reportAssociationPending: {} },
  { manualPending: {} },
  { reviewRecovery: 'unknown' },
])('blocks other mutation recovery %j', (extra) => {
  setup(extra);
  expect(screen.getByRole('button', { name: 'Prepare candidate' }).disabled).toBe(true);
});
it('shows unavailable metadata and safe retry without stale bytes or ACK display', () => {
  setup({
    reportCandidateMetadata: {
      status: 'unavailable',
      value: metadata,
      error: 'Metadata unavailable.',
    },
    reportCandidatePreview: { status: 'ready', value: preview },
    reportCandidateAcknowledgement: {
      artifact_id: 'artifact-1',
      artifact_sha256: 'artifact-sha',
      acknowledgement_id: 'ack-1',
    },
  });
  expect(screen.getByText('Metadata unavailable.')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Candidate acknowledgement' })).toBeNull();
});

it('does not expose incomplete verified-looking bytes or a stale registration receipt', () => {
  setup({
    reportCandidatePreview: { status: 'ready', value: { ...preview, bytes: new Uint8Array([1]) } },
    reportCandidateReceipt: { ...metadata, binding_id: 'other' },
  });
  expect(screen.queryByRole('link', { name: 'Download candidate DOCX' })).toBeNull();
  expect(screen.queryByText(/Candidate registered:/)).toBeNull();
  expect(screen.getByRole('checkbox').disabled).toBe(true);
});
it('revokes its volatile URL when byte value changes or the panel unmounts on logout', () => {
  const { state, controller, rerender } = setup({
    reportCandidatePreview: { status: 'ready', value: preview },
  });
  rerender(
    <ReportCandidatePanel
      state={{
        ...state,
        reportCandidatePreview: {
          status: 'ready',
          value: { ...preview, bytes: new Uint8Array([4, 5, 6]) },
        },
      }}
      controller={controller}
    />,
  );
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  rerender(<ReportCandidatePanel state={{ ...state, auth: 'required' }} controller={controller} />);
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('link')).toBeNull();
});

it('keeps legacy headers visible while disabling their v2-only content action', () => {
  const legacy = { ...header, schema_version: '1.0', binding_contract_version: null };
  const { controller } = setup({
    reportBindings: { status: 'ready', items: [legacy], selected: null, history: [] },
    reportBindingDetail: { status: 'idle', value: null },
  });
  const open = screen.getByRole('button', { name: 'Open binding binding-1' });
  expect(open.disabled).toBe(true);
  fireEvent.click(open);
  expect(controller.openReportBinding).not.toHaveBeenCalled();
  expect(screen.getByText(/legacy metadata/)).toBeTruthy();
});
it('allows explicit metadata retry for a recovered ACK after its prior read failed', () => {
  const { controller } = setup({
    reportCandidateMetadata: { status: 'error', value: null },
    reportCandidateReceipt: null,
    reportCandidatePending: { ...pending, operation: 'ack', artifact_id: 'artifact-1' },
  });
  const retry = screen.getByRole('button', { name: 'Refresh candidate metadata' });
  expect(retry.disabled).toBe(false);
  fireEvent.click(retry);
  expect(controller.refreshReportCandidateMetadata).toHaveBeenCalledOnce();
});
