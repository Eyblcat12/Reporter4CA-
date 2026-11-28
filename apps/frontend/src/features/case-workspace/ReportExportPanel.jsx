import React from 'react';
import {
  reportContextRecoveryBlocks,
  reportAssociationRecoveryBlocks,
  reportBindingRecoveryBlocks,
  reportCandidateRecoveryBlocks,
} from './protocol.js';
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const ready = (value) => (value?.status === 'ready' ? value.value : null);
const view = (value) =>
  ({ full: 'Full report', server_only: 'Servers only', client_only: 'Clients only' })[value] ??
  value;
const terminals = ['restricted', 'blocked', 'failed', 'cancelled', 'expired'];
function exactAcknowledgement(metadata, ack) {
  if (
    !metadata ||
    !ack ||
    metadata.status !== 'available' ||
    metadata.integrity_outcome !== 'verified'
  )
    return false;
  const fields = [
    'artifact_id',
    'artifact_sha256',
    'artifact_size_bytes',
    'binding_id',
    'binding_digest',
    'report_context_id',
    'context_revision_decimal',
    'inventory_context_digest',
    'authority_digest',
    'snapshot_id',
    'snapshot_content_digest',
    'report_type',
    'manifest_digest',
    'render_request_digest',
    'projection_digest',
  ];
  return (
    ack.artifact_revision_decimal === metadata.revision_decimal &&
    fields.every((key) => metadata[key] != null && metadata[key] === ack[key]) &&
    JSON.stringify(metadata.template_identity) === JSON.stringify(ack.template_identity) &&
    metadata.candidate_only === true &&
    metadata.release_certified === false &&
    ack.candidate_only === true &&
    ack.release_certified === false
  );
}
function Download({ state, detail }) {
  const [link, setLink] = React.useState(null);
  const download = ready(state.reportExportDownload);
  const allowed = detail.status === 'ready';
  React.useEffect(() => {
    if (
      !allowed ||
      download?.verified !== true ||
      !(download.bytes instanceof Uint8Array) ||
      !download.bytes.length ||
      download.bytes.length > 25 * 1024 * 1024 ||
      download.export_id !== detail.export_id ||
      download.state_revision_decimal !== detail.state_revision_decimal ||
      download.artifact_sha256 !== detail.artifact_sha256 ||
      typeof URL.createObjectURL !== 'function'
    )
      return;
    const url = URL.createObjectURL(new Blob([download.bytes], { type: MIME }));
    setLink({
      url,
      download,
      detail,
      session: state.session,
      context: state.context,
      selected: state.selected,
    });
    return () => URL.revokeObjectURL(url);
  }, [allowed, download, detail, state.session, state.context, state.selected]);
  const usable =
    allowed &&
    link?.download === download &&
    link.detail === detail &&
    link.session === state.session &&
    link.context === state.context &&
    link.selected === state.selected &&
    !state.sending;
  return (
    <>
      {usable && (
        <>
          <p role="status">Export bytes are hash verified against this exact ready export.</p>
          <a href={link.url} download={`report-export-${detail.export_id}.docx`}>
            Download exported DOCX
          </a>
        </>
      )}
    </>
  );
}
function Admission({ state, controller, eligible, blocked, retryId }) {
  const [audience, setAudience] = React.useState('');
  const [purpose, setPurpose] = React.useState('');
  const pending = state.reportExportPending;
  const submit = (event) => {
    event.preventDefault();
    if (blocked || !eligible || !audience || !purpose.trim()) return;
    const input = { audience, purpose, retry_of_export_id: retryId };
    if (pending) controller.replayReportExport(input);
    else controller.requestReportExport(input);
  };
  return (
    <form
      aria-label={retryId ? 'Retry exact report export' : 'Request report export'}
      onSubmit={submit}
    >
      <h3>{retryId ? 'Explicit export retry' : 'Request final export'}</h3>
      <p>Export admission records an intent. It does not mean the report is ready or downloaded.</p>
      <p>Use the audience from the report binding and the approved case purpose.</p>
      <fieldset disabled={blocked || !eligible}>
        <legend>Export use</legend>
        <label>
          Export audience
          <select value={audience} onChange={(e) => setAudience(e.target.value)}>
            <option value="">Select an audience</option>
            <option value="internal">Internal</option>
            <option value="customer">Customer</option>
          </select>
        </label>
        <label>
          Export purpose
          <textarea value={purpose} maxLength={8000} onChange={(e) => setPurpose(e.target.value)} />
        </label>
      </fieldset>
      <button type="submit" disabled={blocked || !eligible || !audience || !purpose.trim()}>
        {pending
          ? 'Replay original export request'
          : retryId
            ? 'Request explicit export retry'
            : 'Request report export'}
      </button>
    </form>
  );
}
export function ReportExportPanel({ state, controller }) {
  if (state.auth !== 'ready' || !state.reportExports) return null;
  const page = state.reportExports;
  const candidate = ready(state.reportCandidateMetadata);
  const ack = state.reportCandidateAcknowledgement;
  const snapshot = ready(state.approvedAnalysisDetail);
  const pending = state.reportExportPending;
  const selected = page.selected;
  const value = ready(state.reportExportDetail);
  const detail =
    value &&
    selected &&
    value.export_id === selected.export_id &&
    value.artifact_id === selected.artifact_id &&
    value.artifact_sha256 === selected.artifact_sha256
      ? value
      : null;
  const canRead = !!state.selected && !state.sending;
  const other =
    reportContextRecoveryBlocks(state) ||
    reportAssociationRecoveryBlocks(state) ||
    reportBindingRecoveryBlocks(state) ||
    reportCandidateRecoveryBlocks(state) ||
    ['subject', 'manual', 'authoring', 'offline', 'review', ''].some(
      (lane) =>
        !!state[lane ? `${lane}Pending` : 'pending'] ||
        (state[lane ? `${lane}Recovery` : 'recovery'] != null &&
          state[lane ? `${lane}Recovery` : 'recovery'] !== 'ready'),
    );
  const eligible =
    exactAcknowledgement(candidate, ack) &&
    candidate.snapshot_id === snapshot?.snapshot_id &&
    candidate.snapshot_content_digest === snapshot?.content_digest &&
    candidate.scope?.case_id === state.selected?.case_id &&
    candidate.scope?.customer_id === state.selected?.customer_id;
  const pendingScope =
    !!pending &&
    pending.case_id === state.selected?.case_id &&
    pending.customer_id === state.selected?.customer_id &&
    pending.snapshot_id === snapshot?.snapshot_id &&
    pending.snapshot_content_digest === snapshot?.content_digest;
  const guardedBinding = ready(state.reportBindingDetail);
  const binding = guardedBinding?.binding;
  const replayEligible = !!(
    pendingScope &&
    candidate &&
    guardedBinding &&
    binding &&
    candidate.status === 'available' &&
    candidate.integrity_outcome === 'verified' &&
    candidate.candidate_only === true &&
    candidate.release_certified === false &&
    candidate.scope?.case_id === state.selected?.case_id &&
    candidate.scope?.customer_id === state.selected?.customer_id &&
    candidate.artifact_id === pending.artifact_id &&
    candidate.revision_decimal === pending.artifact_revision_decimal &&
    candidate.artifact_sha256 === pending.artifact_sha256 &&
    String(candidate.artifact_size_bytes) === pending.artifact_size_bytes_decimal &&
    [
      'binding_id',
      'binding_digest',
      'report_context_id',
      'context_revision_decimal',
      'inventory_context_digest',
      'authority_digest',
      'snapshot_id',
      'snapshot_content_digest',
      'report_type',
    ].every((key) => candidate[key] != null && candidate[key] === pending[key]) &&
    guardedBinding.header.binding_id === pending.binding_id &&
    guardedBinding.header.binding_digest === pending.binding_digest &&
    guardedBinding.header.snapshot_id === pending.snapshot_id &&
    guardedBinding.header.content_digest === pending.snapshot_content_digest &&
    guardedBinding.header.schema_version === '1.1' &&
    guardedBinding.header.binding_contract_version === 'integrated-exact-binding-v2' &&
    binding.report_context_id === pending.report_context_id &&
    binding.report_context_revision === pending.context_revision_decimal &&
    binding.inventory_context_digest === pending.inventory_context_digest &&
    binding.authority_digest === pending.authority_digest &&
    binding.language === pending.language &&
    binding.report_type === pending.report_type &&
    [
      'kind',
      'template_key',
      'template_sha256',
      'pack_id',
      'pack_version',
      'renderer_version',
    ].every((key) => binding.template_identity?.[key] === candidate.template_identity?.[key])
  );
  const blocked =
    !canRead ||
    state.selected?.state === 'archived' ||
    other ||
    state.reportExportRecovery !== 'ready' ||
    (!!pending && !pendingScope);
  const receipt = state.reportExportReceipt;
  const retry =
    detail &&
    terminals.includes(detail.status) &&
    receipt?.export_id === detail.export_id &&
    eligible &&
    receipt.artifact_id === candidate.artifact_id &&
    receipt.artifact_sha256 === candidate.artifact_sha256 &&
    receipt.acknowledgement_id === ack.acknowledgement_id &&
    receipt.render_request_digest === candidate.render_request_digest &&
    receipt.projection_digest === candidate.projection_digest;
  const formKey = `${state.selected?.case_id}:${candidate?.artifact_id}:${candidate?.revision_decimal}:${pending?.acknowledgement_id ?? ack?.acknowledgement_id}`;
  return (
    <section className="panel export-panel" aria-labelledby="report-exports-heading">
      <div className="panel-heading">
        <h2 id="report-exports-heading">Report exports</h2>
        <button
          type="button"
          disabled={!canRead || page.status === 'loading'}
          onClick={() => controller.refreshReportExports()}
        >
          Refresh export history
        </button>
      </div>
      <p>
        Case-owned export history. Open an exact export to check its current lifecycle; history is
        not filtered by the open analysis snapshot.
      </p>
      {!pending && !eligible && (
        <p>
          Open the current available candidate and its exact acknowledgement before requesting
          export.
        </p>
      )}
      <Admission
        key={formKey}
        state={state}
        controller={controller}
        eligible={pending ? replayEligible : eligible}
        blocked={blocked}
        retryId={pending?.retry_of_export_id ?? null}
      />
      {page.status === 'loading' && <p role="status">Loading case export history…</p>}
      {['error', 'unavailable'].includes(page.status) && (
        <p role="alert">{page.error || 'Export history is unavailable. Refresh to retry.'}</p>
      )}
      {page.status === 'ready' && !page.items.length && <p>No exports recorded for this case.</p>}
      {page.items.length > 0 && (
        <div className="table-scroll">
          <table>
            <caption>Case export history</caption>
            <thead>
              <tr>
                <th scope="col">Export ID</th>
                <th scope="col">View</th>
                <th scope="col">State</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => (
                <tr key={row.export_id}>
                  <th scope="row">{row.export_id}</th>
                  <td>{view(row.report_type)}</td>
                  <td>{row.status}</td>
                  <td>
                    <button
                      type="button"
                      disabled={!canRead}
                      onClick={() => controller.openReportExport(row)}
                    >
                      Open export {row.export_id}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Export history pages">
        <button
          type="button"
          disabled={!canRead || !page.history?.length}
          onClick={() => controller.previousReportExports()}
        >
          Previous exports
        </button>
        <button
          type="button"
          disabled={!canRead || !page.has_more || !page.next_cursor}
          onClick={() => controller.nextReportExports()}
        >
          Next exports
        </button>
      </nav>
      {state.reportExportDetail?.status === 'loading' && (
        <p role="status">Loading current export status…</p>
      )}
      {['error', 'unavailable', 'conflict'].includes(state.reportExportDetail?.status) && (
        <p role="alert">
          {state.reportExportDetail.error ||
            'Export status is unavailable. Refresh before downloading.'}
        </p>
      )}
      {selected && (
        <button
          type="button"
          disabled={!canRead}
          onClick={() => controller.refreshReportExportStatus()}
        >
          Refresh selected export status
        </button>
      )}
      {detail && (
        <section aria-label="Selected report export">
          <h3>Selected report export</h3>
          <dl>
            <dt>Export ID</dt>
            <dd>{detail.export_id}</dd>
            <dt>Artifact ID</dt>
            <dd>{detail.artifact_id}</dd>
            <dt>Artifact SHA256</dt>
            <dd>{detail.artifact_sha256}</dd>
            <dt>View</dt>
            <dd>{view(detail.report_type)}</dd>
            <dt>State</dt>
            <dd>{detail.status}</dd>
            <dt>State revision</dt>
            <dd>{detail.state_revision_decimal}</dd>
            <dt>Grant status</dt>
            <dd>{detail.grant_status}</dd>
            <dt>Observed at</dt>
            <dd>{detail.observed_at}</dd>
            <dt>Execution attempts</dt>
            <dd>
              {detail.attempt_no} / {detail.max_attempts}
            </dd>
          </dl>
          {detail.status !== 'ready' && (
            <p role="status">
              This export is {detail.status}. Refresh status explicitly; no background polling is
              active.
            </p>
          )}
          {detail.status === 'ready' && detail.grant_status !== 'active' && (
            <p role="status">
              The historical execution grant is {detail.grant_status}. Loading the ready export
              checks your current download rights again.
            </p>
          )}
          <button
            type="button"
            disabled={!canRead || detail.status !== 'ready'}
            onClick={() => controller.loadReportExportDownload()}
          >
            Load exported DOCX
          </button>
          {state.reportExportDownload?.status === 'loading' && (
            <p role="status">Loading and verifying exported DOCX…</p>
          )}
          {['error', 'unavailable', 'conflict'].includes(state.reportExportDownload?.status) && (
            <p role="alert">
              {state.reportExportDownload.error ||
                'Exported bytes could not be verified. Refresh status before retrying.'}
            </p>
          )}
          <Download state={state} detail={detail} />
          {terminals.includes(detail.status) &&
            (retry ? (
              <Admission
                key={`${formKey}:${detail.export_id}`}
                state={state}
                controller={controller}
                eligible={true}
                blocked={blocked || !!pending}
                retryId={detail.export_id}
              />
            ) : (
              <p>
                Explicit retry is unavailable until the original admission receipt and exact current
                candidate acknowledgement are restored.
              </p>
            ))}
          <button type="button" disabled={!canRead} onClick={() => controller.closeReportExport()}>
            Close export
          </button>
        </section>
      )}
      {receipt && (
        <section aria-label="Export admission receipt">
          <p role="status">Export request admitted. Check export history for its current state.</p>
          <p>Export ID: {receipt.export_id}</p>
          <p>Artifact SHA256: {receipt.artifact_sha256}</p>
        </section>
      )}
      {pending && (
        <section aria-label="Pending report export">
          <p role="status">
            An export request is pending. A lost response does not mean no export exists. Restore
            the exact original binding and candidate metadata before replay. Re-enter the original
            audience and purpose. The server revalidates the original saved acknowledgement; a new
            inspection or acknowledgement is not implied.
          </p>
          <button
            type="button"
            disabled={!pendingScope || state.sending || state.reportExportRecovery !== 'ready'}
            onClick={() => controller.openReportExportRecovery()}
          >
            Load original export inputs
          </button>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.discardReportExport()}
          >
            Discard pending export request
          </button>
        </section>
      )}
      {state.reportExportRecovery === 'unavailable' && (
        <p role="alert">
          Export recovery storage is unavailable. Recheck it before requesting or replaying an
          export.
        </p>
      )}
      {(pending || state.reportExportRecovery === 'unavailable') && (
        <button
          type="button"
          disabled={state.sending}
          onClick={() => controller.recheckReportExportStorage()}
        >
          Recheck export recovery storage
        </button>
      )}
      {other && (
        <p role="status">Resolve the other mutation recovery before requesting an export.</p>
      )}
    </section>
  );
}
