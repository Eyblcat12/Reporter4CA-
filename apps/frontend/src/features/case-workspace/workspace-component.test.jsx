import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { Workspace } from './Workspace.jsx';
afterEach(cleanup);
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const malicious = '<img src=x onerror=alert(1)>';
const profile = {
  grant_id: id(1),
  customer_id: id(2),
  customer_name: 'Customer',
  profile_id: 'profile',
  profile_version: 1,
  profile_digest: 'a'.repeat(64),
};
const row = {
  case_id: id(4),
  customer_id: id(2),
  customer_name: 'Customer',
  title: malicious,
  state: 'open',
};
function setup(selected = null, overrides = {}) {
  let state = {
    auth: 'ready',
    session: { principal_id: id(90) },
    recovery: 'ready',
    sending: false,
    message: '',
    error: '',
    pending: null,
    subjectPending: null,
    subjectRecovery: 'ready',
    evidence: {
      items: [],
      next_after: null,
      after: null,
      history: [],
      status: 'ready',
      error: '',
      selected: null,
    },
    subjects: {
      samples: { items: [], status: 'ready', history: [], next_after: null },
      units: { items: [], status: 'ready', history: [], next_after: null },
      selectedSample: null,
      selectedUnit: null,
    },
    selected,
    cases: { items: [row], status: 'ready', next_after: null, history: [] },
    profiles: { items: [profile], status: 'ready', next_after: id(1), history: [] },
    ...overrides,
  };
  const controller = {
    getSnapshot: () => state,
    subscribe: () => () => {},
    connect: vi.fn(),
    logout: vi.fn(),
    refresh: vi.fn(),
    previous: vi.fn(),
    next: vi.fn(),
    select: vi.fn(),
    create: vi.fn(),
    replay: vi.fn(),
    refreshSubjects: vi.fn(),
    nextSubjects: vi.fn(),
    previousSubjects: vi.fn(),
    selectSample: vi.fn(),
    selectUnit: vi.fn(),
    registerSample: vi.fn(),
    createUnit: vi.fn(),
    replaySubject: vi.fn(),
    discardSubject: vi.fn(),
    recheckSubjectStorage: vi.fn(),
    refreshEvidence: vi.fn(),
    nextEvidence: vi.fn(),
    previousEvidence: vi.fn(),
    selectEvidence: vi.fn(),
  };
  const view = render(React.createElement(Workspace, { controller }));
  return {
    controller,
    ...view,
    update(next) {
      state = { ...state, ...next };
      view.rerender(React.createElement(Workspace, { controller }));
    },
  };
}
describe('workspace rendering', () => {
  it('renders untrusted case titles as text, without creating markup', () => {
    const { container } = setup();
    expect(screen.getByRole('button', { name: malicious })).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
  });
  it('profile pagination inside a completed creation form does not submit a case', () => {
    const { controller } = setup();
    fireEvent.change(screen.getByLabelText('Granted customer / profile'), {
      target: { value: profile.grant_id },
    });
    fireEvent.change(screen.getByLabelText('Tên case'), { target: { value: 'Title' } });
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Profile pages' })).getByRole('button', {
        name: 'Next',
      }),
    );
    expect(controller.next).toHaveBeenCalledWith('profiles');
    expect(controller.create).not.toHaveBeenCalled();
  });
  it('shows selected receipt details without invented counts', () => {
    setup({
      case_id: id(8),
      customer_id: id(2),
      customer_name: 'Customer',
      title: 'Created title',
      created: true,
      profile_id: 'profile',
      profile_version: 1,
      profile_digest: 'a'.repeat(64),
    });
    const details = screen.getByRole('region', { name: 'Case đã chọn' });
    expect(within(details).getByText('Created title')).toBeTruthy();
    expect(within(details).getByText('Confirmed by server receipt')).toBeTruthy();
    expect(details.textContent).not.toMatch(/\b\d+\s+(sources|reports|files|artifacts)\b/i);
  });
});

