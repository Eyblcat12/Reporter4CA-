import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { EvidencePanel } from './EvidencePanel.jsx';

afterEach(cleanup);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hostile = '<img src="https://hostile.invalid/x" onerror="alert(1)"><script>alert(2)</script>';
const row = {
  evidence_id: id(1),
  capture_id: id(2),
  artifact_sha256: 'a'.repeat(64),
  envelope_digest: 'b'.repeat(64),
  artifact_size_bytes_decimal: '9223372036854775807',
  media_type: 'text/plain',
  source_type: 'manual_import',
  source_name: hostile,
  manual_origin: 'analyst_file',
  subject_sha256: 'c'.repeat(64),
  recorded_availability: 'available',
  custody_revision_decimal: '9007199254740993',
  deletion_epoch_decimal: '9223372036854775806',
  expires_at: '2028-02-29T23:59:59.123456Z',
};
const page = (overrides = {}) => ({
  items: [row],
  next_after: null,
  after: null,
  history: [],
  status: 'ready',
  error: '',
  selected: null,
  ...overrides,
});
const mutationNames = [
  'create',
  'registerSample',
  'createUnit',
  'replay',
  'replaySubject',
  'discardSubject',
  'logout',
];
function setup({ evidence = page(), ...overrides } = {}, { enclosingForm = false } = {}) {
  let state = {
    auth: 'ready',
    selected: { case_id: id(3), state: 'open' },
    evidence,
    ...overrides,
  };
  const controller = Object.fromEntries(
    ['refreshEvidence', 'nextEvidence', 'previousEvidence', 'selectEvidence', ...mutationNames].map(
      (name) => [name, vi.fn()],
    ),
  );
  const submitted = vi.fn((event) => event.preventDefault());
  const element = () =>
    enclosingForm
      ? React.createElement(
          'form',
          { onSubmit: submitted },
          React.createElement(EvidencePanel, { controller, state }),
        )
      : React.createElement(EvidencePanel, { controller, state });
  const view = render(element());
  return {
    ...view,
    controller,
    submitted,
    update(next) {
      state = { ...state, ...next };
      view.rerender(element());
    },
  };
}
function expectNoMutations(controller) {
  for (const name of mutationNames) expect(controller[name]).not.toHaveBeenCalled();
}
const detail = () => screen.getByRole('region', { name: 'Recorded evidence metadata' });

