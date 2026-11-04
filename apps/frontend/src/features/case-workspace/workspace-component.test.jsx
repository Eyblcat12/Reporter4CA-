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
