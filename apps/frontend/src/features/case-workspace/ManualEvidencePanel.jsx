import React from 'react';
import { reportWorkspaceRecoveryBlocks, strictJSON } from './protocol.js';
import { manualImportBlockReason, parseManualPending } from './manual-protocol.js';

const unknown = (value) => value ?? 'Unknown / not provided';
const origins = {
  provider_export: 'Provider export (manual, unverified)',
  local_export: 'Local export',
  analyst_file: 'Analyst file',
  unknown: 'Unknown origin',
};
const metadataLabels = {
  source_name: 'Source name',
  origin: 'Manual origin',
  import_label: 'Import label',
  original_source_name: 'Original source name',
  subject_sha256: 'Asserted subject SHA-256',
  attribution: 'Attribution',
};

function Values({ values }) {
  return values.length ? (
    <ul>
      {values.map((value) => (
        <li key={value}>{value}</li>
      ))}
    </ul>
  ) : (
    'None declared'
  );
}

function RetentionRule({ rule, label }) {
  return (
    <section aria-label={`${label} retention terms`}>
      <h5>{label} retention</h5>
      <dl>
        <dt>Decision</dt>
        <dd>{unknown(rule.decision)}</dd>
        <dt>Basis reference</dt>
        <dd>{unknown(rule.basis_ref)}</dd>
        <dt>Maximum duration (seconds)</dt>
        <dd>{unknown(rule.max_duration_seconds_decimal)}</dd>
        <dt>Expires at (UTC)</dt>
        <dd>{unknown(rule.expires_at)}</dd>
        <dt>Reviewed no expiry</dt>
        <dd>
          {rule.reviewed_no_expiry === null
            ? 'Unknown / not provided'
            : rule.reviewed_no_expiry
              ? 'Yes'
              : 'No'}
        </dd>
        <dt>Maximum bytes</dt>
        <dd>{unknown(rule.max_bytes_decimal)}</dd>
      </dl>
    </section>
  );
}