describe('read-only case evidence metadata', () => {
  it('renders hostile names as inert text with no links, resources or automatic selection', () => {
    const { container, controller } = setup();
    expect(screen.getByText(hostile)).toBeTruthy();
    expect(container.querySelector('img, script, a, iframe, object, embed')).toBeNull();
    expect(screen.getByText('Select a listed record to inspect its metadata.')).toBeTruthy();
    expect(container.querySelector('[aria-selected="true"]')).toBeNull();
    expect(controller.selectEvidence).not.toHaveBeenCalled();
    expectNoMutations(controller);
    expect(container.textContent).toContain('Case-wide custody metadata');
    expect(container.textContent).toContain('not proof that bytes exist or can be read');
    expect(container.textContent).toContain('does not associate it with an analysis unit');
  });
  it('shows exact int64 decimal strings, hashes and six-digit UTC expiry without normalization', () => {
    setup({ evidence: page({ selected: row }) });
    const details = detail();
    for (const value of [
      row.evidence_id,
      row.capture_id,
      hostile,
      row.artifact_sha256,
      row.envelope_digest,
      row.subject_sha256,
      row.artifact_size_bytes_decimal,
      row.custody_revision_decimal,
      row.deletion_epoch_decimal,
      row.expires_at,
    ]) {
      expect(within(details).getByText(value, { exact: true })).toBeTruthy();
    }
    expect(details.textContent).not.toContain('9223372036854776000');
    expect(details.textContent).not.toContain('9007199254740992');
  });
  it.each([
    ['staging', 'Staging'],
    ['available', 'Available'],
    ['quarantined', 'Quarantined'],
    ['expired', 'Expired'],
    ['deleted', 'Deleted'],
    ['missing', 'Missing'],
  ])('allows explicit metadata inspection of recorded %s evidence', (availability, label) => {
    const listed = { ...row, recorded_availability: availability };
    const { controller } = setup({ evidence: page({ items: [listed] }) });
    const button = screen.getByRole('button', {
      name: `Inspect evidence metadata ${row.evidence_id}: ${hostile}`,
    });
    expect(button.disabled).toBe(false);
    expect(screen.getByRole('cell', { name: label, exact: true })).toBeTruthy();
    fireEvent.click(button);
    expect(controller.selectEvidence).toHaveBeenCalledExactlyOnceWith(listed);
    expectNoMutations(controller);
  });
  it('shows unknown nullable fields and actual manual origin without implying provider identity', () => {
    const selected = {
      ...row,
      manual_origin: 'provider_export',
      subject_sha256: null,
      expires_at: null,
    };
    setup({ evidence: page({ items: [selected], selected }) });
    expect(within(detail()).getAllByText('Unknown (not recorded)')).toHaveLength(2);
    expect(within(detail()).getByText('Manual import')).toBeTruthy();
    expect(within(detail()).getByText('Provider export')).toBeTruthy();
    expect(within(detail()).queryByText('Provider report')).toBeNull();
  });
  it.each(['provider_report', 'local_static', 'analyst_observation'])(
    'labels manual origin not applicable for %s',
    (source_type) => {
      const selected = { ...row, source_type, manual_origin: null };
      setup({ evidence: page({ items: [selected], selected }) });
      expect(within(detail()).getByText('Not applicable (non-manual source)')).toBeTruthy();
    },
  );
  it('distinguishes an explicitly unknown manual origin', () => {
    const selected = { ...row, manual_origin: 'unknown' };
    setup({ evidence: page({ items: [selected], selected }) });
    expect(within(detail()).getByText('Unknown origin')).toBeTruthy();
  });
  it('renders a full 25-row page without inventing totals or exposing mutation controls', () => {
    const items = Array.from({ length: 25 }, (_, n) => ({
      ...row,
      evidence_id: id(n + 10),
      source_name: `Source ${n}`,
    }));
    const { controller } = setup({
      evidence: page({ items, next_after: items.at(-1).evidence_id }),
    });
    expect(screen.getAllByRole('row')).toHaveLength(26);
    expect(screen.getAllByRole('button', { name: /Inspect evidence metadata/ })).toHaveLength(25);
    expect(
      screen.getByText('Current page · up to 25 rows · Previous pages available: 0'),
    ).toBeTruthy();
    expect(screen.queryByText(/\b25\s+(files|sources|evidence records)\b/i)).toBeNull();
    expect(
      screen.queryByRole('button', {
        name: /capture|import|download|preview|review|associate|create/i,
      }),
    ).toBeNull();
    expectNoMutations(controller);
  });
});

