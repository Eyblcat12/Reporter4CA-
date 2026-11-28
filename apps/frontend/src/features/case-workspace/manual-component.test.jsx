import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ManualEvidencePanel } from './ManualEvidencePanel.jsx';
import { MANUAL_STORAGE_KEY } from './manual-protocol.js';

afterEach(cleanup);
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const hostile = '<img src=x onerror=alert(1)>';
const rule = (decision) => ({
  decision,
  basis_ref: hostile,
  max_duration_seconds_decimal: '2147483647',
  expires_at: null,
  reviewed_no_expiry: false,
  max_bytes_decimal: '9223372036854775807',
});
const basis = {
  policy_id: 'reviewed-policy',
  policy_version_decimal: '9223372036854775807',
  policy_digest: 'a'.repeat(64),
  classification: 'Confidential',
  purpose: hostile,
  allowed_audiences: ['internal', hostile],
  reviewed_at: '2026-11-04T00:00:00Z',
  contract_ref: hostile,
  revoked_at: null,
  actions: [
    {
      action: 'retain_raw',
      decision: 'allowed',
      max_bytes_decimal: '9223372036854775807',
      destination_allowlist: [],
      evidence_ref: hostile,
      valid_until: null,
    },
    {
      action: 'derive',
      decision: 'denied',
      max_bytes_decimal: null,
      destination_allowlist: [hostile],
      evidence_ref: null,
      valid_until: '2026-11-05T00:00:00Z',
    },
    {
      action: 'model_send',
      decision: 'unknown',
      max_bytes_decimal: '0',
      destination_allowlist: [],
      evidence_ref: null,
      valid_until: null,
    },
  ].sort((a, b) => (a.action < b.action ? -1 : 1)),
  controls: {
    controls_id: 'reviewed-controls',
    version_decimal: '9007199254740993',
    body_digest: 'b'.repeat(64),
    reviewed_at: '2026-11-03T00:00:00Z',
    basis_ref: hostile,
    raw: rule('allowed'),
    derived: rule('unknown'),
  },
};
const page = (items = [basis]) => ({
  items,
  selected: null,
  next_after: null,
  after: null,
  history: [],
  status: 'ready',
  error: '',
});
const pins = {
  policy_id: basis.policy_id,
  policy_version_decimal: basis.policy_version_decimal,
  policy_digest: basis.policy_digest,
  controls_id: basis.controls.controls_id,
  controls_version_decimal: basis.controls.version_decimal,
  controls_digest: basis.controls.body_digest,
};
const metadata = {
  source_name: hostile,
  origin: 'provider_export',
  import_label: 'Original import',
  original_source_name: null,
  subject_sha256: null,
  attribution: 'Original author',
};
const pending = {
  contract_version: MANUAL_STORAGE_KEY,
  origin: 'https://reporter.example.invalid',
  workspace_id: id(1),
  principal_id: id(2),
  customer_id: id(3),
  case_id: id(4),
  path: `/cases/${id(4)}/evidence/manual-imports-v2`,
  command: JSON.stringify({
    contract_version: 'manual-evidence-capture-v2',
    metadata,
    basis: pins,
    media_type: 'text/plain',
  }),
  artifact_sha256: 'c'.repeat(64),
  artifact_size_bytes_decimal: '27',
  request_id: id(5),
  idempotency_key: id(6),
};

