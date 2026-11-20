import React from 'react';
import {
  reportAssociationRecoveryBlocks,
  reportBindingRecoveryBlocks,
  reportCandidateRecoveryBlocks,
  reportExportRecoveryBlocks,
} from './protocol.js';

const emptyInput = () => ({
  display: { title: '', organization: '', assessment_date: '' },
  rows: [],
});
const fields = [
  ['title', 'Title'],
  ['organization', 'Organization'],
  ['assessment_date', 'Assessment date'],
];
const assetFields = [
  ['hostname', 'Hostname'],
  ['ip', 'IP address'],
  ['os', 'Operating system'],
];
const detailKey = (value) =>
  value ? `${value.report_context_id}:${value.revision_decimal}:${value.authority_digest}` : 'new';

function Comparison({ oldValue, current }) {
  const old = new Map(oldValue.assets.map((asset) => [asset.asset_id, asset]));
  const next = new Map(current.assets.map((asset) => [asset.asset_id, asset]));
  const ids = [...new Set([...old.keys(), ...next.keys()])];
  return (
    <section aria-label="Context revision comparison">
      <h4>
        Compare revisions {oldValue.revision_decimal} and {current.revision_decimal}
      </h4>
      <p>
        Comparison does not change the selected revision. Open the current row explicitly to edit
        it.
      </p>
      <dl>
        {fields.map(([key, title]) => (
          <React.Fragment key={key}>
            <dt>{title}</dt>
            <dd>
              {oldValue.display[key]} → {current.display[key]}{' '}
              {oldValue.display[key] === current.display[key] ? '(unchanged)' : '(changed)'}
            </dd>
          </React.Fragment>
        ))}
      </dl>
      <div className="table-scroll">
        <table>
          <caption>Inventory changes by asset ID</caption>
          <thead>
            <tr>
              <th scope="col">Asset ID</th>
              <th scope="col">Change</th>
              <th scope="col">Previous</th>
              <th scope="col">Current</th>
            </tr>
          </thead>
          <tbody>
            {ids.map((id) => {
              const a = old.get(id),
                b = next.get(id);
              const changed =
                a &&
                b &&
                ['type', 'hostname', 'ip', 'os', 'legacy_payload_json'].some(
                  (key) => a[key] !== b[key],
                );
              return (
                <tr key={id}>
                  <th scope="row">{id}</th>
                  <td>{!a ? 'Added' : !b ? 'Removed' : changed ? 'Changed' : 'Unchanged'}</td>
                  <td>
                    {a ? (
                      <>
                        {`${a.type} · ${a.hostname || '—'} · ${a.ip || '—'} · ${a.os || '—'}`}
                        <details>
                          <summary>Legacy data</summary>
                          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                            {a.legacy_payload_json}
                          </pre>
                        </details>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    {b ? (
                      <>
                        {`${b.type} · ${b.hostname || '—'} · ${b.ip || '—'} · ${b.os || '—'}`}
                        <details>
                          <summary>Legacy data</summary>
                          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                            {b.legacy_payload_json}
                          </pre>
                        </details>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Editor({ base, state, controller, canRead, listedRevision }) {
  const sequence = React.useRef(0);
  const [input, setInput] = React.useState(() =>
    base
      ? {
          display: { ...base.display },
          rows: base.assets.map(({ asset_id, type, hostname, ip, os, legacy_payload_json }) => ({
            asset_id,
            type,
            hostname,
            ip,
            os,
            legacy_payload_json,
            key: `existing:${asset_id}`,
          })),
        }
      : emptyInput(),
  );
  const [validation, setValidation] = React.useState('');
  const pending = state.reportContextPending;
  const stale =
    base &&
    (base.revision_decimal !== base.current_revision_decimal ||
      (listedRevision && BigInt(listedRevision) > BigInt(base.revision_decimal)));
  const canEdit =
    canRead &&
    !state.sending &&
    !reportAssociationRecoveryBlocks(state) &&
    !reportBindingRecoveryBlocks(state) &&
    !reportCandidateRecoveryBlocks(state) &&
    !reportExportRecoveryBlocks(state) &&
    state.selected?.state !== 'archived' &&
    (!stale || !!pending) &&
    (!pending || pending.operation !== 'save' || !!base);
  const body = () => ({
    display: { ...input.display },
    rows: input.rows.map(({ asset_id, type, hostname, ip, os }) => ({
      asset_id,
      type,
      hostname,
      ip,
      os,
    })),
  });
  const changeRow = (key, field, value) =>
    setInput((previous) => ({
      ...previous,
      rows: previous.rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)),
    }));
  const submit = (event) => {
    event.preventDefault();
    if (!input.rows.length) {
      setValidation('Add at least one asset.');
      return;
    }
    setValidation('');
    if (pending) controller.replayReportContext(body());
    else if (base) controller.saveReportContext(body());
    else controller.createReportContext(body());
  };
  return (
    <form onSubmit={submit} aria-label="Report context editor">
      <h4>{base ? `Edit revision ${base.revision_decimal}` : 'Create report context'}</h4>
      {stale && !pending && (
        <p role="status">
          This revision is historical. Compare and explicitly open the current revision before
          editing.
        </p>
      )}
      {pending && (
        <p>
          Recovery is pending. Reconstruct the original inputs to replay the same request, or
          discard it explicitly.
        </p>
      )}
      <fieldset disabled={!canEdit}>
        <legend>Context display</legend>
        {fields.map(([key, title]) => (
          <label key={key}>
            {title}
            <input
              type={key === 'assessment_date' ? 'date' : 'text'}
              value={input.display[key] ?? ''}
              onChange={(e) =>
                setInput({ ...input, display: { ...input.display, [key]: e.target.value } })
              }
            />
          </label>
        ))}
      </fieldset>
      <fieldset disabled={!canEdit}>
        <legend>Assets</legend>
        {input.rows.map((row, index) => (
          <fieldset key={row.key}>
            <legend>Asset {index + 1}</legend>
            {row.asset_id ? (
              <>
                <p>
                  Asset ID: <span className="id">{row.asset_id}</span>
                </p>
                <p>Type: {row.type}</p>
                <details>
                  <summary>Preserved legacy data</summary>
                  <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {row.legacy_payload_json}
                  </pre>
                </details>
              </>
            ) : (
              <label>
                Asset type
                <select
                  value={row.type}
                  onChange={(e) => changeRow(row.key, 'type', e.target.value)}
                >
                  <option value="server">Server</option>
                  <option value="client">Client</option>
                </select>
              </label>
            )}
            {assetFields.map(([key, title]) => (
              <label key={key}>
                {title}
                <input
                  value={row[key] ?? ''}
                  onChange={(e) => changeRow(row.key, key, e.target.value)}
                />
              </label>
            ))}
            <button
              type="button"
              onClick={() =>
                setInput((prev) => ({
                  ...prev,
                  rows: prev.rows.filter((item) => item.key !== row.key),
                }))
              }
            >
              Remove asset {index + 1}
            </button>
          </fieldset>
        ))}
        <button
          type="button"
          onClick={() => {
            const key = `new:${++sequence.current}`;
            setInput((prev) => ({
              ...prev,
              rows: [
                ...prev.rows,
                { key, asset_id: null, type: 'server', hostname: '', ip: '', os: '' },
              ],
            }));
          }}
        >
          Add asset
        </button>
      </fieldset>
      {validation && (
        <p className="error" role="alert">
          {validation}
        </p>
      )}
      <button
        type="submit"
        disabled={!canEdit || (!pending && stale) || state.reportContextRecovery !== 'ready'}
      >
        {pending ? 'Replay original request' : base ? 'Save context revision' : 'Create context'}
      </button>
    </form>
  );
}

export function ReportContextPanel({ state, controller }) {
  const page = state.reportContexts;
  const snapshot =
    state.approvedAnalysisDetail?.status === 'ready' ? state.approvedAnalysisDetail.value : null;
  if (!page || state.auth !== 'ready') return null;
  const detail = state.reportContextDetail ?? { status: 'idle', value: null, error: '' };
  const comparison = state.reportContextComparison ?? { status: 'idle', value: null, error: '' };
  const selected = page.selected;
  const value =
    detail.status === 'ready' &&
    (detail.value?.report_context_id === selected?.report_context_id ||
      (state.reportContextPending?.operation === 'save' &&
        detail.value?.report_context_id === state.reportContextPending.report_context_id &&
        detail.value?.revision_decimal === state.reportContextPending.base_revision_decimal &&
        detail.value?.authority_digest === state.reportContextPending.expected_authority_digest) ||
      (state.reportContextReceipt &&
        detail.value?.report_context_id === state.reportContextReceipt.report_context_id &&
        detail.value?.revision_decimal === state.reportContextReceipt.revision_decimal &&
        detail.value?.authority_digest === state.reportContextReceipt.authority_digest))
      ? detail.value
      : null;
  const canRead = !!state.selected && !!snapshot;
  const canAct = canRead && !state.sending;
  const listedRevision = page.items?.find(
    (row) => row.report_context_id === value?.report_context_id,
  )?.revision_decimal;
  const pending = state.reportContextPending;
  const recovery = state.reportContextRecovery;
  return (
    <section className="panel" aria-labelledby="report-contexts-heading">
      <div className="panel-heading">
        <h2 id="report-contexts-heading">Report contexts</h2>
        <button
          type="button"
          disabled={!canAct || page.status === 'loading'}
          onClick={() => controller.refreshReportContexts()}
        >
          Refresh contexts
        </button>
      </div>
      {!snapshot && <p>Open an approved analysis to work with report contexts.</p>}
      {snapshot && (
        <p>Creating or revising a context does not associate it with the approved analysis.</p>
      )}
      {page.status === 'loading' && <p role="status">Loading report contexts…</p>}
      {['error', 'unavailable'].includes(page.status) && (
        <div className="error" role="alert">
          <p>{page.error || 'Report contexts are unavailable.'}</p>
          <button
            type="button"
            disabled={!canAct}
            onClick={() => controller.refreshReportContexts()}
          >
            Retry contexts
          </button>
        </div>
      )}
      {page.status === 'ready' && !page.items.length && (
        <p role="status">No report contexts on this page.</p>
      )}
      {page.status === 'ready' && !!page.items.length && (
        <div
          className="table-scroll"
          role="region"
          aria-label="Scrollable report contexts"
          tabIndex={0}
        >
          <table>
            <caption>Owned report contexts</caption>
            <thead>
              <tr>
                <th scope="col">Context</th>
                <th scope="col">Revision</th>
                <th scope="col">Assets</th>
                <th scope="col">Created at (UTC)</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => (
                <tr
                  key={row.report_context_id}
                  aria-selected={row.report_context_id === selected?.report_context_id}
                >
                  <td>
                    <button
                      type="button"
                      className="case-open"
                      disabled={!canAct}
                      onClick={() => controller.openReportContext(row)}
                      aria-label={`Open report context ${row.report_context_id}`}
                    >
                      {row.report_context_id}
                    </button>
                  </td>
                  <td>{row.revision_decimal}</td>
                  <td>{row.asset_count}</td>
                  <td>{row.created_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav className="pagination" aria-label="Report context pages">
        <button
          type="button"
          disabled={!canAct || !page.history?.length || page.status === 'loading'}
          onClick={() => controller.previousReportContexts()}
        >
          Previous
        </button>
        <button
          type="button"
          disabled={!canAct || page.status !== 'ready' || !page.next_after}
          onClick={() => controller.nextReportContexts()}
        >
          Next
        </button>
      </nav>
      {pending && (
        <section aria-label="Context request recovery">
          <h3>Pending context request</h3>
          <p>Original request remains available for exact replay or discard.</p>
          <button
            type="button"
            disabled={!canAct}
            onClick={() => controller.openReportContextRecovery()}
          >
            Load original context
          </button>
          <button
            type="button"
            disabled={!canAct}
            onClick={() => controller.discardReportContext()}
          >
            Discard pending request
          </button>
          {!selected && pending.operation === 'save' && detail.status === 'loading' && (
            <p role="status">Loading original context revision…</p>
          )}
          {!selected &&
            pending.operation === 'save' &&
            ['error', 'unavailable', 'conflict'].includes(detail.status) && (
              <div className="error" role="alert">
                <p>{detail.error || 'The original context revision is unavailable.'}</p>
                <button
                  type="button"
                  disabled={!canAct}
                  onClick={() => controller.openReportContextRecovery()}
                >
                  Retry original context
                </button>
              </div>
            )}
        </section>
      )}
      {recovery === 'unavailable' && (
        <p className="error" role="alert">
          Recovery storage is unavailable. Recheck it before replay.
        </p>
      )}
      {(pending || recovery === 'unavailable') && (
        <button
          type="button"
          disabled={state.sending}
          onClick={() => controller.recheckReportContextStorage()}
        >
          Recheck recovery storage
        </button>
      )}
      {state.reportContextReceipt && (
        <section aria-label="Saved report context">
          <p role="status">Report context saved.</p>
          <button
            type="button"
            disabled={!canAct}
            onClick={() => controller.openSavedReportContext()}
          >
            Open saved context
          </button>
        </section>
      )}
      {selected && (
        <section aria-label="Selected report context">
          <h3>Selected report context</h3>
          <p>Context {selected.report_context_id}</p>
          {detail.status === 'loading' && <p role="status">Loading context detail…</p>}
          {['error', 'unavailable', 'conflict'].includes(detail.status) && (
            <div className="error" role="alert">
              <p>{detail.error || 'Context detail is unavailable.'}</p>
              <button
                type="button"
                disabled={!canAct}
                onClick={() => controller.openReportContext(selected)}
              >
                Retry context
              </button>
            </div>
          )}
          {value && (
            <>
              <p>
                Selected revision {value.revision_decimal} · current revision{' '}
                {value.current_revision_decimal}
              </p>
              <button
                type="button"
                disabled={
                  !canAct ||
                  comparison.status === 'loading' ||
                  !listedRevision ||
                  BigInt(listedRevision) <= BigInt(value.revision_decimal)
                }
                onClick={() => controller.loadReportContextComparison()}
              >
                Compare current revision
              </button>
              {comparison.status === 'loading' && <p role="status">Loading current revision…</p>}
              {['error', 'unavailable', 'conflict'].includes(comparison.status) && (
                <p className="error" role="alert">
                  {comparison.error || 'Comparison unavailable.'}
                </p>
              )}
              {comparison.status === 'ready' &&
                comparison.value?.report_context_id === value.report_context_id && (
                  <Comparison oldValue={value} current={comparison.value} />
                )}
            </>
          )}
          <button type="button" disabled={!canAct} onClick={() => controller.closeReportContext()}>
            Close context
          </button>
        </section>
      )}
      {canRead && (!selected || value) && (!pending || pending.operation !== 'save' || value) && (
        <Editor
          key={`${state.reportContextEpoch ?? 0}:${detailKey(value)}`}
          base={value}
          state={state}
          controller={controller}
          canRead={canRead}
          listedRevision={listedRevision}
        />
      )}
    </section>
  );
}