it('offers a storage recheck that preserves the pending command and performs no mutation', () => {
  const pending = {
    body: JSON.stringify({ title: 'Saved title', profile_id: 'profile', profile_version: 1 }),
    customer_name: 'Customer',
  };
  const { controller } = setup(null, { recovery: 'unavailable', pending });
  controller.connect.mockClear();
  expect(screen.getByText('Saved title')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Recheck recovery storage' }));
  expect(controller.connect).toHaveBeenCalledOnce();
  expect(controller.create).not.toHaveBeenCalled();
  expect(controller.replay).not.toHaveBeenCalled();
  expect(screen.getByText('Saved title')).toBeTruthy();
});

function fillSubjectDraft() {
  fireEvent.change(screen.getByLabelText('SHA-256'), { target: { value: 'a'.repeat(64) } });
  fireEvent.change(screen.getByLabelText('Size in bytes (optional)'), { target: { value: '123' } });
  fireEvent.change(screen.getByLabelText('Sample name (optional)'), {
    target: { value: 'Private sample draft' },
  });
  fireEvent.change(screen.getByLabelText('Unit subject'), { target: { value: 'indicator_only' } });
}
function expectEmptySubjectDraft() {
  expect(screen.getByLabelText('SHA-256').value).toBe('');
  expect(screen.getByLabelText('Size in bytes (optional)').value).toBe('');
  expect(screen.getByLabelText('Sample name (optional)').value).toBe('');
  expect(screen.getByLabelText('Unit subject').value).toBe('sample');
}

describe('parent-owned subject workspace integration', () => {
  const subjectPending = { case_id: id(80), operation: 'sample' };
  it('resets every subject form draft when the selected case changes', () => {
    const { controller, update } = setup(row);
    fillSubjectDraft();
    update({ selected: { ...row, case_id: id(6), title: 'Other case' } });
    expectEmptySubjectDraft();
    expect(controller.registerSample).not.toHaveBeenCalled();
    expect(controller.createUnit).not.toHaveBeenCalled();
    expect(controller.replaySubject).not.toHaveBeenCalled();
  });
  it('resets subject and case drafts when a different HUMAN becomes ready', () => {
    const { controller, update } = setup(row);
    fillSubjectDraft();
    fireEvent.change(screen.getByLabelText('Granted customer / profile'), {
      target: { value: profile.grant_id },
    });
    fireEvent.change(screen.getByLabelText('Tên case'), {
      target: { value: 'Private case draft' },
    });
    update({ session: { principal_id: id(91) } });
    expectEmptySubjectDraft();
    expect(screen.getByLabelText('Tên case').value).toBe('');
    expect(screen.getByLabelText('Granted customer / profile').value).toBe('');
    expect(screen.getByRole('button', { name: 'Create analysis unit' }).disabled).toBe(true);
    expect(controller.create).not.toHaveBeenCalled();
    expect(controller.registerSample).not.toHaveBeenCalled();
    expect(controller.createUnit).not.toHaveBeenCalled();
  });
  it('offers restored original subject replay and confirmed discard with no case selected', () => {
    const { controller } = setup(null, { subjectPending });
    const recovery = screen.getByRole('region', { name: 'Subject command awaiting confirmation' });
    expect(recovery.textContent).toContain(subjectPending.case_id);
    expect(screen.queryByRole('region', { name: 'Case subjects' })).toBeNull();
    expect(controller.replaySubject).not.toHaveBeenCalled();
    expect(controller.discardSubject).not.toHaveBeenCalled();
    fireEvent.click(within(recovery).getByRole('button', { name: 'Replay saved subject command' }));
    expect(controller.replaySubject).toHaveBeenCalledExactlyOnceWith();
    fireEvent.click(
      within(recovery).getByRole('button', { name: 'Discard saved subject command' }),
    );
    expect(
      within(recovery).getByText(
        'Removing local recovery cannot undo a possibly committed server operation.',
      ),
    ).toBeTruthy();
    expect(controller.discardSubject).not.toHaveBeenCalled();
    fireEvent.click(within(recovery).getByRole('button', { name: 'Keep saved subject command' }));
    expect(
      within(recovery).queryByRole('button', { name: 'Confirm discard subject recovery' }),
    ).toBeNull();
    fireEvent.click(
      within(recovery).getByRole('button', { name: 'Discard saved subject command' }),
    );
    fireEvent.click(
      within(recovery).getByRole('button', { name: 'Confirm discard subject recovery' }),
    );
    expect(controller.discardSubject).toHaveBeenCalledExactlyOnceWith();
    expect(controller.create).not.toHaveBeenCalled();
    expect(controller.registerSample).not.toHaveBeenCalled();
    expect(controller.createUnit).not.toHaveBeenCalled();
  });
  it('blocks an already-filled case creation form after subject recovery is restored', () => {
    const { controller, update } = setup();
    fireEvent.change(screen.getByLabelText('Granted customer / profile'), {
      target: { value: profile.grant_id },
    });
    fireEvent.change(screen.getByLabelText('Tên case'), {
      target: { value: 'Previously entered case' },
    });
    const submit = screen.getByRole('button', { name: 'Tạo case', exact: true });
    expect(submit.disabled).toBe(false);
    update({ subjectPending });
    expect(screen.getByLabelText('Granted customer / profile').disabled).toBe(true);
    expect(screen.getByLabelText('Tên case').disabled).toBe(true);
    expect(submit.disabled).toBe(true);
    fireEvent.submit(submit.closest('form'));
    expect(controller.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: malicious }));
    expect(controller.select).toHaveBeenCalledWith(row);
    expect(controller.replaySubject).not.toHaveBeenCalled();
  });
  it('keeps no-selected-case replay available during unrelated case storage failure', () => {
    const { controller } = setup(null, { subjectPending, recovery: 'unavailable' });
    const replay = screen.getByRole('button', { name: 'Replay saved subject command' });
    expect(replay.disabled).toBe(false);
    fireEvent.click(replay);
    expect(controller.replaySubject).toHaveBeenCalledExactlyOnceWith();
    expect(screen.getByRole('button', { name: 'Tạo case', exact: true }).disabled).toBe(true);
  });
  it('offers a non-mutating storage recheck before no-selected-case subject replay', () => {
    const { controller } = setup(null, { subjectPending, subjectRecovery: 'unavailable' });
    controller.connect.mockClear();
    expect(screen.getByRole('button', { name: 'Replay saved subject command' }).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Recheck recovery storage' }));
    expect(controller.connect).toHaveBeenCalledExactlyOnceWith();
    expect(controller.replaySubject).not.toHaveBeenCalled();
    expect(controller.discardSubject).not.toHaveBeenCalled();
    expect(
      screen.getByRole('region', { name: 'Subject command awaiting confirmation' }).textContent,
    ).toContain(subjectPending.case_id);
  });
});