function setup(overrides = {}) {
  let state = {
    auth: 'ready',
    context: { workspace_id: id(1) },
    session: { principal_id: id(2), session_id: id(8), generation: 1 },
    selected: { case_id: id(4), customer_id: id(3), state: 'open' },
    sending: false,
    recovery: 'ready',
    subjectRecovery: 'ready',
    manualRecovery: 'ready',
    pending: null,
    subjectPending: null,
    manualPending: null,
    manualReceipt: null,
    manualBases: page(),
    ...overrides,
  };
  const controller = Object.fromEntries(
    [
      'refreshManualBases',
      'nextManualBases',
      'previousManualBases',
      'selectManualBasis',
      'createManualEvidence',
      'replayManualEvidence',
      'discardManualEvidence',
      'recheckManualStorage',
    ].map((name) => [name, vi.fn()]),
  );
  const view = render(<ManualEvidencePanel controller={controller} state={state} />);
  return {
    ...view,
    controller,
    update(next) {
      state = { ...state, ...next };
      view.rerender(<ManualEvidencePanel controller={controller} state={state} />);
    },
  };
}
function fill({ optional = false } = {}) {
  fireEvent.change(screen.getByLabelText('Source name'), { target: { value: 'Declared source' } });
  fireEvent.change(screen.getByLabelText('Manual origin'), { target: { value: 'analyst_file' } });
  fireEvent.change(screen.getByLabelText('Import label'), {
    target: { value: 'Reviewed fixture' },
  });
  fireEvent.change(screen.getByLabelText('File media type'), { target: { value: 'text/plain' } });
  if (optional) {
    fireEvent.change(screen.getByLabelText('Original source name (optional)'), {
      target: { value: hostile },
    });
    fireEvent.change(screen.getByLabelText('Asserted subject SHA-256 (optional)'), {
      target: { value: 'd'.repeat(64) },
    });
    fireEvent.change(screen.getByLabelText('Attribution (optional)'), {
      target: { value: 'Analyst declaration' },
    });
  }
  const file = new File(['Exact inert fixture\r\n'], 'untrusted.bin', {
    type: 'application/octet-stream',
  });
  fireEvent.change(screen.getByLabelText('Inert source file'), { target: { files: [file] } });
  return file;
}
const form = () => screen.getByRole('form', { name: 'Import an inert text or JSON file' });
const confirmation = () =>
  screen.getByRole('checkbox', { name: /I have reviewed the selected terms/ });

