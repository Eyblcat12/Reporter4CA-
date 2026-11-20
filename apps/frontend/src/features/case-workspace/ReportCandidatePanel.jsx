import React from 'react';
import {
  reportContextRecoveryBlocks,
  reportAssociationRecoveryBlocks,
  reportBindingRecoveryBlocks,
  reportExportRecoveryBlocks,
} from './protocol.js';

const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const viewName = (value) =>
  ({ full: 'Full report', server_only: 'Servers only', client_only: 'Clients only' })[value] ??
  value;
const ready = (value) => (value?.status === 'ready' ? value.value : null);
const sameBinding = (a, b) =>
  !!a && !!b && a.binding_id === b.binding_id && a.binding_digest === b.binding_digest;

function Inspection({ state, controller, metadata, preview, blocked, authority }) {
  const [link, setLink] = React.useState(null);
  const [inspected, setInspected] = React.useState(false);
  const target = `${authority}:${metadata.artifact_id}:${metadata.revision_decimal}:${metadata.artifact_sha256}`;
  React.useEffect(() => {
    setInspected(false);
  }, [target, state.sending, preview, state.session, state.context]);
  React.useEffect(() => {
    if (
      !preview?.verified ||
      !(preview.bytes instanceof Uint8Array) ||
      !preview.bytes.length ||
      preview.bytes.length !== metadata.artifact_size_bytes ||
      preview.artifact_id !== metadata.artifact_id ||
      preview.artifact_sha256 !== metadata.artifact_sha256 ||
      preview.revision_decimal !== metadata.revision_decimal ||
      typeof URL.createObjectURL !== 'function'
    )
      return;
    const url = URL.createObjectURL(new Blob([preview.bytes], { type: MIME }));
    setLink({ url, target, preview, session: state.session, context: state.context });
    return () => URL.revokeObjectURL(url);
  }, [
    preview,
    metadata.artifact_size_bytes,
    metadata.artifact_id,
    metadata.artifact_sha256,
    metadata.revision_decimal,
    target,
    state.session,
    state.context,
  ]);
  const usable =
    link?.target === target &&
    link.preview === preview &&
    link.session === state.session &&
    link.context === state.context &&
    !blocked;
  const acknowledge = () => {
    if (usable && inspected) controller.acknowledgeReportCandidate(true);
  };
  const replay = () => {
    if (usable && inspected) controller.replayReportCandidate(true);
  };
  return (
    <section aria-label="Candidate inspection">
      <h4>Inspect exact candidate DOCX</h4>
      {usable && (
        <>
          <p role="status">
            Candidate bytes are hash verified. Open this DOCX in Word and inspect it; hash
            verification is not visual review.
          </p>
          <a href={link.url} download={`report-candidate-${metadata.artifact_id}.docx`}>
            Download candidate DOCX
          </a>
        </>
      )}
      {!usable && preview && (
        <p role="status">Reload the exact candidate bytes before inspection.</p>
      )}
      <label>
        <input
          type="checkbox"
          disabled={!usable || state.sending}
          checked={inspected}
          onChange={(event) => setInspected(event.target.checked)}
        />
        I opened and inspected this exact candidate DOCX
      </label>
      {state.reportCandidatePending?.operation === 'ack' ? (
        <button type="button" disabled={!usable || !inspected} onClick={replay}>
          Replay original candidate request
        </button>
      ) : (
        <button
          type="button"
          disabled={!usable || !inspected || !!state.reportCandidatePending}
          onClick={acknowledge}
        >
          Acknowledge inspected candidate
        </button>
      )}
    </section>
  );
}

