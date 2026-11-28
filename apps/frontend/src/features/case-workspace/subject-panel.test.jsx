import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { SubjectPanel } from './SubjectPanel.jsx';

afterEach(cleanup);
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const hostile = '<img src=x onerror=alert(1)>';
const sample = {
  sample_id: id(1),
  sha256: 'a'.repeat(64),
  name: hostile,
  size_bytes_decimal: '9223372036854775807',
  identity_status: 'user_asserted',
};
const unit = {
  analysis_unit_id: id(2),
  subject_kind: 'sample',
  primary_sample_id: sample.sample_id,
  primary_sample: sample,
};
const page = (items = []) => ({ items, next_after: null, history: [], status: 'ready', error: '' });
function setup(overrides = {}) {
  let state = {
    auth: 'ready',
    recovery: 'ready',
    subjectRecovery: 'ready',
    sending: false,
    pending: null,
    subjectPending: null,
    selected: { case_id: id(3), state: 'open' },
    subjects: {
      samples: page([sample]),
      units: page([unit]),
      selectedSample: null,
      selectedUnit: null,
    },
    ...overrides,
  };
  const controller = Object.fromEntries(
    [
      'refreshSubjects',
      'nextSubjects',
      'previousSubjects',
      'selectSample',
      'selectUnit',
      'registerSample',
      'createUnit',
      'replaySubject',
      'discardSubject',
      'recheckSubjectStorage',
    ].map((name) => [name, vi.fn()]),
  );
  const view = render(
    React.createElement(SubjectPanel, { key: state.selected.case_id, controller, state }),
  );
  return {
    ...view,
    controller,
    update(next) {
      state = { ...state, ...next };
      view.rerender(
        React.createElement(SubjectPanel, { key: state.selected.case_id, controller, state }),
      );
    },
  };
}
function fillSample({ hash = 'b'.repeat(64), size = '', name = '' } = {}) {
  fireEvent.change(screen.getByLabelText('SHA-256'), { target: { value: hash } });
  fireEvent.change(screen.getByLabelText('Size in bytes (optional)'), { target: { value: size } });
  fireEvent.change(screen.getByLabelText('Sample name (optional)'), { target: { value: name } });
}
const registerForm = () => screen.getByRole('form', { name: 'Register hash-only sample' });
const unitForm = () => screen.getByRole('form', { name: 'Create analysis unit' });