describe('manual source terms and deliberate capture', () => {
  it('is absent for older fixtures without manual state', () => {
    const { container } = setup({ manualBases: undefined });
    expect(container.textContent).toBe('');
  });

  it('renders all action and independent raw/derived terms as inert text without precision loss', () => {
    const { container } = setup();
    const details = screen.getByText(`Full terms for ${basis.policy_id}`).closest('details');
    fireEvent.click(within(details).getByText(`Full terms for ${basis.policy_id}`));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(details.textContent).toContain(hostile);
    for (const value of [
      basis.policy_digest,
      basis.controls.body_digest,
      '9223372036854775807',
      '9007199254740993',
      '2147483647',
      'Confidential',
      'internal',
      '2026-11-04T00:00:00Z',
      '2026-11-05T00:00:00Z',
    ])
      expect(details.textContent).toContain(value);
    const sourceActions = within(details).getByRole('table');
    expect(
      within(sourceActions).getByRole('rowheader', { name: 'retain_raw' }).closest('tr')
        .textContent,
    ).toContain('allowed');
    expect(
      within(sourceActions).getByRole('rowheader', { name: 'derive' }).closest('tr').textContent,
    ).toContain('denied');
    expect(
      within(sourceActions).getByRole('rowheader', { name: 'model_send' }).closest('tr')
        .textContent,
    ).toContain('unknown');
    expect(
      within(details).getByRole('region', { name: 'Raw retention terms' }).textContent,
    ).toContain('allowed');
    expect(
      within(details).getByRole('region', { name: 'Derived retention terms' }).textContent,
    ).toContain('unknown');
    expect(details.textContent).toContain('Unknown / not provided');
    expect(screen.getByRole('radio').disabled).toBe(false);
    expect(screen.queryByText(/eligible|provider-verified/i)).toBeNull();
  });

  it('distinguishes loading, failure, empty and unknown-controls states and reads explicit pages', () => {
    const { controller, update } = setup({ manualBases: { ...page(), status: 'loading' } });
    expect(screen.getByRole('status').textContent).toContain('Loading source terms');
    expect(screen.getByRole('button', { name: 'Refresh source terms' }).disabled).toBe(true);
    update({ manualBases: { ...page(), status: 'error', error: 'Current terms unavailable.' } });
    expect(screen.getByRole('alert').textContent).toContain('Current terms unavailable.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry source terms' }));
    expect(controller.refreshManualBases).toHaveBeenCalledTimes(1);
    update({ manualBases: page([]) });
    expect(screen.getByText(/No source terms on this page/)).toBeTruthy();
    const noControls = { ...basis, controls: null, actions: [] };
    update({
      manualBases: {
        ...page([noControls]),
        selected: noControls,
        history: [null],
        next_after: 'next-policy',
      },
    });
    expect(
      screen.getByText('Retention controls are unknown. This basis cannot be used for an import.'),
    ).toBeTruthy();
    expect(screen.getByText('No source actions are declared.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import manual evidence' }).disabled).toBe(true);
    expect(confirmation().disabled).toBe(true);
    const nav = screen.getByRole('navigation', { name: 'Source terms pages' });
    fireEvent.click(within(nav).getByRole('button', { name: 'Previous' }));
    fireEvent.click(within(nav).getByRole('button', { name: 'Next' }));
    expect(controller.previousManualBases).toHaveBeenCalledExactlyOnceWith();
    expect(controller.nextManualBases).toHaveBeenCalledExactlyOnceWith();
  });

  it('never defaults a basis, media type, applicability or file action; choosing remains explicit', () => {
    const { controller, update } = setup();
    expect(screen.getByRole('radio').checked).toBe(false);
    expect(screen.getByLabelText('File media type').value).toBe('');
    expect(confirmation().checked).toBe(false);
    const file = fill();
    fireEvent.submit(form());
    expect(controller.createManualEvidence).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio'));
    expect(controller.selectManualBasis).toHaveBeenCalledExactlyOnceWith(basis);
    expect(controller.createManualEvidence).not.toHaveBeenCalled();
    update({ manualBases: { ...page(), selected: basis } });
    expect(confirmation().checked).toBe(false);
    fireEvent.click(confirmation());
    fireEvent.submit(form());
    expect(controller.createManualEvidence).toHaveBeenCalledExactlyOnceWith(
      {
        metadata: {
          source_name: 'Declared source',
          origin: 'analyst_file',
          import_label: 'Reviewed fixture',
          original_source_name: null,
          subject_sha256: null,
          attribution: null,
        },
        media_type: 'text/plain',
        applicability_confirmed: true,
      },
      file,
    );
    expect(screen.getByLabelText('Inert source file').value).toBe('');
    expect(confirmation().checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Import manual evidence' }).disabled).toBe(true);
  });

  it('submits six declared metadata fields and requires a new confirmation after changing basis', () => {
    const other = { ...basis, policy_id: 'second-policy' };
    const { controller, update } = setup({
      manualBases: { ...page([basis, other]), selected: basis },
    });
    const file = fill({ optional: true });
    fireEvent.click(confirmation());
    fireEvent.click(screen.getByRole('radio', { name: /second-policy/ }));
    expect(confirmation().checked).toBe(false);
    update({ manualBases: { ...page([basis, other]), selected: other } });
    fireEvent.submit(form());
    expect(controller.createManualEvidence).not.toHaveBeenCalled();
    fireEvent.click(confirmation());
    fireEvent.submit(form());
    expect(controller.createManualEvidence).toHaveBeenCalledWith(
      {
        metadata: {
          source_name: 'Declared source',
          origin: 'analyst_file',
          import_label: 'Reviewed fixture',
          original_source_name: hostile,
          subject_sha256: 'd'.repeat(64),
          attribution: 'Analyst declaration',
        },
        media_type: 'text/plain',
        applicability_confirmed: true,
      },
      file,
    );
  });

  it('requires a fresh confirmation after refreshed terms replace the selected row, preserving entered metadata', () => {
    const { controller, update } = setup({ manualBases: { ...page(), selected: basis } });
    fill();
    fireEvent.click(confirmation());
    const refreshed = { ...basis, policy_digest: 'f'.repeat(64) };
    update({ manualBases: { ...page([refreshed]), selected: refreshed } });
    expect(confirmation().checked).toBe(false);
    expect(screen.getByLabelText('Source name').value).toBe('Declared source');
    fireEvent.submit(form());
    expect(controller.createManualEvidence).not.toHaveBeenCalled();
  });

  it('blocks new imports for every shared mutation/recovery lane and archived cases while preserving readable terms', () => {
    for (const override of [
      { sending: true },
      { pending: { request_id: id(9) } },
      { subjectPending: { request_id: id(9) } },
      { reviewPending: { request_id: id(9) } },
      { reviewRecovery: 'unavailable' },
      { recovery: 'unknown' },
      { subjectRecovery: 'unavailable' },
      { manualRecovery: 'unavailable' },
      { selected: { case_id: id(4), customer_id: id(3), state: 'archived' } },
    ]) {
      const { controller, unmount } = setup({
        manualBases: { ...page(), selected: basis },
        ...override,
      });
      expect(screen.getByRole('button', { name: 'Import manual evidence' }).disabled).toBe(true);
      expect(screen.getByRole('radio').disabled).toBe(true);
      expect(screen.getByText(`Full terms for ${basis.policy_id}`)).toBeTruthy();
      fireEvent.submit(form());
      expect(controller.createManualEvidence).not.toHaveBeenCalled();
      if (override.manualRecovery === 'unavailable') {
        fireEvent.click(screen.getByRole('button', { name: 'Recheck manual evidence recovery' }));
        expect(controller.recheckManualStorage).toHaveBeenCalledExactlyOnceWith();
        expect(controller.refreshManualBases).not.toHaveBeenCalled();
      }
      unmount();
    }
  });
});

