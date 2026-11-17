import React from 'react';
import { reportWorkspaceRecoveryBlocks } from './protocol.js';

const identityLabels = {
  verified: 'Verified sample identity',
  provider_resolved: 'Provider-resolved identity',
  user_asserted: 'User-asserted identity · not verified',
};

function SampleDetails({ sample }) {
  return (
    <dl>
      <dt>Sample ID</dt>
      <dd>{sample.sample_id}</dd>
      <dt>Name</dt>
      <dd>{sample.name ?? 'No name provided'}</dd>
      <dt>SHA-256</dt>
      <dd>{sample.sha256}</dd>
      <dt>Size (bytes)</dt>
      <dd>{sample.size_bytes_decimal ?? 'Not provided'}</dd>
      <dt>Identity</dt>
      <dd>{identityLabels[sample.identity_status]}</dd>
    </dl>
  );
}

function SubjectPages({ kind, page, controller }) {
  const label = kind === 'samples' ? 'Sample' : 'Analysis unit';
  return (
    <nav className="pagination" aria-label={`${label} pages`}>
      <span>Page {page.history.length + 1} · up to 25 rows</span>
      <button
        type="button"
        disabled={page.status !== 'ready' || !page.history.length}
        onClick={() => controller.previousSubjects(kind)}
      >
        Previous
      </button>
      <button
        type="button"
        disabled={page.status !== 'ready' || !page.next_after}
        onClick={() => controller.nextSubjects(kind)}
      >
        Next
      </button>
    </nav>
  );
}

