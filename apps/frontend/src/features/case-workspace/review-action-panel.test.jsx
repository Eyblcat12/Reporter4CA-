import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReviewActions } from './ReviewActions.jsx';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const row = {
  draft_id: id(5),
  analysis_unit_id: id(6),
  analysis_revision_decimal: '9223372036854775807',
  draft_digest: 'a'.repeat(64),
  evidence_set_digest: 'b'.repeat(64),
  recorded_state: 'proposed',
  created_at: '2027-01-01T00:00:00Z',
};
const detail = {
  draft_id: row.draft_id,
  draft_digest: row.draft_digest,
  evidence_set_digest: row.evidence_set_digest,
  analysis_revision_decimal: row.analysis_revision_decimal,
  state: 'proposed',
  contributor_principal_ids: [id(9)],
};
function setup(patch = {}) {
  const controller = Object.fromEntries(
    ['createReviewAction', 'replayReviewAction', 'recheckReviewStorage', 'discardReviewAction'].map(
      (name) => [name, vi.fn()],
    ),
  );
  const state = {
    auth: 'ready',
    session: { principal_id: id(2) },
    selected: { case_id: id(4), customer_id: id(3), state: 'open' },
    drafts: { status: 'ready', items: [row], selected: row },
    draftDetail: { status: 'ready', mode: 'content', value: detail },
    reviewRecovery: 'ready',
    reviewPending: null,
    reviewReceipt: null,
    pending: null,
    subjectPending: null,
    manualPending: null,
    recovery: 'ready',
    subjectRecovery: 'ready',
    manualRecovery: 'ready',
    sending: false,
    ...patch,
  };
  const result = render(<ReviewActions controller={controller} state={state} />);
  return {
    controller,
    state,
    ...result,
    update: (patch) =>
      result.rerender(<ReviewActions controller={controller} state={{ ...state, ...patch }} />),
  };
}
afterEach(cleanup);
const choose = (op) =>
  fireEvent.change(screen.getByLabelText('Draft action'), { target: { value: op } });