describe('manual file-reselection recovery', () => {
  it('shows frozen metadata, exact pins, hash and case; only an explicit selected file can replay', () => {
    const { controller, container } = setup({ manualPending: pending });
    const recovery = screen.getByRole('region', { name: 'Manual import awaiting confirmation' });
    for (const value of [
      hostile,
      'Original import',
      'Original author',
      pending.case_id,
      pending.customer_id,
      pending.artifact_sha256,
      pending.artifact_size_bytes_decimal,
      ...Object.values(pins),
    ])
      expect(recovery.textContent).toContain(value);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByLabelText('Source name')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Replay saved manual import' }).disabled).toBe(true);
    const file = new File(['Exact original bytes'], 'original.txt');
    fireEvent.change(screen.getByLabelText('Reselect original file'), {
      target: { files: [file] },
    });
    expect(controller.replayManualEvidence).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Replay saved manual import' }));
    expect(controller.replayManualEvidence).toHaveBeenCalledExactlyOnceWith(file);
    expect(screen.getByLabelText('Reselect original file').value).toBe('');
    expect(screen.getByRole('button', { name: 'Replay saved manual import' }).disabled).toBe(true);
  });

  it('requires original case/customer selection and ready shared lanes before replay; recovery remains visible without a selected case', () => {
    for (const override of [
      { selected: null },
      { selected: { case_id: id(9), customer_id: id(3) } },
      { selected: { case_id: id(4), customer_id: id(9) } },
      { sending: true },
      { manualRecovery: 'unavailable' },
      { recovery: 'unknown' },
      { subjectRecovery: 'unknown' },
      { pending: { request_id: id(9) } },
      { subjectPending: { request_id: id(9) } },
      { reviewPending: { request_id: id(9) } },
      { reviewRecovery: 'unavailable' },
    ]) {
      const { controller, unmount } = setup({ manualPending: pending, ...override });
      expect(
        screen.getByRole('region', { name: 'Manual import awaiting confirmation' }),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Replay saved manual import' }).disabled).toBe(
        true,
      );
      expect(screen.getByLabelText('Reselect original file').disabled).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Replay saved manual import' }));
      expect(controller.replayManualEvidence).not.toHaveBeenCalled();
      if (override.selected === null)
        expect(screen.queryByRole('region', { name: 'Current source terms' })).toBeNull();
      unmount();
    }
  });

  it('requires explicit discard confirmation and explains that a server commit is not undone', () => {
    const { controller } = setup({ manualPending: pending });
    fireEvent.click(screen.getByRole('button', { name: 'Discard saved manual import' }));
    expect(controller.discardManualEvidence).not.toHaveBeenCalled();
    const confirmation = screen.getByRole('region', { name: 'Discard local manual recovery?' });
    expect(confirmation.textContent).toContain(
      'cannot undo an import that may already have committed',
    );
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Keep saved manual import' }));
    expect(screen.queryByRole('region', { name: 'Discard local manual recovery?' })).toBeNull();
    expect(controller.discardManualEvidence).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard saved manual import' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard manual recovery' }));
    expect(controller.discardManualEvidence).toHaveBeenCalledExactlyOnceWith();
  });

  it('clears local file and confirmation state on auth, identity, case, pending transitions and remount', () => {
    const changes = [
      { auth: 'expired' },
      { session: { principal_id: id(9), session_id: id(8), generation: 1 } },
      { selected: { case_id: id(9), customer_id: id(3), state: 'open' } },
      { manualPending: pending },
    ];
    for (const change of changes) {
      const { update, controller, unmount } = setup({
        manualBases: { ...page(), selected: basis },
      });
      fill();
      fireEvent.click(confirmation());
      update(change);
      if (!change.manualPending) {
        expect(screen.getByLabelText('Source name').value).toBe('');
        expect(screen.getByLabelText('Inert source file').value).toBe('');
        expect(confirmation().checked).toBe(false);
      } else {
        expect(screen.getByLabelText('Reselect original file').value).toBe('');
        expect(screen.getByRole('button', { name: 'Replay saved manual import' }).disabled).toBe(
          true,
        );
      }
      expect(controller.createManualEvidence).not.toHaveBeenCalled();
      expect(controller.replayManualEvidence).not.toHaveBeenCalled();
      unmount();
    }
    setup({ manualBases: { ...page(), selected: basis } });
    expect(screen.getByLabelText('Source name').value).toBe('');
    expect(confirmation().checked).toBe(false);
  });

  it('blocks malformed local recovery display without submitting or silently discarding it', () => {
    const { controller } = setup({ manualPending: { ...pending, command: '{}' } });
    expect(screen.getByRole('alert').textContent).toContain('cannot be displayed safely');
    expect(screen.getByRole('button', { name: 'Replay saved manual import' }).disabled).toBe(true);
    expect(controller.replayManualEvidence).not.toHaveBeenCalled();
    expect(controller.discardManualEvidence).not.toHaveBeenCalled();
  });

  it('uses labelled native keyboard controls and existing theme tokens while showing exact confirmed receipt values', () => {
    const receipt = {
      evidence_id: id(10),
      capture_id: id(11),
      artifact_sha256: 'c'.repeat(64),
      envelope_digest: 'e'.repeat(64),
      availability: 'available',
      custody_revision_decimal: '9223372036854775807',
      deletion_epoch_decimal: '0',
      expires_at: null,
    };
    for (const theme of ['light', 'dark']) {
      document.documentElement.dataset.theme = theme;
      const { container, unmount } = setup({
        manualBases: { ...page(), selected: basis },
        manualReceipt: receipt,
      });
      const radio = screen.getByRole('radio');
      radio.focus();
      expect(document.activeElement).toBe(radio);
      confirmation().focus();
      expect(document.activeElement).toBe(confirmation());
      expect(screen.getByRole('status').textContent).toContain('9223372036854775807');
      expect(screen.getByRole('status').textContent).toContain(id(10));
      expect(container.querySelector('.panel')).toBeTruthy();
      expect(
        [...container.querySelectorAll('[style]')].every(
          (node) => !node.style.color && !node.style.background,
        ),
      ).toBe(true);
      unmount();
    }
    delete document.documentElement.dataset.theme;
  });
});