function SubjectList({ kind, page, selected, controller }) {
  const samples = kind === 'samples';
  const label = samples ? 'samples' : 'analysis units';
  return (
    <section aria-labelledby={`${kind}-heading`}>
      <div className="panel-heading">
        <h3 id={`${kind}-heading`}>{samples ? 'Samples' : 'Analysis units'}</h3>
        <button
          type="button"
          disabled={page.status === 'loading'}
          onClick={() => controller.refreshSubjects(kind)}
        >
          Refresh {label}
        </button>
      </div>
      {page.status === 'loading' && <p role="status">Loading {label}…</p>}
      {page.status === 'error' && (
        <div role="alert">
          <p>{page.error}</p>
          <button type="button" onClick={() => controller.refreshSubjects(kind)}>
            Retry {label}
          </button>
        </div>
      )}
      {page.status === 'ready' &&
        (page.items.length ? (
          <div className="table-scroll">
            <table>
              <caption className="sr-only">
                {samples ? 'Samples' : 'Analysis units'} on the current authorized page
              </caption>
              <thead>
                <tr>
                  <th scope="col">{samples ? 'Sample' : 'Analysis unit'}</th>
                  <th scope="col">{samples ? 'Size (bytes)' : 'Subject'}</th>
                  <th scope="col">{samples ? 'Identity' : 'Primary sample'}</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((row) => (
                  <tr
                    key={samples ? row.sample_id : row.analysis_unit_id}
                    aria-selected={
                      samples
                        ? selected?.sample_id === row.sample_id
                        : selected?.analysis_unit_id === row.analysis_unit_id
                    }
                  >
                    <td>
                      <button
                        type="button"
                        className="case-open"
                        aria-label={
                          samples
                            ? `Select sample ${row.sample_id}`
                            : `Select analysis unit ${row.analysis_unit_id}`
                        }
                        onClick={() =>
                          samples ? controller.selectSample(row) : controller.selectUnit(row)
                        }
                      >
                        {samples ? (row.name ?? row.sha256) : row.analysis_unit_id}
                      </button>
                      {samples && (
                        <>
                          <span className="id">{row.sha256}</span>
                          <span className="id">{row.sample_id}</span>
                        </>
                      )}
                    </td>
                    <td>
                      {samples
                        ? (row.size_bytes_decimal ?? 'Not provided')
                        : row.subject_kind === 'sample'
                          ? 'Sample-linked'
                          : 'Indicator-only'}
                    </td>
                    <td>
                      {samples
                        ? identityLabels[row.identity_status]
                        : (row.primary_sample?.name ?? row.primary_sample_id ?? 'None')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No readable {label} on this page.</p>
        ))}
      <SubjectPages kind={kind} page={page} controller={controller} />
    </section>
  );
}

export function SubjectPanel({ controller, state }) {
  const [sha256, setSha256] = React.useState('');
  const [size, setSize] = React.useState('');
  const [name, setName] = React.useState('');
  const [subjectKind, setSubjectKind] = React.useState('sample');
  const [validation, setValidation] = React.useState('');
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  const { samples, units, selectedSample, selectedUnit } = state.subjects;
  const pending = state.subjectPending;
  const archived = state.selected?.state === 'archived';
  const offlineBlocked =
    reportWorkspaceRecoveryBlocks(state) ||
    !!state.authoringPending ||
    (state.authoringRecovery != null && state.authoringRecovery !== 'ready') ||
    !!state.offlinePending ||
    (state.offlineRecovery != null && state.offlineRecovery !== 'ready');
  const blocked =
    offlineBlocked ||
    state.auth !== 'ready' ||
    state.sending ||
    !!state.pending ||
    !!state.manualPending ||
    !!state.reviewPending ||
    (state.reviewRecovery != null && state.reviewRecovery !== 'ready') ||
    (state.manualRecovery != null && state.manualRecovery !== 'ready') ||
    !!pending ||
    state.subjectRecovery !== 'ready' ||
    state.recovery !== 'ready' ||
    archived;
  function register(event) {
    event.preventDefault();
    if (blocked) return;
    const hash = sha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      setValidation('Enter a SHA-256 hash containing exactly 64 hexadecimal characters.');
      return;
    }
    if (size !== '' && (!/^(?:0|[1-9][0-9]*)$/.test(size) || !Number.isSafeInteger(Number(size)))) {
      setValidation('Size must be a whole number from 0 to 9007199254740991, or left empty.');
      return;
    }
    setValidation('');
    controller.registerSample({
      sha256: hash,
      size_bytes: size === '' ? null : Number(size),
      name: name === '' ? null : name,
    });
  }
  return (
    <section className="panel" aria-labelledby="subjects-heading">
      <h2 id="subjects-heading">Case subjects</h2>
      {(state.reviewPending ||
        (state.reviewRecovery != null && state.reviewRecovery !== 'ready')) && (
        <p role="status">
          Resolve draft review recovery before creating or replaying subject commands.
        </p>
      )}
      <p>
        Register sample metadata, then explicitly create an analysis unit. Metadata is not a malware
        verdict.
      </p>
      {archived && <p>Archived case: subject metadata is read-only.</p>}
      {state.pending && (
        <p role="status">
          Resolve the saved case-creation command before registering a sample or creating a unit.
        </p>
      )}
      {state.subjectRecovery === 'unknown' && (
        <p role="status">Checking subject recovery storage…</p>
      )}
      {state.subjectRecovery === 'unavailable' && (
        <section className="recovery" aria-labelledby="subject-storage-heading">
          <h3 id="subject-storage-heading">Subject recovery storage is unavailable</h3>
          <p>
            Recheck storage before a new subject command or replay. Any known saved command remains
            unchanged.
          </p>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.recheckSubjectStorage()}
          >
            Recheck subject recovery storage
          </button>
        </section>
      )}
      {pending && (
        <section className="recovery" aria-labelledby="subject-recovery-heading">
          <h3 id="subject-recovery-heading">Subject command awaiting confirmation</h3>
          <p>
            {pending.operation === 'sample' ? 'Sample registration' : 'Analysis unit creation'} for
            original case <span className="id">{pending.case_id}</span>
          </p>
          {pending.case_id !== state.selected?.case_id && (
            <p>This command belongs to another case. Replay sends it to its original case.</p>
          )}
          <p>
            Replay uses the saved body, request ID and idempotency key. The operation may already
            have committed on the server.
          </p>
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={
                state.sending ||
                state.subjectRecovery !== 'ready' ||
                !!state.reviewPending ||
                offlineBlocked ||
                (state.reviewRecovery != null && state.reviewRecovery !== 'ready')
              }
              onClick={() => controller.replaySubject()}
            >
              Replay saved subject command
            </button>
            <button type="button" disabled={state.sending} onClick={() => setConfirmDiscard(true)}>
              Discard saved subject command
            </button>
          </div>
          {confirmDiscard && (
            <section aria-labelledby="subject-discard-heading">
              <h4 id="subject-discard-heading">Discard local subject recovery?</h4>
              <p>
                This removes only the local recovery command for case {pending.case_id}. It cannot
                undo an operation that may already have committed on the server.
              </p>
              <div className="actions">
                <button
                  type="button"
                  disabled={state.sending}
                  onClick={() => {
                    setConfirmDiscard(false);
                    controller.discardSubject();
                  }}
                >
                  Confirm discard subject recovery
                </button>
                <button
                  type="button"
                  disabled={state.sending}
                  onClick={() => setConfirmDiscard(false)}
                >
                  Keep saved subject command
                </button>
              </div>
            </section>
          )}
        </section>
      )}
      <SubjectList
        kind="samples"
        page={samples}
        selected={selectedSample}
        controller={controller}
      />
      <section aria-labelledby="selected-sample-heading">
        <h3 id="selected-sample-heading">Selected sample</h3>
        {selectedSample ? (
          <SampleDetails sample={selectedSample} />
        ) : (
          <p>Select a listed sample or register one below.</p>
        )}
      </section>
      <form onSubmit={register} aria-labelledby="register-sample-heading">
        <h3 id="register-sample-heading">Register hash-only sample</h3>
        <label htmlFor="subject-sha256">SHA-256</label>
        <input
          id="subject-sha256"
          value={sha256}
          onChange={(event) => setSha256(event.target.value)}
          disabled={blocked}
          required
          spellCheck={false}
          autoCapitalize="none"
        />
        <label htmlFor="subject-size">Size in bytes (optional)</label>
        <input
          id="subject-size"
          type="text"
          inputMode="numeric"
          value={size}
          onChange={(event) => setSize(event.target.value)}
          disabled={blocked}
          aria-describedby="subject-size-help"
        />
        <p className="muted" id="subject-size-help">
          Whole number up to 9007199254740991. Leave empty when unknown.
        </p>
        <label htmlFor="subject-name">Sample name (optional)</label>
        <input
          id="subject-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={blocked}
        />
        <p className="muted">
          Registration asserts a hash and optional size; it does not verify possession of file
          bytes.
        </p>
        {validation && (
          <p className="error" role="alert">
            {validation}
          </p>
        )}
        <button type="submit" className="primary" disabled={blocked || !sha256.trim()}>
          Register sample
        </button>
      </form>
      <SubjectList
        kind="analysis-units"
        page={units}
        selected={selectedUnit}
        controller={controller}
      />
      <section aria-labelledby="selected-unit-heading">
        <h3 id="selected-unit-heading">Selected analysis unit</h3>
        {selectedUnit ? (
          <>
            <dl>
              <dt>Analysis unit ID</dt>
              <dd>{selectedUnit.analysis_unit_id}</dd>
              <dt>Subject</dt>
              <dd>{selectedUnit.subject_kind === 'sample' ? 'Sample-linked' : 'Indicator-only'}</dd>
              <dt>Primary sample ID</dt>
              <dd>{selectedUnit.primary_sample_id ?? 'None'}</dd>
              {selectedUnit.receipt_confirmed && (
                <>
                  <dt>Creation</dt>
                  <dd>Confirmed by server receipt</dd>
                </>
              )}
            </dl>
            {selectedUnit.primary_sample && (
              <>
                <h4>Linked sample</h4>
                <SampleDetails sample={selectedUnit.primary_sample} />
              </>
            )}
            <p>
              Selection prepares the later evidence and review step. No analysis has been run here.
            </p>
          </>
        ) : (
          <p>Select a listed analysis unit or explicitly create one below.</p>
        )}
      </section>
      <form
        aria-labelledby="create-unit-heading"
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked && (subjectKind === 'indicator_only' || selectedSample))
            controller.createUnit({
              subject_kind: subjectKind,
              primary_sample_id: subjectKind === 'sample' ? selectedSample.sample_id : null,
            });
        }}
      >
        <h3 id="create-unit-heading">Create analysis unit</h3>
        <label htmlFor="subject-kind">Unit subject</label>
        <select
          id="subject-kind"
          value={subjectKind}
          disabled={blocked}
          onChange={(event) => setSubjectKind(event.target.value)}
        >
          <option value="sample">Selected sample</option>
          <option value="indicator_only">Indicator-only (no sample)</option>
        </select>
        {subjectKind === 'sample' ? (
          <p>
            {selectedSample
              ? `Primary sample: ${selectedSample.sample_id}`
              : 'Choose a sample from the list before creating a sample-linked unit.'}
          </p>
        ) : (
          <p>This unit will have no primary sample.</p>
        )}
        <button
          type="submit"
          className="primary"
          disabled={blocked || (subjectKind === 'sample' && !selectedSample)}
        >
          Create analysis unit
        </button>
      </form>
    </section>
  );
}
