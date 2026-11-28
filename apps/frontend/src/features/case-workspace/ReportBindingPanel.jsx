import React from 'react';
import {
  reportContextRecoveryBlocks,
  reportAssociationRecoveryBlocks,
  reportCandidateRecoveryBlocks,
  reportExportRecoveryBlocks,
} from './protocol.js';

const views = [
  ['full', 'Full report'],
  ['server_only', 'Servers only'],
  ['client_only', 'Clients only'],
];

function matches(detail, context, snapshot, selectedCase) {
  const header = detail?.header;
  return !!(
    header &&
    context &&
    snapshot &&
    selectedCase &&
    header.recorded_decision === 'accepted' &&
    header.recorded_status === 'active' &&
    header.association_decision_id &&
    header.report_context_id === context.report_context_id &&
    header.context_revision_decimal === context.revision_decimal &&
    detail.context_digest === context.context_digest &&
    detail.context_authority_digest === context.authority_digest &&
    header.snapshot_id === snapshot.snapshot_id &&
    header.snapshot_content_digest === snapshot.content_digest &&
    detail.scope?.customer_id === selectedCase.customer_id &&
    detail.scope?.case_id === selectedCase.case_id &&
    detail.asset?.asset_id === header.asset_id &&
    detail.asset.asset_kind === header.asset_kind &&
    context.assets?.some(
      (asset) => asset.asset_id === header.asset_id && asset.type === header.asset_kind,
    )
  );
}