export function ReportCandidatePanel({ state, controller }) {
  const page = state.reportBindings;
  if (state.auth !== 'ready' || !page) return null;
  const snapshot = ready(state.approvedAnalysisDetail);
  const selected = page.selected;
  const loaded = ready(state.reportBindingDetail);
  const detail =
    loaded &&
    sameBinding(loaded.header, selected) &&
    loaded.header.snapshot_id === snapshot?.snapshot_id &&
    loaded.header.content_digest === snapshot?.content_digest
      ? loaded
      : null;
  const binding = detail?.binding;
  const exact =
    detail?.header.schema_version === '1.1' &&
    detail.header.binding_contract_version === 'integrated-exact-binding-v2';
  const metadataValue = ready(state.reportCandidateMetadata);
  const metadata =
    metadataValue &&
    detail &&
    sameBinding(metadataValue, detail.header) &&
    metadataValue.snapshot_id === snapshot?.snapshot_id &&
    metadataValue.snapshot_content_digest === snapshot?.content_digest
      ? metadataValue
      : null;
  const preview = ready(state.reportCandidatePreview);
  const pending = state.reportCandidatePending;
  const scopeMatches = !!(
    pending &&
    state.selected &&
    snapshot &&
    pending.case_id === state.selected.case_id &&
    pending.customer_id === state.selected.customer_id &&
    pending.snapshot_id === snapshot.snapshot_id &&
    pending.snapshot_content_digest === snapshot.content_digest
  );
  const otherRecovery =
    reportContextRecoveryBlocks(state) ||
    reportAssociationRecoveryBlocks(state) ||
    reportBindingRecoveryBlocks(state) ||
    reportExportRecoveryBlocks(state) ||
    ['subject', 'manual', 'authoring', 'offline', 'review', ''].some((lane) => {
      const k = lane ? `${lane}Recovery` : 'recovery';
      return (
        !!state[lane ? `${lane}Pending` : 'pending'] || (state[k] != null && state[k] !== 'ready')
      );
    });
  const canRead = !!state.selected && !!snapshot && !state.sending;
  const blocked =
    !canRead ||
    otherRecovery ||
    state.reportCandidateRecovery !== 'ready' ||
    state.selected?.state === 'archived';
  const available = metadata?.status === 'available' && metadata.integrity_outcome === 'verified';
  const authority = `${state.session?.principal_id ?? ''}:${state.context?.workspace_id ?? ''}:${state.selected?.customer_id}:${state.selected?.case_id}:${snapshot?.snapshot_id}:${snapshot?.content_digest}:${selected?.binding_id}:${selected?.binding_digest}`;
  const rows = (page.items ?? []).filter(
    (row) =>
      row.snapshot_id === snapshot?.snapshot_id && row.content_digest === snapshot?.content_digest,
  );
  const receiptValue = state.reportCandidateReceipt;
  const receipt =
    receiptValue &&
    sameBinding(receiptValue, detail?.header) &&
    receiptValue.snapshot_id === snapshot?.snapshot_id &&
    receiptValue.snapshot_content_digest === snapshot?.content_digest
      ? receiptValue
      : null;
  const ack = state.reportCandidateAcknowledgement;
  return (
    <section className="panel candidate-panel" aria-labelledby="report-candidates-heading">
      <div className="panel-heading">
        <h2 id="report-candidates-heading">Report candidates</h2>
        <button
          type="button"
          disabled={!canRead || page.status === 'loading'}
          onClick={() => controller.refreshReportBindings()}
        >
          Refresh report bindings
        </button>
      </div>
      {!snapshot && <p>Open an approved analysis before listing report bindings.</p>}
      {page.status === 'loading' && <p role="status">Loading report bindings…</p>}
      {['error', 'unavailable'].includes(page.status) && (
        <p role="alert">{page.error || 'Report bindings are unavailable. Refresh to retry.'}</p>
      )}
      {rows.length > 0 ? (
        <div className="table-scroll">
          <table>
            <caption>Bindings for the open approved analysis</caption>
            <thead>
              <tr>
                <th scope="col">Binding ID</th>
                <th scope="col">View</th>
                <th scope="col">Status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.binding_id}>
                  <th scope="row">{row.binding_id}</th>
                  <td>{viewName(row.report_type)}</td>
                  <td>
                    {row.recorded_status}
                    {row.schema_version !== '1.1' ? ' · legacy metadata' : ''}
                  </td>
                  <td>
                    <button
                      type="button"
                      disabled={
                        !canRead ||
                        row.schema_version !== '1.1' ||
                        row.binding_contract_version !== 'integrated-exact-binding-v2'
                      }
                      onClick={() => controller.openReportBinding(row)}
                    >
                      Open binding {row.binding_id}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        page.status === 'ready' && <p>No report bindings for this approved analysis.</p>
      )}
      <nav aria-label="Binding pages">
        <button
          type="button"
          disabled={!canRead || !page.history?.length}
          onClick={() => controller.previousReportBindings()}
        >
          Previous bindings
        </button>
        <button
          type="button"
          disabled={!canRead || !page.next_after}
          onClick={() => controller.nextReportBindings()}
        >
          Next bindings
        </button>
      </nav>
      {state.reportBindingDetail?.status === 'loading' && (
        <p role="status">Loading exact binding content…</p>
      )}
      {['error', 'unavailable', 'conflict'].includes(state.reportBindingDetail?.status) && (
        <p role="alert">
          {state.reportBindingDetail.error ||
            'Binding content is unavailable. Open the exact row again.'}
        </p>
      )}
      {detail && (
        <section aria-label="Selected report binding">
          <h3>Selected report binding</h3>
          <dl>
            <dt>Binding ID</dt>
            <dd>{detail.header.binding_id}</dd>
            <dt>Binding digest</dt>
            <dd>{detail.header.binding_digest}</dd>
            <dt>View</dt>
            <dd>{viewName(binding.report_type)}</dd>
            <dt>Audience</dt>
            <dd>{binding.audience}</dd>
            <dt>Language</dt>
            <dd>{binding.language}</dd>
            <dt>Context ID</dt>
            <dd>{detail.header.report_context_id}</dd>
            <dt>Snapshot ID</dt>
            <dd>{detail.header.snapshot_id}</dd>
            <dt>Assets linked</dt>
            <dd>{binding.asset_links?.length ?? 0}</dd>
            <dt>Snapshot selections</dt>
            <dd>{binding.selection?.length ?? 0}</dd>
            <dt>Template</dt>
            <dd>{binding.template_identity?.template_key}</dd>
            <dt>Template SHA256</dt>
            <dd>{binding.template_identity?.template_sha256}</dd>
          </dl>
          {!exact && (
            <p>
              Legacy binding metadata is informational. It cannot prepare an exact-family candidate.
            </p>
          )}
          <button
            type="button"
            disabled={
              blocked ||
              !exact ||
              !!pending ||
              !['proposed', 'validated'].includes(detail.header.recorded_status)
            }
            onClick={() => controller.prepareReportCandidate()}
          >
            Prepare candidate
          </button>
          <button type="button" disabled={!canRead} onClick={() => controller.closeReportBinding()}>
            Close binding
          </button>
        </section>
      )}
      {receipt && (
        <p role="status">
          Candidate registered: {receipt.artifact_id}. Refresh metadata to inspect its current
          lifecycle.
        </p>
      )}
      <button
        type="button"
        disabled={
          !canRead ||
          !exact ||
          (!metadata &&
            !receipt &&
            !(scopeMatches && pending.operation === 'ack' && sameBinding(detail?.header, pending)))
        }
        onClick={() => controller.refreshReportCandidateMetadata()}
      >
        Refresh candidate metadata
      </button>
      {state.reportCandidateMetadata?.status === 'loading' && (
        <p role="status">Loading candidate metadata…</p>
      )}
      {['error', 'unavailable', 'conflict'].includes(state.reportCandidateMetadata?.status) && (
        <p role="alert">
          {state.reportCandidateMetadata.error ||
            'Candidate metadata is unavailable. Refresh it explicitly.'}
        </p>
      )}
      {metadata && (
        <section aria-label="Candidate lifecycle">
          <h3>Candidate lifecycle</h3>
          <dl>
            <dt>Artifact ID</dt>
            <dd>{metadata.artifact_id}</dd>
            <dt>State</dt>
            <dd>{metadata.status}</dd>
            <dt>Integrity</dt>
            <dd>{metadata.integrity_outcome}</dd>
            <dt>SHA256</dt>
            <dd>{metadata.artifact_sha256}</dd>
            <dt>Size in bytes</dt>
            <dd>{metadata.artifact_size_bytes}</dd>
          </dl>
          {!available && (
            <p role="status">
              Candidate is {metadata.status}. Refresh metadata; bytes and acknowledgement are
              unavailable until it is available and verified.
            </p>
          )}
          <button
            type="button"
            disabled={blocked || !available}
            onClick={() => controller.loadReportCandidatePreview()}
          >
            Load candidate DOCX
          </button>
          {state.reportCandidatePreview?.status === 'loading' && (
            <p role="status">Loading and verifying candidate DOCX bytes…</p>
          )}
          {['error', 'unavailable', 'conflict'].includes(state.reportCandidatePreview?.status) && (
            <p role="alert">
              {state.reportCandidatePreview.error ||
                'Candidate bytes could not be verified. Load them again explicitly.'}
            </p>
          )}
          {available && (
            <Inspection
              key={authority}
              state={state}
              controller={controller}
              metadata={metadata}
              preview={preview}
              blocked={blocked}
              authority={authority}
            />
          )}
        </section>
      )}
      {pending && (
        <section aria-label="Pending candidate request">
          <p role="status">
            A candidate {pending.operation} request is pending. A lost response does not prove the
            mutation failed.
          </p>
          <button
            type="button"
            disabled={!scopeMatches || state.sending || state.reportCandidateRecovery !== 'ready'}
            onClick={() => controller.openReportCandidateRecovery()}
          >
            Load original candidate inputs
          </button>
          {pending.operation !== 'ack' && (
            <button
              type="button"
              disabled={blocked || !scopeMatches || !sameBinding(detail?.header, pending)}
              onClick={() => controller.replayReportCandidate()}
            >
              Replay original candidate request
            </button>
          )}
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.discardReportCandidate()}
          >
            Discard pending candidate request
          </button>
        </section>
      )}
      {state.reportCandidateRecovery === 'unavailable' && (
        <p role="alert">
          Candidate recovery storage is unavailable. Recheck it before preparing or acknowledging a
          candidate.
        </p>
      )}
      {(pending || state.reportCandidateRecovery === 'unavailable') && (
        <button
          type="button"
          disabled={state.sending}
          onClick={() => controller.recheckReportCandidateStorage()}
        >
          Recheck candidate recovery storage
        </button>
      )}
      {otherRecovery && (
        <p role="status">
          Resolve the other mutation recovery before preparing or acknowledging a candidate.
        </p>
      )}
      {ack &&
        metadata &&
        ack.artifact_id === metadata.artifact_id &&
        ack.artifact_sha256 === metadata.artifact_sha256 && (
          <section aria-label="Candidate acknowledgement">
            <p role="status">
              Exact candidate acknowledgement recorded. Final export is still a separate action.
            </p>
            <dl>
              <dt>Acknowledgement ID</dt>
              <dd>{ack.acknowledgement_id}</dd>
              <dt>Artifact SHA256</dt>
              <dd>{ack.artifact_sha256}</dd>
            </dl>
          </section>
        )}
    </section>
  );
}
