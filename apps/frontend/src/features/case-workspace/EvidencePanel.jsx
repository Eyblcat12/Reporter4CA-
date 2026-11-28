import React from 'react';

const sourceLabels = {
  provider_report: 'Provider report',
  local_static: 'Local static',
  manual_import: 'Manual import',
  analyst_observation: 'Analyst observation',
};
const originLabels = {
  provider_export: 'Provider export',
  local_export: 'Local export',
  analyst_file: 'Analyst file',
  unknown: 'Unknown origin',
};
const availabilityLabels = {
  staging: 'Staging',
  available: 'Available',
  quarantined: 'Quarantined',
  expired: 'Expired',
  deleted: 'Deleted',
  missing: 'Missing',
};
function origin(row) {
  return row.manual_origin === null
    ? 'Not applicable (non-manual source)'
    : originLabels[row.manual_origin];
}
function RecordedEvidence({ row }) {
  return (
    <dl>
      <dt>Evidence ID</dt>
      <dd>{row.evidence_id}</dd>
      <dt>Capture ID</dt>
      <dd>{row.capture_id}</dd>
      <dt>Source name</dt>
      <dd>{row.source_name}</dd>
      <dt>Source type</dt>
      <dd>{sourceLabels[row.source_type]}</dd>
      <dt>Manual origin</dt>
      <dd>{origin(row)}</dd>
      <dt>Media type</dt>
      <dd>{row.media_type}</dd>
      <dt>Recorded availability</dt>
      <dd>{availabilityLabels[row.recorded_availability]}</dd>
      <dt>Artifact SHA-256</dt>
      <dd>{row.artifact_sha256}</dd>
      <dt>Envelope digest</dt>
      <dd>{row.envelope_digest}</dd>
      <dt>Size (bytes)</dt>
      <dd>{row.artifact_size_bytes_decimal}</dd>
      <dt>Custody revision</dt>
      <dd>{row.custody_revision_decimal}</dd>
      <dt>Deletion epoch</dt>
      <dd>{row.deletion_epoch_decimal}</dd>
      <dt>Subject SHA-256</dt>
      <dd>{row.subject_sha256 ?? 'Unknown (not recorded)'}</dd>
      <dt>Expiry (UTC)</dt>
      <dd>{row.expires_at ?? 'Unknown (not recorded)'}</dd>
    </dl>
  );
}

export function EvidencePanel({ controller, state }) {
  const page = state.evidence;
  const ready = page.status === 'ready';
  return React.createElement(
    'section',
    { className: 'panel', 'aria-labelledby': 'evidence-heading' },
    <>
      <div className="panel-heading">
        <h2 id="evidence-heading">Case evidence</h2>
        <button
          type="button"
          disabled={page.status === 'loading'}
          onClick={() => controller.refreshEvidence()}
        >
          Refresh evidence
        </button>
      </div>
      <p>
        Case-wide custody metadata. Selecting a record inspects metadata and does not associate it
        with an analysis unit.
      </p>
      <p className="muted">
        Availability is recorded metadata, not proof that bytes exist or can be read. It does not
        grant source rights, analysis, review or export permission.
      </p>
      {page.status === 'loading' && (
        <p role="status" aria-live="polite">
          Loading case evidence…
        </p>
      )}
      {(page.status === 'error' || page.status === 'unavailable') && (
        <div className="error" role="alert">
          <p>{page.error || 'Case evidence is unavailable. Refresh to try again.'}</p>
          <button type="button" onClick={() => controller.refreshEvidence()}>
            Retry evidence
          </button>
        </div>
      )}
      {ready && (
        <p role="status" aria-live="polite">
          {page.items.length
            ? 'Evidence metadata page loaded.'
            : 'No custody-backed evidence metadata on this page.'}
        </p>
      )}
      {ready && !!page.items.length && (
        <div className="table-scroll">
          <table>
            <caption className="sr-only">
              Case evidence metadata on the current authorized page
            </caption>
            <thead>
              <tr>
                <th scope="col">Source / evidence</th>
                <th scope="col">Origin</th>
                <th scope="col">Media type</th>
                <th scope="col">Recorded availability</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => (
                <tr
                  key={row.evidence_id}
                  aria-selected={page.selected?.evidence_id === row.evidence_id}
                >
                  <td>
                    <button
                      type="button"
                      className="case-open"
                      aria-label={`Inspect evidence metadata ${row.evidence_id}: ${row.source_name}`}
                      onClick={() => controller.selectEvidence(row)}
                    >
                      {row.source_name}
                    </button>
                    <span className="id">Evidence ID: {row.evidence_id}</span>
                    <span className="id">Artifact SHA-256: {row.artifact_sha256}</span>
                  </td>
                  <td>
                    {sourceLabels[row.source_type]}
                    <span className="id">{origin(row)}</span>
                  </td>
                  <td>{row.media_type}</td>
                  <td>{availabilityLabels[row.recorded_availability]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav className="pagination" aria-label="Evidence pages">
        <span>Current page · up to 25 rows · Previous pages available: {page.history.length}</span>
        <button
          type="button"
          disabled={!ready || !page.history.length}
          onClick={() => controller.previousEvidence()}
        >
          Previous
        </button>
        <button
          type="button"
          disabled={!ready || !page.next_after}
          onClick={() => controller.nextEvidence()}
        >
          Next
        </button>
      </nav>
      <section aria-labelledby="recorded-evidence-heading">
        <h3 id="recorded-evidence-heading">Recorded evidence metadata</h3>
        {ready && page.selected ? (
          <RecordedEvidence row={page.selected} />
        ) : (
          <p>Select a listed record to inspect its metadata.</p>
        )}
      </section>
    </>,
  );
}