describe('case evidence page interaction and recovery', () => {
  it('refreshes, paginates and selects using button controls without submitting enclosing forms', () => {
    const { container, controller, submitted } = setup(
      { evidence: page({ next_after: row.evidence_id, history: [null] }) },
      { enclosingForm: true },
    );
    const nav = screen.getByRole('navigation', { name: 'Evidence pages' });
    expect(
      within(nav).getByText('Current page · up to 25 rows · Previous pages available: 1'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh evidence' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Previous' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Next' }));
    fireEvent.click(
      screen.getByRole('button', {
        name: `Inspect evidence metadata ${row.evidence_id}: ${hostile}`,
      }),
    );
    expect(controller.refreshEvidence).toHaveBeenCalledExactlyOnceWith();
    expect(controller.previousEvidence).toHaveBeenCalledExactlyOnceWith();
    expect(controller.nextEvidence).toHaveBeenCalledExactlyOnceWith();
    expect(controller.selectEvidence).toHaveBeenCalledExactlyOnceWith(row);
    expect(submitted).not.toHaveBeenCalled();
    expect(
      [...container.querySelectorAll('button')].every((button) => button.type === 'button'),
    ).toBe(true);
    expectNoMutations(controller);
  });
  it('keeps metadata reads independent of pending mutations, storage failure and sending lock', () => {
    const pending = { body: '{"title":"Frozen case"}', idempotency_key: id(20) };
    const subjectPending = {
      body: '{"subject_kind":"indicator_only","primary_sample_id":null}',
      case_id: id(30),
      idempotency_key: id(31),
    };
    const before = JSON.stringify({ pending, subjectPending });
    const { controller } = setup({
      pending,
      subjectPending,
      sending: true,
      recovery: 'unavailable',
      subjectRecovery: 'unavailable',
    });
    expect(screen.getByRole('button', { name: 'Refresh evidence' }).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh evidence' }));
    fireEvent.click(
      screen.getByRole('button', {
        name: `Inspect evidence metadata ${row.evidence_id}: ${hostile}`,
      }),
    );
    expect(controller.refreshEvidence).toHaveBeenCalledOnce();
    expect(controller.selectEvidence).toHaveBeenCalledExactlyOnceWith(row);
    expect(JSON.stringify({ pending, subjectPending })).toBe(before);
    expectNoMutations(controller);
  });
  it('allows archived readable case metadata inspection', () => {
    const { controller } = setup({ selected: { case_id: id(3), state: 'archived' } });
    fireEvent.click(
      screen.getByRole('button', {
        name: `Inspect evidence metadata ${row.evidence_id}: ${hostile}`,
      }),
    );
    expect(controller.selectEvidence).toHaveBeenCalledExactlyOnceWith(row);
    expectNoMutations(controller);
  });
  it('announces loading and hides stale rows and selected metadata until a valid page is ready', () => {
    setup({
      evidence: page({
        status: 'loading',
        selected: row,
        next_after: row.evidence_id,
        history: [null],
      }),
    });
    expect(screen.getByRole('status').textContent).toBe('Loading case evidence…');
    expect(screen.queryByRole('table')).toBeNull();
    expect(within(detail()).queryByText(hostile)).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh evidence' }).disabled).toBe(true);
    for (const name of ['Previous', 'Next'])
      expect(
        within(screen.getByRole('navigation', { name: 'Evidence pages' })).getByRole('button', {
          name,
        }).disabled,
      ).toBe(true);
  });
  it('announces an actual empty ready page without presenting an error or selected record', () => {
    setup({ evidence: page({ items: [] }) });
    expect(screen.getByRole('status').textContent).toBe(
      'No custody-backed evidence metadata on this page.',
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', { name: 'Next' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Previous' }).disabled).toBe(true);
  });
  it.each(['error', 'unavailable'])(
    'keeps %s/404 distinct from an empty successful page and offers read-only retry',
    (status) => {
      const { controller } = setup(
        { evidence: page({ status, error: 'Case evidence is unavailable (404).', selected: row }) },
        { enclosingForm: true },
      );
      expect(screen.getByRole('alert').textContent).toContain(
        'Case evidence is unavailable (404).',
      );
      expect(screen.queryByText('No custody-backed evidence metadata on this page.')).toBeNull();
      expect(screen.queryByRole('table')).toBeNull();
      expect(within(detail()).queryByText(hostile)).toBeNull();
      const retry = screen.getByRole('button', { name: 'Retry evidence' });
      expect(retry.type).toBe('button');
      fireEvent.click(retry);
      expect(controller.refreshEvidence).toHaveBeenCalledExactlyOnceWith();
      expectNoMutations(controller);
    },
  );
  it('provides safe unavailable copy when a failed page has no detail', () => {
    setup({ evidence: page({ status: 'error', error: '' }) });
    expect(screen.getByRole('alert').textContent).toContain(
      'Case evidence is unavailable. Refresh to try again.',
    );
  });
  it('does not announce idle as an empty successful response', () => {
    setup({ evidence: page({ status: 'idle', items: [] }) });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('No custody-backed evidence metadata on this page.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh evidence' }).disabled).toBe(false);
  });
});
