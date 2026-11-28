import React, { useState } from 'react';
import { reportWorkspaceRecoveryBlocks } from './protocol.js';
export function ReviewActions({ controller, state }) {
  const [operation, setOperation] = useState(''),
    [audience, setAudience] = useState(''),
    [reason, setReason] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [discard, setDiscard] = useState(false);
  if (state.auth !== 'ready' || state.reviewRecovery == null) return null;
  const pending = state.reviewPending,
    detail = state.draftDetail,
    row = state.drafts?.selected;
  const selected = state.selected;
  const ready =
    detail?.status === 'ready' &&
    row &&
    state.drafts.status === 'ready' &&
    state.drafts.items.includes(row) &&
    detail.value?.draft_id === row.draft_id &&
    detail.value.draft_digest === row.draft_digest &&
    detail.value.evidence_set_digest === row.evidence_set_digest &&
    detail.value.analysis_revision_decimal === row.analysis_revision_decimal;
  const receipt = state.reviewReceipt?.case_id === selected?.case_id ? state.reviewReceipt : null;
  const own =
    ready &&
    detail.mode === 'content' &&
    detail.value.contributor_principal_ids?.includes(state.session.principal_id);
  const activeOperation = pending?.operation || operation;
  const currentAudience = pending?.audience ?? (audience || null);
  const actionable =
    ready &&
    selected?.state !== 'archived' &&
    (activeOperation === 'submit'
      ? detail.value.state === 'proposed' && detail.mode === 'content'
      : ['accept', 'reject'].includes(activeOperation) &&
        detail.value.state === 'in_review' &&
        !own &&
        (activeOperation === 'reject' || detail.mode === 'content'));
  const recoveryScope =
    pending &&
    selected?.case_id === pending.case_id &&
    selected?.customer_id === pending.customer_id;
  const blocked =
    reportWorkspaceRecoveryBlocks(state) ||
    state.sending ||
    state.reviewRecovery !== 'ready' ||
    !!state.pending ||
    !!state.subjectPending ||
    !!state.manualPending ||
    !!state.offlinePending ||
    !!state.authoringPending ||
    (state.authoringRecovery != null && state.authoringRecovery !== 'ready') ||
    (state.offlineRecovery != null && state.offlineRecovery !== 'ready') ||
    state.recovery !== 'ready' ||
    state.subjectRecovery !== 'ready' ||
    state.manualRecovery !== 'ready';
  const canSend =
    !blocked &&
    (pending ? recoveryScope : actionable) &&
    confirmed &&
    (activeOperation === 'submit' || currentAudience !== null) &&
    (activeOperation !== 'reject' || !!reason.trim());
  function input() {
    return {
      audience: activeOperation === 'submit' ? null : currentAudience,
      reason: activeOperation === 'submit' || !reason.trim() ? null : reason,
      confirmed,
    };
  }
  return (
    <section className="panel review-actions" aria-labelledby="review-action-heading">
      <h2 id="review-action-heading">Draft review action</h2>
      <p className="muted">
        Keep your original reason if you reload: recovery does not store review notes.
      </p>
      <p>
        Choose the exact draft, inspect its guarded content and submit it for independent review.
        The server checks current grants, source rights and revision pins for every action.
      </p>
      {receipt && (
        <section aria-label="Confirmed draft action">
          <h3>Confirmed draft action</h3>
          <dl>
            {Object.entries(receipt).map(([key, value]) => (
              <React.Fragment key={key}>
                <dt>{key.replaceAll('_', ' ')}</dt>
                <dd>{value === null ? 'Not published' : String(value)}</dd>
              </React.Fragment>
            ))}
          </dl>
          <p>A snapshot identity does not grant export or download access.</p>
        </section>
      )}
      {state.reviewRecovery === 'unavailable' && (
        <div className="error" role="alert">
          <p>Draft action recovery is unavailable. Keep the original intent and recheck storage.</p>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.recheckReviewStorage()}
          >
            Recheck draft recovery
          </button>
        </div>
      )}
      {pending ? (
        <>
          <h3>Unconfirmed original draft action</h3>
          <dl>
            {[
              'case_id',
              'draft_id',
              'analysis_revision_decimal',
              'draft_digest',
              'evidence_set_digest',
              'operation',
              'audience',
              'request_id',
              'body_sha256',
            ].map((key) => (
              <React.Fragment key={key}>
                <dt>{key.replaceAll('_', ' ')}</dt>
                <dd>{pending[key] ?? 'Not applicable'}</dd>
              </React.Fragment>
            ))}
          </dl>
          <p>
            The operation may already have committed. Replay preserves its exact original pins and
            keys. Reenter the original reason if one was supplied; it is not stored here.
          </p>
          {!recoveryScope && <p>Select the original case shown above before replay.</p>}
        </>
      ) : (
        <>
          <label htmlFor="review-operation">Draft action</label>
          <select
            id="review-operation"
            value={operation}
            disabled={state.sending}
            onChange={(e) => {
              setOperation(e.target.value);
              setConfirmed(false);
              setReason('');
              setAudience('');
            }}
          >
            <option value="">Choose an action</option>
            <option value="submit">Submit for review</option>
            <option value="accept">Accept and publish snapshot</option>
            <option value="reject">Reject draft</option>
          </select>
          {!ready && (
            <p>Select a listed draft and load guarded metadata or content before acting.</p>
          )}
          {ready && own && activeOperation !== 'submit' && (
            <p>
              An independent reviewer is required; a contributor cannot accept or reject this draft.
            </p>
          )}
          {ready && !actionable && activeOperation && (
            <p>
              The current draft state or loaded detail does not support this action. Submit/accept
              require guarded content; rejection can use guarded metadata.
            </p>
          )}
        </>
      )}
      {activeOperation && activeOperation !== 'submit' && (
        <>
          {!pending && (
            <>
              <label htmlFor="review-audience">Review audience</label>
              <select
                id="review-audience"
                value={audience}
                disabled={state.sending}
                onChange={(e) => {
                  setAudience(e.target.value);
                  setConfirmed(false);
                }}
              >
                <option value="">Choose an audience</option>
                <option value="internal">Internal</option>
                <option value="customer">Customer</option>
              </select>
            </>
          )}
          <label htmlFor="review-reason">
            {pending
              ? 'Exact original reason (if supplied)'
              : activeOperation === 'reject'
                ? 'Reason for rejection'
                : 'Review note (optional)'}
          </label>
          <textarea
            id="review-reason"
            value={reason}
            rows={3}
            maxLength={8000}
            disabled={state.sending}
            onChange={(e) => {
              setReason(e.target.value);
              setConfirmed(false);
            }}
          />
        </>
      )}
      {activeOperation && (
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            disabled={state.sending}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          {pending
            ? 'I confirm replay of this exact original action.'
            : 'I have inspected this exact draft and confirm the selected action and audience.'}
        </label>
      )}
      <div className="actions">
        <button
          type="button"
          disabled={!canSend}
          onClick={() => {
            const commandInput = input();
            setConfirmed(false);
            if (pending) controller.replayReviewAction(commandInput);
            else controller.createReviewAction(operation, commandInput);
          }}
        >
          {state.sending
            ? 'Awaiting draft confirmation…'
            : pending
              ? 'Replay original draft action'
              : 'Send draft action'}
        </button>
        {pending && (
          <button type="button" disabled={state.sending} onClick={() => setDiscard(true)}>
            Discard local draft recovery
          </button>
        )}
      </div>
      {pending && discard && (
        <div className="recovery">
          <p>
            Discard only removes local recovery. It cannot undo a submitted review, decision or
            published snapshot.
          </p>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => {
              setConfirmed(false);
              setDiscard(false);
              setReason('');
              setOperation('');
              setAudience('');
              controller.discardReviewAction();
            }}
          >
            Confirm discard draft recovery
          </button>
          <button type="button" onClick={() => setDiscard(false)}>
            Keep original recovery
          </button>
        </div>
      )}
    </section>
  );
}