describe('subject metadata and selection', () => {
  it('renders hostile names as text, preserves int64 size, and labels asserted identity', () => {
    const { container } = setup({
      subjects: {
        samples: page([sample]),
        units: page([unit]),
        selectedSample: sample,
        selectedUnit: unit,
      },
    });
    expect(container.querySelector('img')).toBeNull();
    const selected = screen.getByRole('region', { name: 'Selected sample' });
    expect(within(selected).getByText(hostile)).toBeTruthy();
    expect(within(selected).getByText('9223372036854775807')).toBeTruthy();
    expect(within(selected).getByText('User-asserted identity · not verified')).toBeTruthy();
    const selectedUnit = screen.getByRole('region', { name: 'Selected analysis unit' });
    expect(within(selectedUnit).getByRole('heading', { name: 'Linked sample' })).toBeTruthy();
    expect(within(selectedUnit).getByText('9223372036854775807')).toBeTruthy();
    expect(container.textContent).not.toMatch(/\b\d+\s+(files|reports|artifacts|sources)\b/i);
  });
  it('selects listed rows explicitly without registering or creating anything', () => {
    const { controller } = setup();
    fireEvent.click(screen.getByRole('button', { name: `Select sample ${sample.sample_id}` }));
    fireEvent.click(
      screen.getByRole('button', { name: `Select analysis unit ${unit.analysis_unit_id}` }),
    );
    expect(controller.selectSample).toHaveBeenCalledWith(sample);
    expect(controller.selectUnit).toHaveBeenCalledWith(unit);
    expect(controller.registerSample).not.toHaveBeenCalled();
    expect(controller.createUnit).not.toHaveBeenCalled();
  });
  it('paginates and refreshes read-only lists without submitting filled forms', () => {
    const { controller } = setup({
      subjects: {
        samples: { ...page([sample]), next_after: id(9), history: [null] },
        units: { ...page([unit]), next_after: id(9), history: [null] },
        selectedSample: sample,
        selectedUnit: null,
      },
    });
    fillSample();
    for (const [name, kind] of [
      ['Sample pages', 'samples'],
      ['Analysis unit pages', 'analysis-units'],
    ]) {
      const nav = screen.getByRole('navigation', { name });
      expect(within(nav).getByText('Page 2 · up to 25 rows')).toBeTruthy();
      fireEvent.click(within(nav).getByRole('button', { name: 'Next' }));
      fireEvent.click(within(nav).getByRole('button', { name: 'Previous' }));
      expect(controller.nextSubjects).toHaveBeenCalledWith(kind);
      expect(controller.previousSubjects).toHaveBeenCalledWith(kind);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Refresh samples' }));
    expect(controller.refreshSubjects).toHaveBeenCalledWith('samples');
    expect(controller.registerSample).not.toHaveBeenCalled();
    expect(controller.createUnit).not.toHaveBeenCalled();
  });
  it('renders loading, page error and empty states distinctly with explicit retry', () => {
    const { controller, update } = setup({
      subjects: {
        samples: { ...page(), status: 'loading' },
        units: { ...page(), status: 'error', error: 'Subject access is unavailable.' },
        selectedSample: null,
        selectedUnit: null,
      },
    });
    expect(screen.getByText('Loading samples…')).toBeTruthy();
    expect(screen.queryByText('No readable samples on this page.')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Subject access is unavailable.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry analysis units' }));
    expect(controller.refreshSubjects).toHaveBeenCalledWith('analysis-units');
    expect(screen.getByRole('button', { name: 'Refresh samples' }).disabled).toBe(true);
    update({
      subjects: { samples: page(), units: page(), selectedSample: null, selectedUnit: null },
    });
    expect(screen.getByText('No readable samples on this page.')).toBeTruthy();
    expect(screen.getByText('No readable analysis units on this page.')).toBeTruthy();
  });
  it('shows receipt-only unit details without inventing linked metadata', () => {
    setup({
      subjects: {
        samples: page(),
        units: page(),
        selectedSample: null,
        selectedUnit: {
          analysis_unit_id: id(2),
          subject_kind: 'sample',
          primary_sample_id: id(7),
          receipt_confirmed: true,
        },
      },
    });
    const selected = screen.getByRole('region', { name: 'Selected analysis unit' });
    expect(within(selected).getByText(id(7))).toBeTruthy();
    expect(within(selected).getByText('Confirmed by server receipt')).toBeTruthy();
    expect(within(selected).queryByRole('heading', { name: 'Linked sample' })).toBeNull();
    expect(within(selected).queryByText('SHA-256')).toBeNull();
  });
});

describe('explicit subject mutations', () => {
  it('registers only a sample with safe size and preserves the optional name for protocol normalization', () => {
    const { controller, update } = setup();
    fillSample({ hash: 'B'.repeat(64), size: '9007199254740991', name: 'e\u0301' });
    fireEvent.submit(registerForm());
    expect(controller.registerSample).toHaveBeenCalledExactlyOnceWith({
      sha256: 'b'.repeat(64),
      size_bytes: 9007199254740991,
      name: 'e\u0301',
    });
    expect(controller.createUnit).not.toHaveBeenCalled();
    update({
      subjects: {
        samples: page([sample]),
        units: page(),
        selectedSample: sample,
        selectedUnit: null,
      },
    });
    expect(controller.createUnit).not.toHaveBeenCalled();
    fireEvent.submit(unitForm());
    expect(controller.createUnit).toHaveBeenCalledExactlyOnceWith({
      subject_kind: 'sample',
      primary_sample_id: sample.sample_id,
    });
  });
  it('sends blank optional fields as null and zero size as zero', () => {
    const { controller } = setup();
    fillSample();
    fireEvent.submit(registerForm());
    expect(controller.registerSample).toHaveBeenLastCalledWith({
      sha256: 'b'.repeat(64),
      size_bytes: null,
      name: null,
    });
    fillSample({ size: '0' });
    fireEvent.submit(registerForm());
    expect(controller.registerSample).toHaveBeenLastCalledWith({
      sha256: 'b'.repeat(64),
      size_bytes: 0,
      name: null,
    });
  });
  it.each(['9007199254740992', '9223372036854775807', '-1', '1.5', '1e3', '01', ' '])(
    'refuses unsafe or invalid typed size %s',
    (size) => {
      const { controller } = setup();
      fillSample({ size });
      fireEvent.submit(registerForm());
      expect(controller.registerSample).not.toHaveBeenCalled();
      expect(screen.getByRole('alert').textContent).toContain('Size must be a whole number');
      expect(screen.getByLabelText('Size in bytes (optional)').value).toBe(size);
    },
  );
  it('refuses malformed SHA-256 and retains input for correction', () => {
    const { controller } = setup();
    fillSample({ hash: '<script>' });
    fireEvent.submit(registerForm());
    expect(controller.registerSample).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('64 hexadecimal');
    expect(screen.getByLabelText('SHA-256').value).toBe('<script>');
  });
  it('requires sample selection or an explicit indicator-only choice', () => {
    const { controller } = setup();
    expect(screen.getByRole('button', { name: 'Create analysis unit' }).disabled).toBe(true);
    fireEvent.submit(unitForm());
    expect(controller.createUnit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Unit subject'), {
      target: { value: 'indicator_only' },
    });
    expect(screen.getByText('This unit will have no primary sample.')).toBeTruthy();
    fireEvent.submit(unitForm());
    expect(controller.createUnit).toHaveBeenCalledExactlyOnceWith({
      subject_kind: 'indicator_only',
      primary_sample_id: null,
    });
    expect(controller.registerSample).not.toHaveBeenCalled();
  });
  it.each([
    { pending: { body: '{}' } },
    { subjectPending: { case_id: id(3), operation: 'sample' } },
    { sending: true },
    { subjectRecovery: 'unavailable' },
    { subjectRecovery: 'unknown' },
    { recovery: 'unavailable' },
    { selected: { case_id: id(3), state: 'archived' } },
  ])('blocks new mutations under the shared operation and recovery constraints %j', (overrides) => {
    const { controller } = setup({
      subjects: {
        samples: page([sample]),
        units: page(),
        selectedSample: sample,
        selectedUnit: null,
      },
      ...overrides,
    });
    expect(screen.getByRole('button', { name: 'Register sample' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Create analysis unit' }).disabled).toBe(true);
    fireEvent.submit(registerForm());
    fireEvent.submit(unitForm());
    expect(controller.registerSample).not.toHaveBeenCalled();
    expect(controller.createUnit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: `Select sample ${sample.sample_id}` }));
    expect(controller.selectSample).toHaveBeenCalledWith(sample);
  });
  it('resets local form inputs and explicit kind choice when the parent keys a new selected case', () => {
    const { update } = setup();
    fillSample({ size: '7', name: 'Private name' });
    fireEvent.change(screen.getByLabelText('Unit subject'), {
      target: { value: 'indicator_only' },
    });
    update({ selected: { case_id: id(8), state: 'open' } });
    expect(screen.getByLabelText('SHA-256').value).toBe('');
    expect(screen.getByLabelText('Size in bytes (optional)').value).toBe('');
    expect(screen.getByLabelText('Sample name (optional)').value).toBe('');
    expect(screen.getByLabelText('Unit subject').value).toBe('sample');
  });
});

describe('subject command recovery', () => {
  const pending = { case_id: id(9), operation: 'sample' };
  it('keeps the original case visible and replays only by explicit request despite a different selected case', () => {
    const { controller } = setup({ subjectPending: pending });
    const recovery = screen.getByRole('region', { name: 'Subject command awaiting confirmation' });
    expect(recovery.textContent).toContain(id(9));
    expect(recovery.textContent).toContain('belongs to another case');
    expect(controller.replaySubject).not.toHaveBeenCalled();
    fireEvent.click(within(recovery).getByRole('button', { name: 'Replay saved subject command' }));
    expect(controller.replaySubject).toHaveBeenCalledExactlyOnceWith();
    expect(controller.registerSample).not.toHaveBeenCalled();
    expect(controller.createUnit).not.toHaveBeenCalled();
  });
  it.each(['unknown', 'unavailable'])(
    'allows original subject replay during unrelated case recovery %s while blocking new commands',
    (recovery) => {
      const { controller, update } = setup({ subjectPending: pending, recovery });
      const replay = screen.getByRole('button', { name: 'Replay saved subject command' });
      expect(replay.disabled).toBe(false);
      expect(screen.getByRole('button', { name: 'Register sample' }).disabled).toBe(true);
      expect(screen.getByRole('button', { name: 'Create analysis unit' }).disabled).toBe(true);
      fireEvent.click(replay);
      expect(controller.replaySubject).toHaveBeenCalledExactlyOnceWith();
      expect(controller.registerSample).not.toHaveBeenCalled();
      expect(controller.createUnit).not.toHaveBeenCalled();
      update({ sending: true });
      expect(screen.getByRole('button', { name: 'Replay saved subject command' }).disabled).toBe(
        true,
      );
    },
  );
  it('requires explicit inline confirmation and explains that discard cannot undo a server commit', () => {
    const { controller } = setup({ subjectPending: pending });
    fireEvent.click(screen.getByRole('button', { name: 'Discard saved subject command' }));
    const confirmation = screen.getByRole('region', { name: 'Discard local subject recovery?' });
    expect(confirmation.textContent).toContain(id(9));
    expect(confirmation.textContent).toContain('cannot undo an operation');
    expect(controller.discardSubject).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirmation).getByRole('button', { name: 'Keep saved subject command' }),
    );
    expect(screen.queryByRole('region', { name: 'Discard local subject recovery?' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Discard saved subject command' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard subject recovery' }));
    expect(controller.discardSubject).toHaveBeenCalledExactlyOnceWith();
    expect(
      screen.getByRole('region', { name: 'Subject command awaiting confirmation' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create analysis unit' }).disabled).toBe(true);
  });
  it('rechecks unavailable storage without replaying, discarding, or changing the saved command', () => {
    const { controller } = setup({ subjectPending: pending, subjectRecovery: 'unavailable' });
    expect(screen.getByRole('button', { name: 'Replay saved subject command' }).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Recheck subject recovery storage' }));
    expect(controller.recheckSubjectStorage).toHaveBeenCalledExactlyOnceWith();
    expect(controller.replaySubject).not.toHaveBeenCalled();
    expect(controller.discardSubject).not.toHaveBeenCalled();
    expect(
      screen.getByRole('region', { name: 'Subject command awaiting confirmation' }).textContent,
    ).toContain(id(9));
  });
});

describe('review recovery cross-lane visibility', () => {
  it.each([{ reviewPending: { request_id: id(99) } }, { reviewRecovery: 'unavailable' }])(
    'blocks subject replay until review recovery is resolved: %j',
    (override) => {
      const { controller } = setup({
        subjectPending: { case_id: id(3), operation: 'sample' },
        ...override,
      });
      const replay = screen.getByRole('button', { name: 'Replay saved subject command' });
      expect(replay.disabled).toBe(true);
      fireEvent.click(replay);
      expect(controller.replaySubject).not.toHaveBeenCalled();
      expect(screen.getByText(/Resolve draft review recovery before/)).toBeTruthy();
    },
  );
});
