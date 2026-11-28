import React from 'react';

const label = (key) => key.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
const textStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };

function Value({ value, name }) {
  const [offset, setOffset] = React.useState(0);
  if (value == null) return <span>Not recorded</span>;
  if (Array.isArray(value)) {
    const start = Math.min(offset, Math.max(0, Math.ceil(value.length / 10) - 1) * 10);
    return (
      <div>
        <p>
          {value.length
            ? `${value.length} recorded · showing ${start + 1}–${Math.min(start + 10, value.length)}`
            : 'None recorded'}
        </p>
        <ol start={start + 1}>
          {value.slice(start, start + 10).map((item, index) => (
            <li key={start + index}>
              <Value value={item} name={`${name} ${start + index + 1}`} />
            </li>
          ))}
        </ol>
        {value.length > 10 && (
          <nav className="pagination" aria-label={`${name} pages`}>
            <button type="button" disabled={!start} onClick={() => setOffset(start - 10)}>
              Previous
            </button>
            <button
              type="button"
              disabled={start + 10 >= value.length}
              onClick={() => setOffset(start + 10)}
            >
              Next
            </button>
          </nav>
        )}
      </div>
    );
  }
  if (typeof value === 'object') {
    if (value.version === 'exact-utf8-v1' && typeof value.text === 'string') {
      return (
        <div>
          <p style={textStyle}>{value.text || 'Empty text'}</p>
          <details>
            <summary>Exact byte metadata</summary>
            <Fields value={value} omit={['text']} />
          </details>
        </div>
      );
    }
    return <Fields value={value} />;
  }
  return (
    <span style={textStyle}>
      {typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)}
    </span>
  );
}

function Fields({ value, omit = [] }) {
  return (
    <dl>
      {Object.entries(value)
        .filter(([key]) => !omit.includes(key))
        .map(([key, item]) => (
          <React.Fragment key={key}>
            <dt>{label(key)}</dt>
            <dd>
              <Value value={item} name={label(key)} />
            </dd>
          </React.Fragment>
        ))}
    </dl>
  );
}

export function ApprovedAnalysisPanel({ state, controller }) {
  const opener = React.useRef(null);
  const page = state.approvedAnalyses;
  if (!page || state.auth !== 'ready') return null;
  const detail = state.approvedAnalysisDetail ?? { status: 'idle', value: null, error: '' };
  const selected = page.selected;
  const canRead = !!state.selected && !state.sending;
  const value =
    detail.status === 'ready' &&
    selected?.recorded_status === 'active' &&
    detail.value?.snapshot_id === selected.snapshot_id &&
    detail.value?.content_digest === selected.content_digest &&
    detail.value?.content?.case_id === state.selected?.case_id
      ? detail.value
      : null;
  return (
    <section className="panel approved-analysis-panel" aria-labelledby="approved-analyses-heading">
      <div className="panel-heading">
        <h2 id="approved-analyses-heading">Approved analyses</h2>
        <button
          type="button"
          disabled={!canRead || page.status === 'loading'}
          onClick={() => controller.refreshApprovedAnalyses()}
        >
          Refresh analyses
        </button>
      </div>
      <p>
        Recorded approved analyses for this case, ordered by snapshot ID. Open an active analysis to
        inspect its approved content.
      </p>
      {page.status === 'loading' && <p role="status">Loading approved analyses…</p>}
      {['error', 'unavailable'].includes(page.status) && (
        <div className="error" role="alert">
          <p>{page.error || 'Approved analyses are unavailable.'}</p>
          <button
            type="button"
            disabled={!canRead}
            onClick={() => controller.refreshApprovedAnalyses()}
          >
            Retry analyses
          </button>
        </div>
      )}
      {page.status === 'ready' && !page.items.length && (
        <p role="status">No approved analyses on this page.</p>
      )}
      {page.status === 'ready' && !!page.items.length && (
        <div
          className="table-scroll"
          role="region"
          aria-label="Scrollable approved analyses"
          tabIndex={0}
        >
          <table>
            <caption className="sr-only">Recorded approved analysis headers</caption>
            <thead>
              <tr>
                <th scope="col">Snapshot / digest</th>
                <th scope="col">Analysis unit</th>
                <th scope="col">Revision</th>
                <th scope="col">Recorded status</th>
                <th scope="col">Created at (UTC)</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => (
                <tr key={row.snapshot_id} aria-selected={row.snapshot_id === selected?.snapshot_id}>
                  <td>
                    {row.recorded_status === 'active' ? (
                      <button
                        type="button"
                        className="case-open"
                        disabled={!canRead}
                        aria-label={`Open approved analysis ${row.snapshot_id}`}
                        onClick={(event) => {
                          opener.current = event.currentTarget;
                          controller.openApprovedAnalysis(row);
                        }}
                      >
                        {row.snapshot_id}
                      </button>
                    ) : (
                      <span className="id">{row.snapshot_id}</span>
                    )}
                    <span className="id">Content digest: {row.content_digest}</span>
                  </td>
                  <td>
                    <span className="id">{row.analysis_unit_id}</span>
                  </td>
                  <td>{row.analysis_revision_decimal}</td>
                  <td>{row.recorded_status}</td>
                  <td>{row.created_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav className="pagination" aria-label="Approved analysis pages">
        <span>Current page · up to 25 rows · Previous pages available: {page.history.length}</span>
        <button
          type="button"
          disabled={
            !canRead ||
            !['ready', 'error', 'unavailable'].includes(page.status) ||
            !page.history.length
          }
          onClick={() => controller.previousApprovedAnalyses()}
        >
          Previous
        </button>
        <button
          type="button"
          disabled={!canRead || page.status !== 'ready' || !page.next_after}
          onClick={() => controller.nextApprovedAnalyses()}
        >
          Next
        </button>
      </nav>
      <section aria-labelledby="selected-analysis-heading">
        <h3 id="selected-analysis-heading">Selected approved analysis</h3>
        {!selected && <p>Select an active analysis to inspect approved content.</p>}
        {selected && (
          <>
            <p>
              Snapshot <span className="id">{selected.snapshot_id}</span> ·{' '}
              {selected.recorded_status}
            </p>
            {detail.status === 'loading' && <p role="status">Loading approved content…</p>}
            {['error', 'unavailable', 'conflict'].includes(detail.status) && (
              <div className="error" role="alert">
                <p>
                  {detail.error ||
                    (detail.status === 'conflict'
                      ? 'The recorded analysis has changed. Refresh the list before opening it again.'
                      : 'Approved content is unavailable with current access.')}
                </p>
                {detail.status === 'conflict' ? (
                  <button
                    type="button"
                    disabled={!canRead}
                    onClick={() => controller.refreshApprovedAnalyses()}
                  >
                    Refresh analysis list
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!canRead || selected.recorded_status !== 'active'}
                    onClick={() => controller.openApprovedAnalysis(selected)}
                  >
                    Retry content
                  </button>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                controller.closeApprovedAnalysis();
                opener.current?.focus();
              }}
            >
              Close analysis
            </button>
            {value && (
              <section aria-label="Approved analysis content">
                <h4>Approved content</h4>
                <p>Created at (UTC): {value.created_at}</p>
                <details>
                  <summary>Review</summary>
                  <Value name="Review" value={value.review} />
                </details>
                {Object.entries(value.content).map(([key, item]) => (
                  <details key={key} open={key === 'summary'}>
                    <summary>{label(key)}</summary>
                    <Value name={label(key)} value={item} />
                  </details>
                ))}
              </section>
            )}
          </>
        )}
      </section>
    </section>
  );
}
