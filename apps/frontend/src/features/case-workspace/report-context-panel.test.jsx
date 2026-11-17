import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ReportContextPanel } from './ReportContextPanel.jsx';

afterEach(cleanup);
const row = {
  report_context_id: 'context-1',
  revision_decimal: '1',
  authority_digest: 'a',
  asset_count: 1,
  created_at: 'today',
};
const asset = {
  asset_id: 'asset-1',
  type: 'server',
  hostname: 'old',
  ip: '',
  os: 'Linux',
  legacy_payload_json: '{"legacy":"preserved"}',
};
const detail = {
  ...row,
  current_revision_decimal: '1',
  display: { title: 'Original', organization: 'Org', assessment_date: '2026-11-17' },
  assets: [asset],
};
const page = (extra = {}) => ({
  items: [row],
  status: 'ready',
  error: '',
  selected: row,
  history: [],
  next_after: null,
  ...extra,
});
const setup = (extra = {}) => {
  const state = {
    auth: 'ready',
    selected: { case_id: 'case' },
    sending: false,
    approvedAnalysisDetail: { status: 'ready', value: { snapshot_id: 'snapshot' } },
    reportContexts: page(),
    reportContextDetail: { status: 'ready', value: detail, error: '' },
    reportContextComparison: { status: 'idle', value: null, error: '' },
    reportContextPending: null,
    reportContextRecovery: 'ready',
    reportContextReceipt: null,
    reportContextEpoch: 0,
    ...extra,
  };
  const controller = Object.fromEntries(
    [
      'refreshReportContexts',
      'nextReportContexts',
      'previousReportContexts',
      'openReportContext',
      'closeReportContext',
      'loadReportContextComparison',
      'openReportContextRecovery',
      'openSavedReportContext',
      'createReportContext',
      'saveReportContext',
      'replayReportContext',
      'discardReportContext',
      'recheckReportContextStorage',
    ].map((key) => [key, vi.fn()]),
  );
  return {
    state,
    controller,
    ...render(<ReportContextPanel state={state} controller={controller} />),
  };
};
it('preserves existing identity and sends editable fields without legacy data', () => {
  const { controller } = setup();
  expect(screen.getByText('Type: server')).toBeTruthy();
  expect(screen.getByText('{"legacy":"preserved"}')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Hostname'), { target: { value: 'new' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save context revision' }));
  expect(controller.saveReportContext).toHaveBeenCalledWith({
    display: detail.display,
    rows: [{ asset_id: 'asset-1', type: 'server', hostname: 'new', ip: '', os: 'Linux' }],
  });
});
it('creates rows with stable IDs and removes the intended row', () => {
  const { controller } = setup({
    reportContexts: page({ selected: null }),
    reportContextDetail: { status: 'idle', value: null },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add asset' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add asset' }));
  fireEvent.change(screen.getAllByLabelText('Hostname')[1], { target: { value: 'second' } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove asset 1' }));
  expect(screen.getByLabelText('Hostname').value).toBe('second');
  fireEvent.click(screen.getByRole('button', { name: 'Create context' }));
  expect(controller.createReportContext.mock.calls[0][0].rows).toEqual([
    { asset_id: null, type: 'server', hostname: 'second', ip: '', os: '' },
  ]);
});
it('blocks historical save and compares by asset ID without rebasing', () => {
  const old = { ...detail, current_revision_decimal: '2' };
  const current = {
    ...detail,
    revision_decimal: '2',
    current_revision_decimal: '2',
    assets: [
      { ...asset, hostname: 'new' },
      { ...asset, asset_id: 'asset-2' },
    ],
  };
  const { controller } = setup({
    reportContexts: page({ items: [{ ...row, revision_decimal: '2' }] }),
    reportContextDetail: { status: 'ready', value: old },
    reportContextComparison: { status: 'ready', value: current },
  });
  expect(screen.getByRole('button', { name: 'Save context revision' }).disabled).toBe(true);
  const comparison = screen.getByLabelText('Context revision comparison');
  expect(within(comparison).getByText('Changed')).toBeTruthy();
  expect(within(comparison).getByText('Added')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Compare current revision' }));
  expect(controller.loadReportContextComparison).toHaveBeenCalledOnce();
  expect(controller.openReportContext).not.toHaveBeenCalled();
});
it('reconstructs pending historical save and permits only replay or discard', () => {
  const pending = {
    operation: 'save',
    report_context_id: 'context-1',
    base_revision_decimal: '1',
    expected_authority_digest: 'a',
  };
  const { controller } = setup({
    reportContexts: page({ selected: null }),
    reportContextDetail: { status: 'ready', value: { ...detail, current_revision_decimal: '2' } },
    reportContextPending: pending,
  });
  expect(screen.queryByRole('button', { name: 'Save context revision' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Replay original request' }));
  expect(controller.replayReportContext).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Discard pending request' }));
  expect(controller.discardReportContext).toHaveBeenCalledOnce();
});
it('does not render with missing page and blocks replay when storage is unavailable', () => {
  const { container } = setup({ reportContexts: undefined });
  expect(container.firstChild).toBeNull();
  cleanup();
  setup({
    reportContexts: page({ selected: null }),
    reportContextDetail: { status: 'idle' },
    reportContextPending: { operation: 'create' },
    reportContextRecovery: 'unavailable',
  });
  expect(screen.getByRole('alert').textContent).toMatch(/storage is unavailable/i);
  expect(screen.getByRole('button', { name: 'Replay original request' }).disabled).toBe(true);
});

it('keeps volatile input while sending and after a lost response', () => {
  const { state, controller, rerender } = setup();
  fireEvent.change(screen.getByLabelText('Hostname'), { target: { value: 'unsaved' } });
  rerender(<ReportContextPanel controller={controller} state={{ ...state, sending: true }} />);
  expect(screen.getByLabelText('Hostname').value).toBe('unsaved');
  expect(screen.getByRole('button', { name: 'Save context revision' }).disabled).toBe(true);
  const pending = {
    operation: 'save',
    report_context_id: 'context-1',
    base_revision_decimal: '1',
    expected_authority_digest: 'a',
  };
  rerender(
    <ReportContextPanel
      controller={controller}
      state={{ ...state, reportContextPending: pending }}
    />,
  );
  expect(screen.getByLabelText('Hostname').value).toBe('unsaved');
  fireEvent.click(screen.getByRole('button', { name: 'Replay original request' }));
  expect(controller.replayReportContext.mock.calls[0][0].rows[0].hostname).toBe('unsaved');
});
it('rechecks unavailable storage without a selected case or snapshot', () => {
  const { state, controller, rerender } = setup({
    selected: null,
    approvedAnalysisDetail: { status: 'idle', value: null },
    reportContexts: page({ selected: null, items: [], status: 'idle' }),
    reportContextDetail: { status: 'idle', value: null },
    reportContextPending: null,
    reportContextRecovery: 'unavailable',
  });
  const button = screen.getByRole('button', { name: 'Recheck recovery storage' });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(controller.recheckReportContextStorage).toHaveBeenCalledOnce();
  rerender(<ReportContextPanel controller={controller} state={{ ...state, sending: true }} />);
  expect(screen.getByRole('button', { name: 'Recheck recovery storage' }).disabled).toBe(true);
  rerender(
    <ReportContextPanel
      controller={controller}
      state={{ ...state, reportContextRecovery: 'ready' }}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Recheck recovery storage' })).toBeNull();
});

it.each([
  ['error', 'The original revision could not be loaded.'],
  ['unavailable', 'Case access was denied.'],
  ['conflict', 'The original revision pins changed.'],
])('shows and retries a historical recovery load after %s', (status, error) => {
  const { controller } = setup({
    reportContexts: page({ selected: null }),
    reportContextDetail: { status, value: null, error },
    reportContextPending: {
      operation: 'save',
      report_context_id: 'context-1',
      base_revision_decimal: '1',
      expected_authority_digest: 'a',
    },
  });
  expect(screen.getByRole('alert').textContent).toContain(error);
  expect(screen.queryByRole('button', { name: 'Replay original request' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry original context' }));
  expect(controller.openReportContextRecovery).toHaveBeenCalledOnce();
});

it('announces historical recovery loading without a selected row', () => {
  setup({
    reportContexts: page({ selected: null }),
    reportContextDetail: { status: 'loading', value: null, error: '' },
    reportContextPending: { operation: 'save' },
  });
  expect(screen.getByRole('status').textContent).toContain('Loading original context revision');
});