function BasisTerms({ item }) {
  const controls = item.controls;
  return (
    <>
      <dl>
        <dt>Policy ID</dt>
        <dd>{item.policy_id}</dd>
        <dt>Policy version</dt>
        <dd>{item.policy_version_decimal}</dd>
        <dt>Policy digest</dt>
        <dd>{item.policy_digest}</dd>
        <dt>Classification</dt>
        <dd>{item.classification}</dd>
        <dt>Purpose</dt>
        <dd>{item.purpose}</dd>
        <dt>Allowed audiences</dt>
        <dd>
          <Values values={item.allowed_audiences} />
        </dd>
        <dt>Reviewed at (UTC)</dt>
        <dd>{unknown(item.reviewed_at)}</dd>
        <dt>Contract reference</dt>
        <dd>{unknown(item.contract_ref)}</dd>
        <dt>Revoked at (UTC)</dt>
        <dd>{unknown(item.revoked_at)}</dd>
      </dl>
      <div className="table-scroll">
        <table>
          <caption>Recorded source actions for {item.policy_id}</caption>
          <thead>
            <tr>
              <th scope="col">Action</th>
              <th scope="col">Decision</th>
              <th scope="col">Maximum bytes</th>
              <th scope="col">Destinations</th>
              <th scope="col">Evidence reference</th>
              <th scope="col">Valid until (UTC)</th>
            </tr>
          </thead>
          <tbody>
            {item.actions.map((right) => (
              <tr key={right.action}>
                <th scope="row">{right.action}</th>
                <td>{right.decision}</td>
                <td>{unknown(right.max_bytes_decimal)}</td>
                <td>
                  <Values values={right.destination_allowlist} />
                </td>
                <td>{unknown(right.evidence_ref)}</td>
                <td>{unknown(right.valid_until)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!item.actions.length && <p>No source actions are declared.</p>}
      {controls ? (
        <section aria-label={`Controls for ${item.policy_id}`}>
          <h4>Retention controls</h4>
          <dl>
            <dt>Controls ID</dt>
            <dd>{controls.controls_id}</dd>
            <dt>Controls version</dt>
            <dd>{controls.version_decimal}</dd>
            <dt>Controls digest</dt>
            <dd>{controls.body_digest}</dd>
            <dt>Reviewed at (UTC)</dt>
            <dd>{unknown(controls.reviewed_at)}</dd>
            <dt>Basis reference</dt>
            <dd>{unknown(controls.basis_ref)}</dd>
          </dl>
          <RetentionRule label="Raw" rule={controls.raw} />
          <RetentionRule label="Derived" rule={controls.derived} />
        </section>
      ) : (
        <p>Retention controls are unknown. This basis cannot be used for an import.</p>
      )}
    </>
  );
}

function FrozenCommand({ pending, command }) {
  return (
    <>
      <dl>
        <dt>Original case</dt>
        <dd>{pending.case_id}</dd>
        <dt>Original customer</dt>
        <dd>{pending.customer_id}</dd>
        <dt>SHA-256 of exact file</dt>
        <dd>{pending.artifact_sha256}</dd>
        <dt>File size (bytes)</dt>
        <dd>{pending.artifact_size_bytes_decimal}</dd>
        <dt>Media type</dt>
        <dd>{command.media_type}</dd>
        {Object.entries(metadataLabels).map(([name, label]) => (
          <React.Fragment key={name}>
            <dt>{label}</dt>
            <dd>
              {name === 'origin'
                ? origins[command.metadata[name]]
                : unknown(command.metadata[name])}
            </dd>
          </React.Fragment>
        ))}
      </dl>
      <h4>Original reviewed basis</h4>
      <dl className="pins">
        {Object.entries(command.basis).map(([name, value]) => (
          <React.Fragment key={name}>
            <dt>{name.replaceAll('_', ' ')}</dt>
            <dd>{value}</dd>
          </React.Fragment>
        ))}
      </dl>
      <p>
        The saved metadata and basis remain fixed. Reselect the exact original file to replay the
        same command.
      </p>
    </>
  );
}

function ManualPanelView({ controller, state }) {
  const [metadata, setMetadata] = React.useState({
    source_name: '',
    origin: '',
    import_label: '',
    original_source_name: '',
    subject_sha256: '',
    attribution: '',
  });
  const [mediaType, setMediaType] = React.useState('');
  const [confirmedFor, setConfirmedFor] = React.useState(null);
  const [hasFile, setHasFile] = React.useState(false);
  const [hasReplayFile, setHasReplayFile] = React.useState(false);
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  const [validation, setValidation] = React.useState('');
  const fileInput = React.useRef(null),
    replayInput = React.useRef(null);
  const page = state.manualBases,
    pending = state.manualPending;
  const archived = state.selected?.state === 'archived';
  const busy =
    state.auth !== 'ready' ||
    state.sending ||
    !!state.pending ||
    !!state.subjectPending ||
    !!state.reviewPending ||
    !!state.offlinePending ||
    !!state.authoringPending;
  const storageBlocked =
    reportWorkspaceRecoveryBlocks(state) ||
    state.recovery !== 'ready' ||
    state.subjectRecovery !== 'ready' ||
    state.manualRecovery !== 'ready' ||
    (state.reviewRecovery != null && state.reviewRecovery !== 'ready') ||
    (state.offlineRecovery != null && state.offlineRecovery !== 'ready') ||
    (state.authoringRecovery != null && state.authoringRecovery !== 'ready');
  const blocked = busy || storageBlocked || !!pending || archived || !state.selected;
  const selected =
    page.status === 'ready' && page.items.includes(page.selected) ? page.selected : null;
  const confirmed = !!selected && confirmedFor === selected;
  let importBlock = null;
  if (selected) {
    try {
      importBlock = manualImportBlockReason(selected, Date.now());
    } catch {
      importBlock =
        'The displayed raw-retention terms could not be validated. Refresh them before import.';
    }
  }

  let frozen = null;
  if (pending) {
    try {
      const checked = parseManualPending(JSON.stringify(pending), pending);
      frozen = strictJSON(checked.command, 128 * 1024);
      if (
        !frozen?.metadata ||
        typeof frozen.metadata !== 'object' ||
        !frozen.basis ||
        typeof frozen.basis !== 'object'
      )
        frozen = null;
    } catch {
      /* Recovery remains blocked. */
    }
  }
  const sameCase =
    pending &&
    pending.case_id === state.selected?.case_id &&
    pending.customer_id === state.selected?.customer_id;
  const replayBlocked = busy || storageBlocked || !sameCase || !frozen;
  const complete =
    !!selected?.controls &&
    !importBlock &&
    !!metadata.source_name.trim() &&
    !!metadata.origin &&
    !!metadata.import_label.trim() &&
    !!mediaType &&
    confirmed &&
    hasFile;
  function create(event) {
    event.preventDefault();
    if (blocked) return;
    const file = fileInput.current?.files?.[0];
    if (!complete || !file) {
      setValidation(
        'Choose a basis, complete the source fields, select a media type and file, and confirm applicability.',
      );
      return;
    }
    setValidation('');
    fileInput.current.value = '';
    setHasFile(false);
    setConfirmedFor(null);
    controller.createManualEvidence(
      {
        metadata: Object.fromEntries(
          Object.entries(metadata).map(([name, value]) => [name, value === '' ? null : value]),
        ),
        media_type: mediaType,
        applicability_confirmed: true,
      },
      file,
    );
  }
  function replay() {
    const file = replayInput.current?.files?.[0];
    if (replayBlocked || !file) return;
    replayInput.current.value = '';
    setHasReplayFile(false);
    controller.replayManualEvidence(file);
  }
  return (
    <section className="panel" aria-labelledby="manual-evidence-heading">
      <h2 id="manual-evidence-heading">Manual evidence import</h2>
      <p>
        Review the source terms and declare how they apply to your source. Case access and basis
        selection do not grant source permission. Manual provenance remains unverified.
      </p>
      {importBlock && <p role="alert">{importBlock}</p>}
      {archived && (
        <p>Archived case: new manual imports are unavailable. Recorded terms remain readable.</p>
      )}
      {state.manualRecovery === 'unknown' && (
        <p role="status">Checking manual evidence recovery storage…</p>
      )}
      {state.manualRecovery === 'unavailable' && (
        <div role="alert">
          <p>
            Manual evidence recovery storage is unavailable. New imports and replay remain blocked;
            any known saved command is retained.
          </p>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.recheckManualStorage()}
          >
            Recheck manual evidence recovery
          </button>
        </div>
      )}
      {(state.pending || state.subjectPending) && (
        <p role="status">
          Resolve the saved case or subject command before importing manual evidence.
        </p>
      )}
      {pending && (
        <section className="recovery" aria-labelledby="manual-recovery-heading">
          <h3 id="manual-recovery-heading">Manual import awaiting confirmation</h3>
          <p>
            The import may already have committed on the server. A failed or lost response does not
            mean it was rolled back.
          </p>
          {frozen ? (
            <FrozenCommand pending={pending} command={frozen} />
          ) : (
            <p role="alert">The saved command cannot be displayed safely. Replay is blocked.</p>
          )}
          {!sameCase && <p>Select the original case and customer shown above before replay.</p>}
          <label htmlFor="manual-replay-file">Reselect original file</label>
          <input
            id="manual-replay-file"
            type="file"
            ref={replayInput}
            disabled={replayBlocked}
            onChange={(event) => setHasReplayFile(!!event.target.files?.length)}
          />
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={replayBlocked || !hasReplayFile}
              onClick={replay}
            >
              Replay saved manual import
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirmDiscard(true)}>
              Discard saved manual import
            </button>
          </div>
          {confirmDiscard && (
            <section aria-labelledby="manual-discard-heading">
              <h4 id="manual-discard-heading">Discard local manual recovery?</h4>
              <p>
                This removes the local recovery command only. It cannot undo an import that may
                already have committed on the server.
              </p>
              <div className="actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDiscard(false);
                    controller.discardManualEvidence();
                  }}
                >
                  Confirm discard manual recovery
                </button>
                <button type="button" disabled={busy} onClick={() => setConfirmDiscard(false)}>
                  Keep saved manual import
                </button>
              </div>
            </section>
          )}
        </section>
      )}
      {state.selected && (
        <section aria-labelledby="manual-bases-heading">
          <div className="panel-heading">
            <h3 id="manual-bases-heading">Current source terms</h3>
            <button
              type="button"
              disabled={page.status === 'loading'}
              onClick={() => controller.refreshManualBases()}
            >
              Refresh source terms
            </button>
          </div>
          {page.status === 'loading' && <p role="status">Loading source terms…</p>}
          {page.status === 'error' && (
            <div role="alert">
              <p>{page.error}</p>
              <button type="button" onClick={() => controller.refreshManualBases()}>
                Retry source terms
              </button>
            </div>
          )}
          {page.status === 'ready' &&
            (page.items.length ? (
              <fieldset>
                <legend>Choose a reviewed basis explicitly</legend>
                {page.items.map((item) => (
                  <div key={item.policy_id}>
                    <label>
                      <input
                        type="radio"
                        name="manual-basis"
                        style={{ width: 'auto' }}
                        checked={selected === item}
                        disabled={blocked}
                        onChange={() => {
                          setConfirmedFor(null);
                          controller.selectManualBasis(item);
                        }}
                      />
                      {item.policy_id} · version {item.policy_version_decimal}
                    </label>
                    <details>
                      <summary>Full terms for {item.policy_id}</summary>
                      <BasisTerms item={item} />
                    </details>
                  </div>
                ))}
              </fieldset>
            ) : (
              <p>
                No source terms on this page. Ask the curator to clarify the legal basis for your
                source.
              </p>
            ))}
          <nav className="pagination" aria-label="Source terms pages">
            <span>Page {page.history.length + 1} · up to 25 rows</span>
            <button
              type="button"
              disabled={page.status !== 'ready' || !page.history.length}
              onClick={() => controller.previousManualBases()}
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page.status !== 'ready' || !page.next_after}
              onClick={() => controller.nextManualBases()}
            >
              Next
            </button>
          </nav>
        </section>
      )}
      {(state.reviewPending ||
        (state.reviewRecovery != null && state.reviewRecovery !== 'ready')) && (
        <p role="status">Resolve draft review recovery before importing evidence.</p>
      )}
      {state.selected && !pending && (
        <form onSubmit={create} aria-labelledby="manual-create-heading">
          <h3 id="manual-create-heading">Import an inert text or JSON file</h3>
          {!selected && <p>Choose a reviewed basis from the current page before importing.</p>}
          {selected && !selected.controls && (
            <p>This selected basis has no retention controls. Import is unavailable.</p>
          )}
          <label htmlFor="manual-source-name">Source name</label>
          <input
            id="manual-source-name"
            required
            maxLength={8000}
            value={metadata.source_name}
            disabled={blocked}
            onChange={(event) => setMetadata({ ...metadata, source_name: event.target.value })}
          />
          <label htmlFor="manual-origin">Manual origin</label>
          <select
            id="manual-origin"
            required
            value={metadata.origin}
            disabled={blocked}
            onChange={(event) => setMetadata({ ...metadata, origin: event.target.value })}
          >
            <option value="">Choose an origin</option>
            {Object.entries(origins).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <label htmlFor="manual-import-label">Import label</label>
          <input
            id="manual-import-label"
            required
            maxLength={512}
            value={metadata.import_label}
            disabled={blocked}
            onChange={(event) => setMetadata({ ...metadata, import_label: event.target.value })}
          />
          <label htmlFor="manual-original-name">Original source name (optional)</label>
          <input
            id="manual-original-name"
            maxLength={256}
            value={metadata.original_source_name}
            disabled={blocked}
            onChange={(event) =>
              setMetadata({ ...metadata, original_source_name: event.target.value })
            }
          />
          <label htmlFor="manual-subject-hash">Asserted subject SHA-256 (optional)</label>
          <input
            id="manual-subject-hash"
            maxLength={64}
            pattern="[0-9a-f]{64}"
            value={metadata.subject_sha256}
            disabled={blocked}
            onChange={(event) => setMetadata({ ...metadata, subject_sha256: event.target.value })}
            aria-describedby="manual-subject-help"
          />
          <p className="muted" id="manual-subject-help">
            An optional subject claim, separate from the hash of the imported file. It does not
            verify sample identity.
          </p>
          <label htmlFor="manual-attribution">Attribution (optional)</label>
          <input
            id="manual-attribution"
            maxLength={8000}
            value={metadata.attribution}
            disabled={blocked}
            onChange={(event) => setMetadata({ ...metadata, attribution: event.target.value })}
          />
          <label htmlFor="manual-media">File media type</label>
          <select
            id="manual-media"
            required
            value={mediaType}
            disabled={blocked}
            onChange={(event) => setMediaType(event.target.value)}
          >
            <option value="">Choose a media type</option>
            <option value="text/plain">Plain text (up to 2 MiB)</option>
            <option value="application/json">JSON object (up to 20 MiB)</option>
          </select>
          <label htmlFor="manual-file">Inert source file</label>
          <input
            id="manual-file"
            type="file"
            required
            ref={fileInput}
            disabled={blocked}
            accept="text/plain,application/json,.txt,.json"
            onChange={(event) => setHasFile(!!event.target.files?.length)}
            aria-describedby="manual-file-help"
          />
          <p className="muted" id="manual-file-help">
            Choose UTF-8 plain text or a JSON object. Select the media type yourself; the extension
            and browser MIME do not establish it. The server checks the bytes and current rights,
            retention and holds.
          </p>
          <label>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={confirmed}
              disabled={blocked || !selected?.controls}
              onChange={(event) => setConfirmedFor(event.target.checked ? selected : null)}
            />
            I have reviewed the selected terms and confirm this basis applies to my declared manual
            source.
          </label>
          {validation && (
            <p className="error" role="alert">
              {validation}
            </p>
          )}
          <button type="submit" className="primary" disabled={blocked || !complete}>
            Import manual evidence
          </button>
        </form>
      )}
      {state.manualReceipt && (
        <section aria-labelledby="manual-receipt-heading" role="status">
          <h3 id="manual-receipt-heading">Manual import confirmed</h3>
          <dl>
            {Object.entries(state.manualReceipt).map(([name, value]) => (
              <React.Fragment key={name}>
                <dt>{name.replaceAll('_', ' ')}</dt>
                <dd>{unknown(value)}</dd>
              </React.Fragment>
            ))}
          </dl>
          <p>
            Select the actual evidence entry to inspect its recorded metadata. This receipt does not
            approve analysis or a report.
          </p>
        </section>
      )}
    </section>
  );
}

export function ManualEvidencePanel({ controller, state }) {
  if (!state.manualBases) return null;
  const identity = [
    state.auth,
    state.context?.workspace_id,
    state.session?.principal_id,
    state.session?.session_id,
    state.session?.generation,
    state.selected?.customer_id,
    state.selected?.case_id,
    state.manualPending?.request_id,
    state.pending?.request_id,
    state.subjectPending?.request_id,
  ].join('|');
  return <ManualPanelView key={identity} controller={controller} state={state} />;
}