const evidenceRow = {
  evidence_id: id(100),
  capture_id: id(101),
  artifact_sha256: 'd'.repeat(64),
  envelope_digest: 'e'.repeat(64),
  artifact_size_bytes_decimal: '9223372036854775807',
  media_type: 'text/plain',
  source_type: 'manual_import',
  source_name: 'Private case evidence',
  manual_origin: 'analyst_file',
  subject_sha256: null,
  recorded_availability: 'deleted',
  custody_revision_decimal: '9007199254740993',
  deletion_epoch_decimal: '1',
  expires_at: null,
};
const evidenceState = (overrides = {}) => ({
  items: [evidenceRow],
  next_after: null,
  after: null,
  history: [],
  status: 'ready',
  error: '',
  selected: evidenceRow,
  ...overrides,
});
const evidenceButton = () =>
  screen.getByRole('button', {
    name: `Inspect evidence metadata ${evidenceRow.evidence_id}: ${evidenceRow.source_name}`,
  });
function expectNoWorkspaceMutation(controller) {
  for (const name of [
    'create',
    'registerSample',
    'createUnit',
    'replay',
    'replaySubject',
    'discardSubject',
  ]) {
    expect(controller[name]).not.toHaveBeenCalled();
  }
}

describe('parent-owned evidence workspace integration', () => {
  it('mounts case-wide metadata for the selected case and removes it when selection clears', () => {
    const { update } = setup(null, { evidence: evidenceState() });
    expect(screen.queryByRole('region', { name: 'Case evidence' })).toBeNull();
    update({ selected: row });
    const panel = screen.getByRole('region', { name: 'Case evidence' });
    expect(within(panel).getByRole('heading', { name: 'Recorded evidence metadata' })).toBeTruthy();
    expect(
      within(panel).getByText(
        'Case-wide custody metadata. Selecting a record inspects metadata and does not associate it with an analysis unit.',
      ),
    ).toBeTruthy();
    const details = within(panel).getByRole('region', { name: 'Recorded evidence metadata' });
    expect(within(details).getByText(evidenceRow.artifact_size_bytes_decimal)).toBeTruthy();
    update({ selected: null });
    expect(screen.queryByRole('region', { name: 'Case evidence' })).toBeNull();
    expect(screen.queryByText(evidenceRow.source_name)).toBeNull();
  });
  it.each(['case', 'HUMAN'])(
    'renders cleared/loading parent evidence on a %s transition without retaining old metadata',
    (transition) => {
      const { update } = setup(row, { evidence: evidenceState() });
      expect(
        within(screen.getByRole('region', { name: 'Recorded evidence metadata' })).getByText(
          evidenceRow.source_name,
        ),
      ).toBeTruthy();
      update({
        ...(transition === 'case'
          ? { selected: { ...row, case_id: id(104), title: 'Other case' } }
          : { session: { principal_id: id(105) } }),
        evidence: evidenceState({ items: [], selected: null, status: 'loading' }),
      });
      const panel = screen.getByRole('region', { name: 'Case evidence' });
      expect(within(panel).getByRole('status').textContent).toBe('Loading case evidence…');
      expect(screen.queryByText(evidenceRow.source_name)).toBeNull();
      expect(screen.queryByText(evidenceRow.artifact_size_bytes_decimal)).toBeNull();
      expect(screen.queryByRole('button', { name: /Inspect evidence metadata/ })).toBeNull();
    },
  );
  it.each(['expired', 'signing-out', 'signed-out'])(
    'hides protected evidence immediately on %s even if a stale snapshot contains rows',
    (auth) => {
      const { update } = setup(row, { evidence: evidenceState() });
      expect(evidenceButton()).toBeTruthy();
      update({ auth });
      expect(screen.queryByRole('region', { name: 'Case evidence' })).toBeNull();
      expect(screen.queryByText(evidenceRow.source_name)).toBeNull();
      expect(screen.queryByText(evidenceRow.evidence_id)).toBeNull();
      expect(screen.getByRole('region', { name: 'Workspace session' })).toBeTruthy();
    },
  );
  it('refreshes and inspects metadata alongside completed case/sample/unit drafts without submitting a mutation', () => {
    const { controller } = setup(row, { evidence: evidenceState({ selected: null }) });
    fireEvent.change(screen.getByLabelText('Granted customer / profile'), {
      target: { value: profile.grant_id },
    });
    fireEvent.change(screen.getByLabelText('Tên case'), { target: { value: 'Ready case draft' } });
    fillSubjectDraft();
    expect(screen.getByRole('button', { name: 'Tạo case', exact: true }).disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Register sample' }).disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Create analysis unit' }).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh evidence' }));
    fireEvent.click(evidenceButton());
    expect(controller.refreshEvidence).toHaveBeenCalledExactlyOnceWith();
    expect(controller.selectEvidence).toHaveBeenCalledExactlyOnceWith(evidenceRow);
    expectNoWorkspaceMutation(controller);
    expect(screen.getByLabelText('Tên case').value).toBe('Ready case draft');
    expect(screen.getByLabelText('Sample name (optional)').value).toBe('Private sample draft');
  });
  it('preserves both frozen recovery commands while metadata reads remain available', () => {
    const pending = {
      body: JSON.stringify({ title: 'Frozen case', profile_id: 'profile', profile_version: 1 }),
      customer_name: 'Customer',
      idempotency_key: id(110),
    };
    const subjectPending = {
      case_id: id(111),
      operation: 'sample',
      body: '{"sha256":"frozen"}',
      idempotency_key: id(112),
    };
    const before = JSON.stringify({ pending, subjectPending });
    const { controller } = setup(row, {
      evidence: evidenceState({ selected: null }),
      pending,
      subjectPending,
      sending: true,
    });
    expect(screen.getByRole('button', { name: 'Refresh evidence' }).disabled).toBe(false);
    expect(evidenceButton().disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh evidence' }));
    fireEvent.click(evidenceButton());
    expect(controller.refreshEvidence).toHaveBeenCalledExactlyOnceWith();
    expect(controller.selectEvidence).toHaveBeenCalledExactlyOnceWith(evidenceRow);
    expect(JSON.stringify({ pending, subjectPending })).toBe(before);
    expectNoWorkspaceMutation(controller);
  });
});

describe('unselected subject recovery respects draft action lane', () => {
  it.each([
    { reviewPending: { operation: 'submit', case_id: id(4) } },
    { reviewRecovery: 'unavailable' },
  ])('keeps replay disabled before original case selection: %j', (override) => {
    const { controller } = setup(null, {
      subjectPending: { case_id: id(4), operation: 'sample' },
      ...override,
    });
    const replay = screen.getByRole('button', { name: 'Replay saved subject command' });
    expect(replay.disabled).toBe(true);
    fireEvent.click(replay);
    expect(controller.replaySubject).not.toHaveBeenCalled();
  });
});