const confirm = () => fireEvent.click(screen.getByRole('checkbox'));
describe('explicit guarded review actions', () => {
  it('resets fresh-action consent and dialog state after explicit discard with unchanged workspace identity', () => {
    const { state, controller, rerender } = setup({
      draftDetail: { status: 'ready', mode: 'content', value: { ...detail, state: 'in_review' } },
    });
    choose('accept');
    fireEvent.change(screen.getByLabelText('Review audience'), { target: { value: 'customer' } });
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Send draft action' }));
    const pending = {
      ...row,
      case_id: id(4),
      customer_id: id(3),
      operation: 'accept',
      audience: 'customer',
      request_id: id(8),
      body_sha256: 'c'.repeat(64),
    };
    const sameKey = `review:${state.session.principal_id}:${state.selected.case_id}:${row.draft_id}:ready:content:in_review`;
    rerender(
      <ReviewActions
        key={sameKey}
        controller={controller}
        state={{ ...state, reviewPending: pending }}
      />,
    );
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Discard local draft recovery' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard draft recovery' }));
    rerender(
      <ReviewActions
        key={sameKey}
        controller={controller}
        state={{ ...state, reviewPending: null }}
      />,
    );
    expect(screen.getByLabelText('Draft action').value).toBe('');
    expect(screen.getByRole('button', { name: 'Send draft action' }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Confirm discard draft recovery' })).toBeNull();
  });

  it('requires explicit action+confirmation, sends once and resets confirmation', () => {
    const { controller } = setup();
    expect(screen.getByRole('button', { name: 'Send draft action' }).disabled).toBe(true);
    choose('submit');
    expect(screen.getByRole('button', { name: 'Send draft action' }).disabled).toBe(true);
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Send draft action' }));
    expect(controller.createReviewAction).toHaveBeenCalledWith('submit', {
      audience: null,
      reason: null,
      confirmed: true,
    });
    expect(screen.getByRole('checkbox').checked).toBe(false);
    expect(screen.getByRole('button', { name: 'Send draft action' }).disabled).toBe(true);
  });
  it('requires explicit audience for acceptance and resets confirmation if note or audience changes', () => {
    setup({
      draftDetail: { status: 'ready', mode: 'content', value: { ...detail, state: 'in_review' } },
    });
    choose('accept');
    confirm();
    expect(screen.getByRole('button', { name: 'Send draft action' }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Review audience'), { target: { value: 'customer' } });
    expect(screen.getByRole('checkbox').checked).toBe(false);
    confirm();
    expect(screen.getByRole('button', { name: 'Send draft action' }).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Review note (optional)'), {
      target: { value: 'Additional review note' },
    });
    expect(screen.getByRole('checkbox').checked).toBe(false);
  });
  it('allows explicit rejection from guarded metadata but requires a nonblank reason', () => {
    const { controller } = setup({
      draftDetail: { status: 'ready', mode: 'metadata', value: { ...detail, state: 'in_review' } },
    });
    choose('reject');
    fireEvent.change(screen.getByLabelText('Review audience'), { target: { value: 'internal' } });
    confirm();
    expect(screen.getByRole('button', { name: 'Send draft action' }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason for rejection'), {
      target: { value: 'Insufficient sources' },
    });
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Send draft action' }));
    expect(controller.createReviewAction).toHaveBeenCalledWith('reject', {
      audience: 'internal',
      reason: 'Insufficient sources',
      confirmed: true,
    });
  });
  it.each(['accept', 'reject'])(
    'blocks known contributor %s without treating an index row as permission',
    (op) => {
      setup({
        session: { principal_id: id(9) },
        draftDetail: { status: 'ready', mode: 'content', value: { ...detail, state: 'in_review' } },
      });
      choose(op);
      fireEvent.change(screen.getByLabelText('Review audience'), { target: { value: 'customer' } });
      if (op === 'reject')
        fireEvent.change(screen.getByLabelText('Reason for rejection'), {
          target: { value: 'Reason' },
        });
      confirm();
      expect(screen.getByRole('button', { name: 'Send draft action' }).disabled).toBe(true);
      expect(screen.getByText(/An independent reviewer is required/)).toBeTruthy();
    },
  );
  it('retains the original reason in memory across lost-response recovery and requires fresh replay confirmation', () => {
    const { controller, update } = setup({
      draftDetail: { status: 'ready', mode: 'metadata', value: { ...detail, state: 'in_review' } },
    });
    choose('reject');
    fireEvent.change(screen.getByLabelText('Review audience'), { target: { value: 'customer' } });
    fireEvent.change(screen.getByLabelText('Reason for rejection'), {
      target: { value: 'Private original reason' },
    });
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Send draft action' }));
    const pending = {
      ...row,
      case_id: id(4),
      customer_id: id(3),
      operation: 'reject',
      audience: 'customer',
      request_id: id(8),
      body_sha256: 'c'.repeat(64),
    };
    update({ reviewPending: pending });
    expect(screen.getByLabelText('Exact original reason (if supplied)').value).toBe(
      'Private original reason',
    );
    expect(screen.getByRole('button', { name: 'Replay original draft action' }).disabled).toBe(
      true,
    );
    confirm();
    fireEvent.click(screen.getByRole('button', { name: 'Replay original draft action' }));
    expect(controller.replayReviewAction).toHaveBeenCalledWith({
      audience: 'customer',
      reason: 'Private original reason',
      confirmed: true,
    });
  });
  it('requires original case and explicit two-step local discard without implying server rollback', () => {
    const { controller } = setup({
      reviewPending: {
        ...row,
        case_id: id(99),
        customer_id: id(3),
        operation: 'submit',
        audience: null,
        request_id: id(8),
        body_sha256: 'c'.repeat(64),
      },
    });
    confirm();
    expect(screen.getByRole('button', { name: 'Replay original draft action' }).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discard local draft recovery' }));
    expect(controller.discardReviewAction).not.toHaveBeenCalled();
    expect(screen.getByText(/cannot undo a submitted review/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm discard draft recovery' }));
    expect(controller.discardReviewAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('checkbox').checked).toBe(false);
    expect(screen.queryByRole('button', { name: 'Confirm discard draft recovery' })).toBeNull();
  });
  it('hides foreign-case receipts and clears all review notes when the authenticated UI unmounts', () => {
    const { update } = setup({
      reviewReceipt: { case_id: id(99), snapshot_id: id(80), content_digest: 'c'.repeat(64) },
    });
    expect(screen.queryByRole('region', { name: 'Confirmed draft action' })).toBeNull();
    choose('accept');
    fireEvent.change(screen.getByLabelText('Review note (optional)'), {
      target: { value: 'PRIVATE_NOTE' },
    });
    update({ auth: 'expired' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
