import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ApprovedAnalysisPanel } from './ApprovedAnalysisPanel.jsx';

afterEach(cleanup);
const row = {
  snapshot_id: 'one',
  content_digest: 'a'.repeat(64),
  analysis_unit_id: 'unit',
  analysis_revision_decimal: '9007199254740993',
  recorded_status: 'active',
  created_at: '2026-11-17',
};
const page = (changes = {}) => ({
  items: [row],
  next_after: null,
  after: null,
  history: [],
  status: 'ready',
  error: '',
  selected: null,
  ...changes,
});
const make = (changes = {}) => {
  const state = {
    auth: 'ready',
    selected: { case_id: 'case' },
    sending: false,
    approvedAnalyses: page(),
    approvedAnalysisDetail: { status: 'idle', value: null, error: '' },
    ...changes,
  };
  const controller = Object.fromEntries(
    [
      'refreshApprovedAnalyses',
      'nextApprovedAnalyses',
      'previousApprovedAnalyses',
      'openApprovedAnalysis',
      'closeApprovedAnalysis',
    ].map((name) => [name, vi.fn()]),
  );
  return {
    state,
    controller,
    ...render(<ApprovedAnalysisPanel state={state} controller={controller} />),
  };
};
it('opens active rows only and navigates pages', () => {
  const { controller } = make({
    approvedAnalyses: page({
      items: [
        row,
        { ...row, snapshot_id: 'two', recorded_status: 'restricted' },
        { ...row, snapshot_id: 'three', recorded_status: 'revoked' },
      ],
      history: ['cursor'],
      next_after: 'next',
    }),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Open approved analysis one' }));
  expect(controller.openApprovedAnalysis).toHaveBeenCalledWith(row);
  expect(screen.queryByRole('button', { name: /Open approved analysis (two|three)/ })).toBeNull();
  expect(screen.getByText('restricted')).toBeTruthy();
  expect(screen.getByText('revoked')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
  expect(controller.nextApprovedAnalyses).toHaveBeenCalledOnce();
  expect(controller.previousApprovedAnalyses).toHaveBeenCalledOnce();
});
it('renders matching content as inert text and closes it', () => {
  const value = {
    snapshot_id: row.snapshot_id,
    content_digest: row.content_digest,
    created_at: row.created_at,
    review: { decision: 'accepted' },
    content: {
      case_id: 'case',
      summary: { text: '<script>hostile()</script>' },
      indicator: { version: 'exact-utf8-v1', text: 'https://hostile.invalid', byte_length: '23' },
      analysis_revision: '9007199254740993',
    },
  };
  const { controller, container } = make({
    approvedAnalyses: page({ selected: row }),
    approvedAnalysisDetail: { status: 'ready', value, error: '' },
  });
  expect(screen.getByText('<script>hostile()</script>')).toBeTruthy();
  expect(screen.getByText('https://hostile.invalid')).toBeTruthy();
  expect(screen.getAllByText('9007199254740993').length).toBeGreaterThan(0);
  expect(container.querySelector('script, a')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close analysis' }));
  expect(controller.closeApprovedAnalysis).toHaveBeenCalledOnce();
});
it('suppresses mismatched detail and reloads the list on a digest conflict', () => {
  const { controller, state, rerender } = make({
    approvedAnalyses: page({ selected: row }),
    approvedAnalysisDetail: {
      status: 'ready',
      value: {
        snapshot_id: 'other',
        content_digest: row.content_digest,
        content: { case_id: 'case' },
      },
      error: '',
    },
  });
  expect(screen.queryByLabelText('Approved analysis content')).toBeNull();
  rerender(
    <ApprovedAnalysisPanel
      controller={controller}
      state={{
        ...state,
        approvedAnalysisDetail: { status: 'conflict', value: null, error: 'Digest conflict' },
      }}
    />,
  );
  expect(screen.getByRole('alert').textContent).toContain('Digest conflict');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh analysis list' }));
  expect(controller.refreshApprovedAnalyses).toHaveBeenCalledOnce();
  expect(controller.openApprovedAnalysis).not.toHaveBeenCalled();
});
it('announces loading, empty and unavailable states with recovery', () => {
  const { controller, state, rerender } = make({ approvedAnalyses: page({ status: 'loading' }) });
  expect(screen.getByRole('status').textContent).toMatch(/Loading/);
  rerender(
    <ApprovedAnalysisPanel
      controller={controller}
      state={{ ...state, approvedAnalyses: page({ items: [] }) }}
    />,
  );
  expect(screen.getByRole('status').textContent).toMatch(/No approved/);
  rerender(
    <ApprovedAnalysisPanel
      controller={controller}
      state={{ ...state, approvedAnalyses: page({ status: 'unavailable', error: 'Unavailable' }) }}
    />,
  );
  expect(screen.getByRole('alert').textContent).toContain('Unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry analyses' }));
  expect(controller.refreshApprovedAnalyses).toHaveBeenCalledOnce();
});