function BindingForm({
  state,
  controller,
  context,
  snapshot,
  associations,
  blocked,
  current,
  pendingMatches,
}) {
  const [reportType, setReportType] = React.useState('');
  const [audience, setAudience] = React.useState('');
  const [language, setLanguage] = React.useState('');
  const [reason, setReason] = React.useState('');
  const content = snapshot.content;
  const variants = content.narrative_variants ?? [];
  const pending = state.reportBindingPending;
  const validAssociations =
    associations.length > 0 &&
    associations.every((detail) => matches(detail, context, snapshot, state.selected));
  const unique =
    new Set(associations.map((detail) => detail.header.proposal_id)).size === associations.length &&
    new Set(associations.map((detail) => detail.header.asset_id)).size === associations.length;
  const applicable =
    reportType === 'full' ||
    associations.some(
      (detail) => detail.header.asset_kind === (reportType === 'server_only' ? 'server' : 'client'),
    );
  const valid =
    !!reportType &&
    !!audience &&
    language === content.language &&
    (!variants.length || !!reason.trim()) &&
    validAssociations &&
    applicable &&
    unique &&
    state.reportTemplates?.status === 'ready' &&
    state.reportTemplates.value?.items?.some((item) => item.report_type === reportType) &&
    (!pending || (pendingMatches && reportType === pending.report_type));
  const canSubmit = !blocked && valid && (pending ? pendingMatches : current);
  function submit(event) {
    event.preventDefault();
    if (!canSubmit) return;
    const input = { report_type: reportType, audience, language, variant_omission_reason: reason };
    if (pending) controller.replayReportBinding(input);
    else controller.createReportBinding(input);
  }
  return (
    <form aria-label="Create report binding" onSubmit={submit}>
      <p>
        All approved claims, indicators and citations are selected in their recorded order. A
        proposed binding is used to prepare the report after guarded review.
      </p>
      <dl>
        <dt>Selected claims</dt>
        <dd>{content.claims?.length ?? 0}</dd>
        <dt>Selected indicators</dt>
        <dd>{content.indicators?.length ?? 0}</dd>
        <dt>Selected citations</dt>
        <dd>{content.citations?.length ?? 0}</dd>
      </dl>
      {pending && (
        <p role="status">
          Reconstruct the original choices and selected associations to replay the exact saved
          request. Inputs are not stored in recovery storage.
        </p>
      )}
      <fieldset disabled={blocked}>
        <legend>Binding choices</legend>
        <label>
          Report view
          <select value={reportType} onChange={(event) => setReportType(event.target.value)}>
            <option value="">Select a report view</option>
            {views.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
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
          Language
          <select value={language} onChange={(event) => setLanguage(event.target.value)}>
            <option value="">Select a language</option>
            <option value={content.language}>{content.language}</option>
          </select>
        </label>
        {variants.length > 0 && (
          <label>
            Variant omission reason
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={8000}
            />
          </label>
        )}
      </fieldset>
      {variants.length > 0 && (
        <p>
          {variants.length} preapproved narrative variant(s) will be omitted with the explicit
          reason above.
        </p>
      )}
      {!validAssociations && (
        <p>
          Add accepted active associations for this exact context revision and approved analysis.
        </p>
      )}
      {reportType && !applicable && (
        <p role="status">
          Select at least one accepted active {reportType === 'server_only' ? 'server' : 'client'}{' '}
          association for this report view.
        </p>
      )}
      {!unique && <p role="alert">Remove duplicate associations before creating a binding.</p>}
      <button type="submit" disabled={!canSubmit}>
        {pending ? 'Replay original binding' : 'Create proposed binding'}
      </button>
    </form>
  );
}

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function StandaloneExport({ controller, state }) {
  const [purpose, setPurpose] = React.useState('');
  const result = state.standaloneExport;
  const receipt = result?.value?.receipt;
  const detail = result?.value?.detail;
  const pending = result?.status === 'loading';
  const canSubmit =
    !!purpose.trim() &&
    purpose.normalize('NFC') === purpose &&
    !pending &&
    !state.sending &&
    state.selected?.state !== 'archived';
  const status = detail?.status ?? 'queued';

  if (receipt) {
    return (
      <>
        <p role="status">
          {pending
            ? 'Checking export status…'
            : status === 'completed'
              ? 'Standalone export completed.'
              : status === 'expired'
                ? 'Standalone export expired.'
                : 'Standalone export queued.'}
        </p>
        <button
          type="button"
          disabled={pending || state.sending}
          onClick={() => controller.refreshStandaloneExport()}
        >
          Check export status
        </button>
        {result.error && <p role="alert">{result.error}</p>}
      </>
    );
  }
  return (
    <>
      <label>
        Standalone export purpose
        <textarea
          value={purpose}
          maxLength={8000}
          onChange={(event) => setPurpose(event.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={!canSubmit}
        onClick={() => controller.requestStandaloneExport(purpose)}
      >
        Request standalone export
      </button>
      {pending && <p role="status">Submitting standalone export…</p>}
      {result?.error && <p role="alert">{result.error}</p>}
    </>
  );
}

function StandaloneExportSave({ state, item }) {
  const [link, setLink] = React.useState(null);
  const download = state.standaloneExportDownload;
  const verified =
    download?.status === 'ready' &&
    download.value?.verified === true &&
    download.value.export_id === item.export_id &&
    download.value.artifact_sha256 === item.artifact_sha256 &&
    download.value.bytes instanceof Uint8Array &&
    download.value.bytes.length > 0 &&
    download.value.bytes.length <= 25 * 1024 * 1024
      ? download.value
      : null;
  React.useEffect(() => {
    if (!verified || typeof URL.createObjectURL !== 'function') return;
    const url = URL.createObjectURL(new Blob([verified.bytes], { type: DOCX_MIME }));
    setLink({ url, verified });
    return () => {
      URL.revokeObjectURL(url);
      setLink(null);
    };
  }, [verified]);
  if (!link || link.verified !== verified) return null;
  return (
    <a href={link.url} download={`standalone-export-${item.export_id}.docx`}>
      Save verified DOCX
    </a>
  );
}

function StandaloneExportHistory({ controller, state }) {
  const history = state.standaloneExportHistory;
  if (!history || !state.selected) return null;
  const busy = history.status === 'loading';
  const { items, next_after: nextAfter } = history.value ?? { items: [], next_after: null };
  return (
    <section aria-labelledby="standalone-export-history-heading" aria-busy={busy}>
      <h3 id="standalone-export-history-heading">Standalone export history</h3>
      <button
        type="button"
        disabled={busy || state.sending}
        onClick={() => controller.loadStandaloneExportHistory()}
      >
        {history.value ? 'Refresh newest exports' : 'Load standalone export history'}
      </button>
      {busy && <p role="status">Loading export history…</p>}
      {history.error && <p role="alert">{history.error}</p>}
      {history.status === 'ready' && items.length === 0 && <p>No standalone exports found.</p>}
      {items.length > 0 && (
        <ul aria-label="Standalone exports">
          {items.map((item) => (
            <li key={item.export_id}>
              <time dateTime={item.queued_at}>{new Date(item.queued_at).toLocaleString()}</time>
              {' · '}
              {item.audience === 'internal' ? 'Internal' : 'Customer'}
              {' · '}
              {item.status === 'completed'
                ? 'Completed'
                : item.status === 'expired'
                  ? 'Expired'
                  : 'Queued'}
              {item.status === 'completed' && (
                <>
                  {' '}
                  <button
                    type="button"
                    disabled={
                      busy || state.sending || state.standaloneExportDownload?.status === 'loading'
                    }
                    onClick={() => controller.loadStandaloneExportDownload(item.export_id)}
                  >
                    Download DOCX
                  </button>{' '}
                  {state.standaloneExportDownload?.value?.export_id === item.export_id &&
                    state.standaloneExportDownload.status === 'loading' && (
                      <span role="status">Downloading and verifying…</span>
                    )}
                  {state.standaloneExportDownload?.value?.export_id === item.export_id &&
                    state.standaloneExportDownload.status === 'error' && (
                      <span role="alert">{state.standaloneExportDownload.error}</span>
                    )}
                  <StandaloneExportSave state={state} item={item} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {nextAfter && (
        <button
          type="button"
          disabled={busy || state.sending}
          onClick={() => controller.loadStandaloneExportHistory(true)}
        >
          Older exports
        </button>
      )}
    </section>
  );
}

function StandalonePreview({ controller, state }) {
  const artifact = state.standaloneArtifact.value;
  const preview = state.standalonePreview;
  const accepted =
    preview?.status === 'ready' && preview.value.artifact === artifact ? preview.value : null;
  const [link, setLink] = React.useState(null);
  const [inspected, setInspected] = React.useState(null);
  const ack = state.standaloneAck;
  React.useEffect(() => {
    if (!accepted || typeof URL.createObjectURL !== 'function') return;
    const url = URL.createObjectURL(new Blob([accepted.bytes], { type: DOCX_MIME }));
    setLink({ accepted, url });
    return () => URL.revokeObjectURL(url);
  }, [accepted]);

  return (
    <>
      <button
        type="button"
        disabled={state.sending || preview?.status === 'loading'}
        onClick={() => controller.loadStandalonePreview()}
      >
        Load standalone DOCX
      </button>
      {preview?.status === 'loading' && <p role="status">Verifying DOCX contents…</p>}
      {preview?.status === 'error' && <p role="alert">{preview.error}</p>}
      {accepted && link?.accepted === accepted && !state.sending && (
        <p role="status">
          <a href={link.url} download={`standalone-candidate-${artifact.artifact_id}.docx`}>
            Download candidate DOCX for inspection
          </a>
        </p>
      )}
      {accepted && link?.accepted === accepted && (
        <>
          <label>
            <input
              type="checkbox"
              checked={inspected === accepted}
              disabled={state.sending}
              onChange={(event) => setInspected(event.target.checked ? accepted : null)}
            />
            I inspected this standalone DOCX
          </label>
          <button
            type="button"
            disabled={
              inspected !== accepted ||
              state.sending ||
              state.selected?.state === 'archived' ||
              ack?.status === 'ready'
            }
            onClick={() => controller.acknowledgeStandalonePreview(inspected === accepted)}
          >
            Acknowledge inspected standalone candidate
          </button>
        </>
      )}
      {ack?.status === 'error' && <p role="alert">{ack.error}</p>}
      {ack?.status === 'loading' && <p role="status">Recording acknowledgement…</p>}
      {ack?.status === 'ready' && (
        <>
          <p role="status">Standalone candidate inspection acknowledged.</p>
          <StandaloneExport
            key={ack.value.acknowledgement_id}
            controller={controller}
            state={state}
          />
        </>
      )}
    </>
  );
}

function StandaloneBindingForm({ controller, state }) {
  const [audience, setAudience] = React.useState('');
  return (
    <form
      aria-label="Create standalone binding"
      onSubmit={(event) => {
        event.preventDefault();
        if (audience && !state.sending) controller.createStandaloneBinding(audience);
      }}
    >
      <label>
        Standalone audience
        <select value={audience} onChange={(event) => setAudience(event.target.value)}>
          <option value="">Select audience</option>
          <option value="internal">Internal</option>
          <option value="customer">Customer</option>
        </select>
      </label>
      <button
        type="submit"
        disabled={!audience || state.sending || state.selected?.state === 'archived'}
      >
        Create standalone binding
      </button>
      {state.standaloneBindingError && <p role="alert">{state.standaloneBindingError}</p>}
      {state.standaloneBindingReceipt && (
        <>
          <p role="status">
            Standalone binding created. {state.standaloneBindingReceipt.binding_id}
          </p>
          <button
            type="button"
            disabled={state.sending || state.selected?.state === 'archived'}
            onClick={() => controller.createStandaloneArtifact()}
          >
            Generate standalone candidate
          </button>
        </>
      )}
      {state.standaloneArtifact?.status === 'loading' && (
        <p role="status">Generating DOCX candidate…</p>
      )}
      {state.standaloneArtifact?.status === 'error' && (
        <p role="alert">{state.standaloneArtifact.error}</p>
      )}
      {state.standaloneArtifact?.status === 'ready' && (
        <p role="status">
          DOCX candidate generated. {state.standaloneArtifact.value.artifact_size_bytes} bytes.
        </p>
      )}
      {state.standaloneArtifact?.status === 'ready' && (
        <StandalonePreview controller={controller} state={state} />
      )}
    </form>
  );
}

export function ReportBindingPanel({ state, controller }) {
  if (state.auth !== 'ready' || !state.reportTemplates) return null;
  const catalog = state.reportTemplates;
  const context =
    state.reportContextDetail?.status === 'ready' ? state.reportContextDetail.value : null;
  const snapshot =
    state.approvedAnalysisDetail?.status === 'ready' ? state.approvedAnalysisDetail.value : null;
  const selected = state.reportContexts?.selected;
  const listed =
    state.reportContexts?.status === 'ready' &&
    state.reportContexts.items?.some(
      (item) =>
        item.report_context_id === context?.report_context_id &&
        item.revision_decimal === context?.revision_decimal &&
        item.context_digest === context?.context_digest &&
        item.authority_digest === context?.authority_digest,
    );
  const current = !!(
    context &&
    selected &&
    listed &&
    selected.report_context_id === context.report_context_id &&
    selected.revision_decimal === context.revision_decimal &&
    selected.context_digest === context.context_digest &&
    selected.authority_digest === context.authority_digest &&
    context.revision_decimal === context.current_revision_decimal
  );
  const pending = state.reportBindingPending;
  const pendingScope = !!(
    pending &&
    snapshot &&
    pending.case_id === state.selected?.case_id &&
    pending.customer_id === state.selected?.customer_id &&
    pending.snapshot_id === snapshot.snapshot_id &&
    pending.snapshot_content_digest === snapshot.content_digest
  );
  const pendingMatches = !!(
    pending &&
    context &&
    snapshot &&
    pending.case_id === state.selected?.case_id &&
    pending.customer_id === state.selected?.customer_id &&
    pending.snapshot_id === snapshot.snapshot_id &&
    pending.snapshot_content_digest === snapshot.content_digest &&
    pending.report_context_id === context.report_context_id &&
    pending.context_revision_decimal === context.revision_decimal &&
    pending.context_digest === context.context_digest &&
    pending.context_authority_digest === context.authority_digest
  );
  const recovery = state.reportBindingRecovery;
  const otherRecovery =
    reportContextRecoveryBlocks(state) ||
    reportAssociationRecoveryBlocks(state) ||
    reportCandidateRecoveryBlocks(state) ||
    reportExportRecoveryBlocks(state) ||
    !!state.pending ||
    ['subject', 'manual', 'authoring', 'offline', 'review', ''].some((lane) => {
      const recoveryKey = lane ? `${lane}Recovery` : 'recovery';
      const pendingKey = lane ? `${lane}Pending` : 'pending';
      return !!state[pendingKey] || (state[recoveryKey] != null && state[recoveryKey] !== 'ready');
    });
  const blocked =
    !state.selected ||
    state.sending ||
    state.selected.state === 'archived' ||
    recovery !== 'ready' ||
    otherRecovery ||
    (!!pending && !pendingMatches);
  const associations = state.reportBindingAssociations ?? [];
  const candidate =
    state.reportAssociationDetail?.status === 'ready' ? state.reportAssociationDetail.value : null;
  const add =
    !blocked &&
    (pending ? pendingMatches : current) &&
    matches(candidate, context, snapshot, state.selected) &&
    !associations.some(
      (item) =>
        item.header.proposal_id === candidate.header.proposal_id ||
        item.header.asset_id === candidate.header.asset_id,
    );
  const supported = snapshot?.content?.schema_version === '1.1';
  const receipt = state.reportBindingReceipt;
  return (
    <section className="panel binding-panel" aria-labelledby="report-binding-heading">
      <div className="panel-heading">
        <h2 id="report-binding-heading">Report binding</h2>
        <button
          type="button"
          disabled={state.sending || catalog.status === 'loading'}
          onClick={() => controller.refreshReportTemplates()}
        >
          Load configured templates
        </button>
      </div>
      <p>
        Use the configured template catalog with an explicitly selected current context, approved
        analysis and accepted asset associations.
      </p>
      {catalog.status === 'loading' && <p role="status">Loading configured templates…</p>}
      {['error', 'unavailable'].includes(catalog.status) && (
        <p role="alert">
          {catalog.error || 'Configured templates are unavailable. Load them again to retry.'}
        </p>
      )}
      {catalog.status === 'ready' && (
        <p role="status">
          Configured templates loaded for Full report, Servers only and Clients only.
        </p>
      )}
      <StandaloneExportHistory controller={controller} state={state} />
      {supported && state.standalonePacks && (
        <section aria-labelledby="standalone-pack-heading">
          <h3 id="standalone-pack-heading">Standalone Template Pack</h3>
          <button
            type="button"
            disabled={state.sending || state.standalonePacks.status === 'loading'}
            onClick={() => controller.refreshStandalonePacks()}
          >
            Load configured Pack
          </button>
          {state.standalonePacks.status === 'loading' && <p role="status">Loading Pack…</p>}
          {state.standalonePacks.status === 'error' && (
            <p role="alert">{state.standalonePacks.error}</p>
          )}
          {state.standalonePacks.status === 'ready' && (
            <p role="status">
              {state.standalonePacks.value.items.length
                ? `${state.standalonePacks.value.items[0].pack_id} (${state.standalonePacks.value.items[0].pack_version})`
                : 'No standalone Pack is configured for this case.'}
            </p>
          )}
          {state.standalonePacks.status === 'ready' &&
            state.standalonePacks.value.items.length > 0 && (
              <StandaloneBindingForm
                key={`${snapshot.snapshot_id}:${state.standalonePacks.value.items[0].template_key}`}
                controller={controller}
                state={state}
              />
            )}
        </section>
      )}
      {!context && <p>Open an owned current report context.</p>}
      {!snapshot && <p>Open an approved analysis.</p>}
      {snapshot && !supported && (
        <p role="status">
          This legacy snapshot cannot create an integrated exact-family binding. Open an approved
          schema 1.1 snapshot.
        </p>
      )}
      {context && !current && !pendingMatches && (
        <p role="status">Open the exact current context revision before creating a binding.</p>
      )}
      <section aria-label="Selected binding associations">
        <h3>Selected associations</h3>
        <button
          type="button"
          disabled={!add || !supported}
          onClick={() => controller.addReportBindingAssociation()}
        >
          Add current association
        </button>
        {associations.length === 0 && <p>No associations selected.</p>}
        <ul>
          {associations.map((detail) => (
            <li key={detail.header.proposal_id}>
              <p>
                Proposal {detail.header.proposal_id} · Asset {detail.header.asset_id} ·{' '}
                {detail.asset.hostname || 'No hostname'} · {detail.asset.ip || 'IP not recorded'} ·{' '}
                {detail.header.relation}
              </p>
              <p>Decision {detail.header.association_decision_id}</p>
              <button
                type="button"
                disabled={state.sending || otherRecovery}
                onClick={() => controller.removeReportBindingAssociation(detail.header.proposal_id)}
              >
                Remove association {detail.header.proposal_id}
              </button>
            </li>
          ))}
        </ul>
      </section>
      {pending && (
        <section aria-label="Pending report binding">
          <p role="status">
            A binding request is pending. A lost response does not mean no binding was created.
          </p>
          <p>Original view: {pending.report_type}</p>
          <button
            type="button"
            disabled={!pendingScope || state.sending || recovery !== 'ready'}
            onClick={() => controller.openReportContextRecovery()}
          >
            Load original binding context
          </button>
          {!pendingMatches && (
            <p>
              Restore the original case, approved snapshot and exact context revision before replay.
            </p>
          )}
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.discardReportBinding()}
          >
            Discard pending binding
          </button>
        </section>
      )}
      {recovery === 'unavailable' && (
        <p role="alert">
          Binding recovery storage is unavailable. Recheck it before creating or replaying a
          binding.
        </p>
      )}
      {(pending || recovery === 'unavailable') && (
        <button
          type="button"
          disabled={state.sending}
          onClick={() => controller.recheckReportBindingStorage()}
        >
          Recheck binding recovery storage
        </button>
      )}
      {otherRecovery && (
        <p role="status">
          Resolve the other pending mutation or recovery storage before creating a binding.
        </p>
      )}
      {context && snapshot && supported && (
        <BindingForm
          key={`${state.selected?.case_id}:${context.report_context_id}:${context.revision_decimal}:${snapshot.snapshot_id}:${snapshot.content_digest}`}
          state={state}
          controller={controller}
          context={context}
          snapshot={snapshot}
          associations={associations}
          blocked={blocked}
          current={current}
          pendingMatches={pendingMatches}
        />
      )}
      {receipt && (
        <section aria-label="Proposed binding receipt">
          <p role="status">
            Binding proposed. Explicitly open guarded binding content before preparing a report.
          </p>
          <dl>
            <dt>Binding ID</dt>
            <dd>{receipt.binding_id}</dd>
            <dt>Binding digest</dt>
            <dd>{receipt.binding_digest}</dd>
            <dt>Status</dt>
            <dd>{receipt.status}</dd>
          </dl>
        </section>
      )}
    </section>
  );
}
