import React from 'react';
import {
  reportContextRecoveryBlocks,
  reportBindingRecoveryBlocks,
  reportCandidateRecoveryBlocks,
  reportExportRecoveryBlocks,
} from './protocol.js';

const relations = [
  ['relevant_to', 'Relevant to'],
  ['suspected_on', 'Suspected on'],
  ['discovered_on', 'Discovered on'],
  ['confirmed_on', 'Confirmed on'],
];
const strong = (relation) => ['discovered_on', 'confirmed_on'].includes(relation);
const eligible = (citation, asset) =>
  citation.asset_id === asset &&
  ['local_static', 'manual_import', 'analyst_observation'].includes(citation.source_type);

function ProposalForm({ context, snapshot, pending, blocked, current, controller }) {
  const [asset, setAsset] = React.useState('');
  const [relation, setRelation] = React.useState('');
  const [selected, setSelected] = React.useState([]);
  const [error, setError] = React.useState('');
  const citations = snapshot.content?.citations ?? [];
  const replay = pending?.operation === 'propose';
  const valid =
    !!asset &&
    !!relation &&
    (!strong(relation) ||
      (selected.length > 0 &&
        selected.every((id) => citations.some((c) => c.id === id && eligible(c, asset)))));
  const submit = (event) => {
    event.preventDefault();
    if (!valid) {
      setError('Select an asset, relation and qualifying citations when required.');
      return;
    }
    setError('');
    const input = { asset_id: asset, relation, supporting_citation_ids: selected };
    if (replay) controller.replayReportAssociation(input);
    else controller.proposeReportAssociation(input);
  };
  return (
    <form aria-label="Propose asset association" onSubmit={submit}>
      <h3>Propose asset association</h3>
      <p>
        Choose an asset by ID and explicitly select citations. A proposal requires independent
        review and does not create a binding.
      </p>
      {!current && !replay && (
        <p role="status">Refresh contexts and open the exact current revision before proposing.</p>
      )}
      {replay && <p>Reconstruct the original choices to replay the saved request.</p>}
      <fieldset disabled={blocked || (!current && !replay)}>
        <legend>Proposal</legend>
        <label>
          Asset
          <select
            value={asset}
            onChange={(event) => {
              setAsset(event.target.value);
              setSelected([]);
            }}
          >
            <option value="">Select an asset</option>
            {context.assets.map((item) => (
              <option key={item.asset_id} value={item.asset_id}>
                {item.asset_id} · {item.type} · {item.hostname || 'No hostname'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Relation
          <select
            value={relation}
            onChange={(event) => {
              setRelation(event.target.value);
              setSelected([]);
            }}
          >
            <option value="">Select a relation</option>
            {relations.map(([value, title]) => (
              <option key={value} value={value}>
                {title}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>Supporting citations</legend>
          {citations.length === 0 && <p>No citations are recorded in this snapshot.</p>}
          {citations.map((citation) => {
            const allowed = !strong(relation) || eligible(citation, asset);
            return (
              <label key={citation.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(citation.id)}
                  disabled={!allowed}
                  onChange={(event) =>
                    setSelected((previous) =>
                      event.target.checked
                        ? citations
                            .filter((item) => previous.includes(item.id) || item.id === citation.id)
                            .map((item) => item.id)
                        : previous.filter((id) => id !== citation.id),
                    )
                  }
                />
                Citation {citation.id} · {citation.source_type}
                {citation.asset_id ? ` · ${citation.asset_id}` : ' · no asset'}
              </label>
            );
          })}
        </fieldset>
      </fieldset>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={blocked || (!current && !replay) || !valid}>
        {replay ? 'Replay original proposal' : 'Propose association'}
      </button>
    </form>
  );
}

function DecisionForm({ pending, detail, blocked, controller }) {
  const [decision, setDecision] = React.useState('');
  const [audience, setAudience] = React.useState('');
  const [reason, setReason] = React.useState('');
  const replay = pending?.operation === 'decision';
  const canSubmit =
    !blocked &&
    !!decision &&
    !!audience &&
    !!reason.trim() &&
    (replay ||
      (detail.header.recorded_decision === 'pending' &&
        detail.header.recorded_status === 'pending'));
  function submit(event) {
    event.preventDefault();
    if (!canSubmit) return;
    const input = { decision, audience, reason };
    if (replay) controller.replayReportAssociation(input);
    else controller.decideReportAssociation(input);
  }
  return (
    <form aria-label="Review asset association" onSubmit={submit}>
      <h4>Independent decision</h4>
      <p>
        The server checks reviewer independence and current rights. A decision does not create a
        binding.
      </p>
      {replay && <p>Reconstruct the original decision to replay the saved request.</p>}
      <fieldset
        disabled={
          blocked ||
          (!replay &&
            (detail.header.recorded_decision !== 'pending' ||
              detail.header.recorded_status !== 'pending'))
        }
      >
        <legend>Review</legend>
        <label>
          Decision
          <select value={decision} onChange={(event) => setDecision(event.target.value)}>
            <option value="">Select a decision</option>
            <option value="accepted">Accept</option>
            <option value="rejected">Reject</option>
          </select>
        </label>
        <label>
          Audience
          <select value={audience} onChange={(event) => setAudience(event.target.value)}>
            <option value="">Select an audience</option>
            <option value="internal">Internal</option>
            <option value="customer">Customer</option>
          </select>
        </label>
        <label>
          Reason
          <textarea value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
      </fieldset>
      <button type="submit" disabled={!canSubmit}>
        {replay ? 'Replay original decision' : 'Submit decision'}
      </button>
    </form>
  );
}

export function ReportAssociationPanel({ state, controller }) {
  const page = state.reportAssociations;
  if (!page || state.auth !== 'ready') return null;
  const snapshot =
    state.approvedAnalysisDetail?.status === 'ready' ? state.approvedAnalysisDetail.value : null;
  const detailState = state.reportAssociationDetail ?? { status: 'idle', value: null };
  const pending = state.reportAssociationPending;
  const selected = page.selected;
  const head = detailState.value?.header;
  const detail =
    detailState.status === 'ready' &&
    head &&
    ((selected &&
      head.proposal_id === selected.proposal_id &&
      head.proposal_digest === selected.proposal_digest &&
      head.citation_set_digest === selected.citation_set_digest) ||
      (pending?.operation === 'decision' &&
        head.proposal_id === pending.proposal_id &&
        head.proposal_digest === pending.proposal_digest &&
        head.citation_set_digest === pending.citation_set_digest)) &&
    head.snapshot_id === snapshot?.snapshot_id &&
    head.snapshot_content_digest === snapshot?.content_digest
      ? detailState.value
      : null;
  const context =
    state.reportContextDetail?.status === 'ready' ? state.reportContextDetail.value : null;
  const contextSelected = state.reportContexts?.selected;
  const listed =
    state.reportContexts?.status === 'ready' &&
    state.reportContexts.items?.find(
      (item) =>
        item.report_context_id === context?.report_context_id &&
        item.revision_decimal === context?.revision_decimal &&
        item.authority_digest === context?.authority_digest &&
        item.context_digest === context?.context_digest,
    );
  const current =
    !!context &&
    !!contextSelected &&
    !!listed &&
    contextSelected.report_context_id === context.report_context_id &&
    contextSelected.revision_decimal === context.revision_decimal &&
    contextSelected.authority_digest === context.authority_digest &&
    contextSelected.context_digest === context.context_digest &&
    context.revision_decimal === context.current_revision_decimal;
  const pendingContext =
    pending?.operation === 'propose' &&
    context &&
    context.report_context_id === pending.report_context_id &&
    context.revision_decimal === pending.context_revision_decimal &&
    context.authority_digest === pending.context_authority_digest &&
    context.context_digest === pending.context_digest;
  const canRead = !!state.selected && !!snapshot;
  const pendingMatches =
    !pending ||
    (pending.case_id === state.selected?.case_id &&
      pending.customer_id === state.selected?.customer_id &&
      pending.snapshot_id === snapshot?.snapshot_id &&
      pending.snapshot_content_digest === snapshot?.content_digest);
  const pendingDecision =
    pending?.operation === 'decision' &&
    detail &&
    pendingMatches &&
    head.proposal_id === pending.proposal_id &&
    head.proposal_digest === pending.proposal_digest &&
    head.citation_set_digest === pending.citation_set_digest &&
    head.report_context_id === pending.report_context_id &&
    head.context_revision_decimal === pending.context_revision_decimal &&
    head.asset_kind === pending.asset_kind &&
    detail.context_digest === pending.context_digest &&
    detail.context_authority_digest === pending.context_authority_digest;
  const blocked =
    !canRead ||
    state.sending ||
    state.selected?.state === 'archived' ||
    state.reportAssociationRecovery !== 'ready' ||
    !pendingMatches ||
    reportContextRecoveryBlocks(state) ||
    reportBindingRecoveryBlocks(state) ||
    reportCandidateRecoveryBlocks(state) ||
    reportExportRecoveryBlocks(state);
  const rows = (page.items ?? []).filter(
    (item) =>
      item.snapshot_id === snapshot?.snapshot_id &&
      item.snapshot_content_digest === snapshot?.content_digest,
  );
  return (
    <section className="panel association-panel" aria-labelledby="asset-associations-heading">
      <div className="panel-heading">
        <h2 id="asset-associations-heading">Asset associations</h2>
        <button
          type="button"
          disabled={!canRead || state.sending || page.status === 'loading'}
          onClick={() => controller.refreshReportAssociations()}
        >
          Refresh proposals
        </button>
      </div>
      {!snapshot && <p>Open an approved analysis to inspect or propose associations.</p>}
      {page.status === 'loading' && <p role="status">Loading proposals…</p>}
      {['error', 'unavailable'].includes(page.status) && (
        <div className="error" role="alert">
          <p>{page.error || 'Proposals are unavailable.'}</p>
          <button
            type="button"
            disabled={!canRead || state.sending}
            onClick={() => controller.refreshReportAssociations()}
          >
            Retry proposals
          </button>
        </div>
      )}
      {page.status === 'ready' && !rows.length && (
        <p role="status">No proposals for this analysis on this page.</p>
      )}
      {page.status === 'ready' && !!rows.length && (
        <div
          className="table-scroll"
          role="region"
          aria-label="Scrollable association proposals"
          tabIndex={0}
        >
          <table>
            <caption>Case-readable proposals for the selected snapshot</caption>
            <thead>
              <tr>
                <th scope="col">Proposal</th>
                <th scope="col">Asset ID</th>
                <th scope="col">Relation</th>
                <th scope="col">Recorded decision</th>
                <th scope="col">Recorded status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.proposal_id} aria-selected={row.proposal_id === selected?.proposal_id}>
                  <td>
                    <button
                      type="button"
                      className="case-open"
                      disabled={!canRead || state.sending}
                      aria-label={`Open proposal ${row.proposal_id}`}
                      onClick={() => controller.openReportAssociation(row)}
                    >
                      {row.proposal_id}
                    </button>
                  </td>
                  <td>{row.asset_id}</td>
                  <td>{row.relation}</td>
                  <td>{row.recorded_decision}</td>
                  <td>{row.recorded_status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav className="pagination" aria-label="Association proposal pages">
        <button
          type="button"
          disabled={!canRead || state.sending || !page.history?.length || page.status === 'loading'}
          onClick={() => controller.previousReportAssociations()}
        >
          Previous
        </button>
        <button
          type="button"
          disabled={!canRead || state.sending || page.status !== 'ready' || !page.next_after}
          onClick={() => controller.nextReportAssociations()}
        >
          Next
        </button>
      </nav>
      {pending && (
        <section aria-label="Association request recovery">
          <h3>Pending association request</h3>
          <p>
            Inputs are not stored; reconstruct them to replay or explicitly discard the request.
          </p>
          <button
            type="button"
            disabled={
              !canRead ||
              state.sending ||
              state.reportAssociationRecovery !== 'ready' ||
              !pendingMatches ||
              reportContextRecoveryBlocks(state)
            }
            onClick={() => controller.openReportAssociationRecovery()}
          >
            Load original association
          </button>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.discardReportAssociation()}
          >
            Discard pending association
          </button>
        </section>
      )}
      {state.reportAssociationRecovery !== 'ready' && (
        <section>
          <p className="error" role="status">
            Association recovery storage must be checked before sending.
          </p>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.recheckReportAssociationStorage()}
          >
            Recheck association storage
          </button>
        </section>
      )}
      {state.reportAssociationReceipt && (
        <p role="status">Association request saved. Refresh proposals to inspect recorded state.</p>
      )}
      {(selected || detailState.status === 'loading' || detail) && (
        <section aria-label="Selected association proposal">
          <h3>Selected association proposal</h3>
          {detailState.status === 'loading' && <p role="status">Loading proposal detail…</p>}
          {['error', 'unavailable', 'conflict'].includes(detailState.status) && (
            <div className="error" role="alert">
              <p>{detailState.error || 'Proposal detail is unavailable.'}</p>
              {selected && (
                <button
                  type="button"
                  disabled={!canRead || state.sending}
                  onClick={() => controller.openReportAssociation(selected)}
                >
                  Retry proposal
                </button>
              )}
            </div>
          )}
          {detail && (
            <>
              <dl>
                <dt>Proposal ID</dt>
                <dd>{head.proposal_id}</dd>
                <dt>Proposal digest</dt>
                <dd>{head.proposal_digest}</dd>
                <dt>Citation set digest</dt>
                <dd>{head.citation_set_digest}</dd>
                <dt>Context revision</dt>
                <dd>{head.context_revision_decimal}</dd>
                <dt>Relation</dt>
                <dd>
                  {relations.find(([value]) => value === head.relation)?.[1] ?? head.relation}
                </dd>
                <dt>Recorded decision</dt>
                <dd>{head.recorded_decision}</dd>
                <dt>Recorded status</dt>
                <dd>{head.recorded_status}</dd>
                <dt>Asset ID</dt>
                <dd>{detail.asset.asset_id}</dd>
                <dt>Asset type</dt>
                <dd>{detail.asset.asset_kind}</dd>
                <dt>Hostname</dt>
                <dd>{detail.asset.hostname || 'Not recorded'}</dd>
                <dt>IP address</dt>
                <dd>{detail.asset.ip || 'Not recorded'}</dd>
                <dt>Operating system</dt>
                <dd>{detail.asset.os || 'Not recorded'}</dd>
                <dt>Context digest</dt>
                <dd>{detail.context_digest}</dd>
                <dt>Context authority digest</dt>
                <dd>{detail.context_authority_digest}</dd>
              </dl>
              <h4>Supporting citations</h4>
              {detail.supporting_citation_ids.length ? (
                <ul>
                  {detail.supporting_citation_ids.map((id) => (
                    <li key={id}>{id}</li>
                  ))}
                </ul>
              ) : (
                <p>No citations selected.</p>
              )}
              {(!pending || pendingDecision) && (
                <DecisionForm
                  key={`${head.proposal_id}:${head.proposal_digest}`}
                  pending={pending}
                  detail={detail}
                  controller={controller}
                  blocked={blocked}
                />
              )}
            </>
          )}
          <button
            type="button"
            disabled={!canRead || state.sending}
            onClick={() => controller.closeReportAssociation()}
          >
            Close proposal
          </button>
        </section>
      )}
      {canRead && context && ((!pending && current) || (pendingContext && pendingMatches)) && (
        <ProposalForm
          key={`${snapshot.snapshot_id}:${context.report_context_id}:${context.revision_decimal}`}
          context={context}
          snapshot={snapshot}
          pending={pending}
          current={current}
          controller={controller}
          blocked={blocked}
        />
      )}
      {canRead && !pending && !current && (
        <p>
          Open an owned current context to propose an association. Reviewers can inspect proposals
          without owning a context.
        </p>
      )}
    </section>
  );
}
