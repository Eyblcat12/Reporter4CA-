import { useState } from 'react';
import { reportWorkspaceRecoveryBlocks } from './protocol.js';

const roles = {
  artifact: 'Artifact',
  unknown: 'Unknown',
  static_string: 'Static string',
  network_contact: 'Network contact',
  c2: 'Command and control',
  persistence_path: 'Persistence path',
};
const dispositions = {
  unconfirmed: 'Unconfirmed',
  unknown: 'Unknown',
  suspicious: 'Suspicious',
  malicious: 'Malicious',
  benign: 'Benign',
};
const confidence = { unknown: 'Unknown', low: 'Low', medium: 'Medium', high: 'High' };
const pageSize = 20;
const maxSelected = 1000;
const emptyEntries = new Map();
const emptyEntry = { role: '', disposition: '', kind: '', text: '', confidence: '' };

function sourceEligible(unit, evidence) {
  return (
    unit?.subject_kind === 'sample' &&
    !!unit.primary_sample?.sha256 &&
    evidence?.subject_sha256 === unit.primary_sample.sha256 &&
    evidence.source_type === 'manual_import' &&
    evidence.manual_origin === 'provider_export' &&
    evidence.media_type === 'application/json' &&
    evidence.recorded_availability === 'available' &&
    evidence.deletion_epoch_decimal === '0'
  );
}

function selectedBase(state, unit) {
  const row = state.drafts?.selected;
  const detail = state.draftDetail;
  if (
    !row ||
    row.analysis_unit_id !== unit?.analysis_unit_id ||
    state.drafts.status !== 'ready' ||
    !state.drafts.items.includes(row) ||
    detail?.status !== 'ready' ||
    detail.mode !== 'content' ||
    detail.value?.content?.schema_version !== '1.1' ||
    detail.value.draft_id !== row.draft_id ||
    detail.value.analysis_revision_decimal !== row.analysis_revision_decimal ||
    detail.value.draft_digest !== row.draft_digest ||
    detail.value.evidence_set_digest !== row.evidence_set_digest ||
    detail.value.analysis_revision_decimal === '9223372036854775807'
  )
    return null;
  return detail.value;
}

function needsAssessment({ role, disposition }) {
  return (
    !['artifact', 'unknown'].includes(role) || !['unconfirmed', 'unknown'].includes(disposition)
  );
}

function Options({ values }) {
  return Object.entries(values).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));
}

function OccurrenceFields({ index, entry, update, disabled }) {
  const label = 'Occurrence ' + (index + 1);
  return (
    <div>
      <label>
        {label} role
        <select
          value={entry.role}
          onChange={(e) => update({ role: e.target.value })}
          disabled={disabled}
        >
          <option value="">Choose a role</option>
          <Options values={roles} />
        </select>
      </label>
      <label>
        {label} disposition
        <select
          value={entry.disposition}
          onChange={(e) => update({ disposition: e.target.value })}
          disabled={disabled}
        >
          <option value="">Choose a disposition</option>
          <Options values={dispositions} />
        </select>
      </label>
      {entry.role && entry.disposition && needsAssessment(entry) && (
        <>
          <p>Explain the basis for this analyst interpretation of the occurrence.</p>
          <label>
            {label} assessment kind
            <select
              value={entry.kind}
              onChange={(e) => update({ kind: e.target.value })}
              disabled={disabled}
            >
              <option value="">Choose a kind</option>
              <option value="inference">Inference</option>
              <option value="hypothesis">Hypothesis</option>
            </select>
          </label>
          <label>
            {label} confidence
            <select
              value={entry.confidence}
              onChange={(e) => update({ confidence: e.target.value })}
              disabled={disabled}
            >
              <option value="">Choose confidence</option>
              <Options values={confidence} />
            </select>
          </label>
          <label>
            {label} assessment
            <textarea
              value={entry.text}
              rows={3}
              maxLength={32768}
              onChange={(e) => update({ text: e.target.value })}
              disabled={disabled}
            />
          </label>
        </>
      )}
    </div>
  );
}

function PageControls({ label, first, count, setPage }) {
  if (count <= pageSize) return null;
  return (
    <nav className="pagination" aria-label={label + ' pages'}>
      <span>
        {first + 1}–{Math.min(first + pageSize, count)} of {count}
      </span>
      <button type="button" disabled={first === 0} onClick={() => setPage(first / pageSize - 1)}>
        Previous {label}
      </button>
      <button
        type="button"
        disabled={first + pageSize >= count}
        onClick={() => setPage(first / pageSize + 1)}
      >
        Next {label}
      </button>
    </nav>
  );
}

function ProviderContext({ preview }) {
  const [assessmentPage, setAssessmentPage] = useState(0);
  const [warningPage, setWarningPage] = useState(0);
  const assessments = preview.provider_assessments;
  const warnings = preview.warnings;
  const assessmentFirst = assessmentPage * pageSize;
  const warningFirst = warningPage * pageSize;
  return (
    <details>
      <summary>Provider context and validation warnings</summary>
      <p>{assessments.length} provider assessment records.</p>
      <p>Completeness: {preview.completeness.status}</p>
      {assessments.length > 0 && (
        <>
          <ol start={assessmentFirst + 1}>
            {assessments.slice(assessmentFirst, assessmentFirst + pageSize).map((row) => (
              <li key={row.json_pointer}>
                <p>{row.engine_name ?? row.engine_key ?? row.category}</p>
                <dl>
                  <dt>Category</dt>
                  <dd>{row.category ?? 'Unspecified'}</dd>
                  {row.count !== undefined && (
                    <>
                      <dt>Count</dt>
                      <dd>{row.count}</dd>
                    </>
                  )}
                  {row.result != null && (
                    <>
                      <dt>Result</dt>
                      <dd className="offline-vt-literal">{row.result}</dd>
                    </>
                  )}
                  <dt>Source pointer</dt>
                  <dd className="offline-vt-literal">{row.json_pointer}</dd>
                </dl>
              </li>
            ))}
          </ol>
          <PageControls
            label="assessments"
            first={assessmentFirst}
            count={assessments.length}
            setPage={setAssessmentPage}
          />
        </>
      )}
      {warnings.length > 0 && (
        <>
          <p>{warnings.length} validation warnings.</p>
          <ul>
            {warnings.slice(warningFirst, warningFirst + pageSize).map((warning, index) => (
              <li key={warningFirst + index}>
                {warning.code} at <code className="offline-vt-literal">{warning.json_pointer}</code>
              </li>
            ))}
          </ul>
          <PageControls
            label="warnings"
            first={warningFirst}
            count={warnings.length}
            setPage={setWarningPage}
          />
        </>
      )}
    </details>
  );
}

function OccurrenceList({ observations, selected, update, disabled }) {
  const [page, setPage] = useState(0);
  const count = observations.length;
  if (!count) return <p>This export has no selectable typed occurrences.</p>;
  const first = Math.min(page * pageSize, Math.floor((count - 1) / pageSize) * pageSize);
  return (
    <>
      <h3>Typed occurrences</h3>
      <p role="status">{selected.size} selected</p>
      <ol start={first + 1}>
        {observations.slice(first, first + pageSize).map((row, offset) => {
          const index = first + offset;
          const entry = selected.get(index);
          const selectable = row.value.original_value.length > 0;
          return (
            <li key={index}>
              <label>
                <input
                  type="checkbox"
                  checked={!!entry}
                  disabled={disabled || !selectable || (!entry && selected.size >= maxSelected)}
                  onChange={(e) => update(index, e.target.checked ? emptyEntry : null)}
                />
                Select occurrence {index + 1} ({row.value.kind})
              </label>
              <dl>
                <dt>Original value</dt>
                <dd>
                  {selectable ? (
                    <code className="offline-vt-literal">{row.value.original_value}</code>
                  ) : (
                    'Empty value'
                  )}
                </dd>
                <dt>Source pointer</dt>
                <dd>
                  <code className="offline-vt-literal">{row.json_pointer}</code>
                </dd>
                <dt>Normalization</dt>
                <dd>{row.value.status}</dd>
              </dl>
              {entry && (
                <OccurrenceFields
                  index={index}
                  entry={entry}
                  disabled={disabled}
                  update={(change) => update(index, { ...entry, ...change })}
                />
              )}
            </li>
          );
        })}
      </ol>
      <PageControls label="occurrences" first={first} count={count} setPage={setPage} />
    </>
  );
}

function PendingSelection({ pending }) {
  return (
    <section aria-label="Original offline selection">
      <h3>Original selection awaiting confirmation</h3>
      <dl>
        <dt>Case ID</dt>
        <dd>{pending.case_id}</dd>
        <dt>Analysis unit</dt>
        <dd>{pending.analysis_unit_id}</dd>
        <dt>Evidence ID</dt>
        <dd>{pending.evidence_id}</dd>
        <dt>Base revision</dt>
        <dd>{pending.base.revision}</dd>
        <dt>Original draft basis</dt>
        <dd>{pending.base.draft_id ?? 'First draft (' + pending.initial_language + ')'}</dd>
        <dt>Request ID</dt>
        <dd>{pending.request_id}</dd>
      </dl>
      <p>
        The server may already have saved this draft. Reopen the original source and restore the
        same selection of {pending.selected_count} occurrences and their exact assessments. Local
        recovery contains no assessment text.
      </p>
    </section>
  );
}

function samePins(left, right) {
  return !!left && !!right && Object.keys(left).every((key) => left[key] === right[key]);
}

function activeInspection(state, unit, evidence) {
  if (state.offlinePreview.status !== 'ready') return null;
  const inspection = state.offlinePreview.value;
  const binding = inspection?.source_binding;
  if (
    !sourceEligible(unit, evidence) ||
    binding?.scope?.workspace_id !== state.context?.workspace_id ||
    binding?.scope?.case_id !== state.selected?.case_id ||
    binding?.scope?.customer_id !== state.selected?.customer_id ||
    binding?.analysis_unit_id !== unit.analysis_unit_id ||
    binding?.evidence_id !== evidence.evidence_id ||
    binding?.capture_id !== evidence.capture_id ||
    binding?.artifact_sha256 !== evidence.artifact_sha256 ||
    binding?.envelope_digest !== evidence.envelope_digest ||
    binding?.custody_revision !== evidence.custody_revision_decimal
  )
    return null;
  return inspection;
}

function OfflineEditor({ controller, state, unit, evidence }) {
  const [baseMode, setBaseMode] = useState('');
  const [language, setLanguage] = useState('');
  const [selection, setSelection] = useState({ digest: null, entries: emptyEntries });
  const [consent, setConsent] = useState(null);
  const [discard, setDiscard] = useState(null);
  const pending = state.offlinePending;
  const receipt = state.offlineReceipt;
  const inspection = activeInspection(state, unit, evidence);
  const preview = inspection?.preview;
  const currentBase = selectedBase(state, unit);
  const eligible = sourceEligible(unit, evidence);
  const matchingCase =
    pending?.case_id === state.selected?.case_id &&
    pending?.customer_id === state.selected?.customer_id;
  const originalSource =
    matchingCase &&
    pending?.analysis_unit_id === unit?.analysis_unit_id &&
    pending?.evidence_id === evidence?.evidence_id;
  const originalPreview = originalSource && samePins(pending?.source_pin, inspection?.source_pin);
  const selected = selection.digest === preview?.preview_digest ? selection.entries : emptyEntries;
  const baseReady = baseMode === 'initial' ? !!language : baseMode === 'append' && !!currentBase;
  const mutationBlocked =
    reportWorkspaceRecoveryBlocks(state) ||
    state.sending ||
    state.offlineRecovery !== 'ready' ||
    !!state.authoringPending ||
    (state.authoringRecovery != null && state.authoringRecovery !== 'ready') ||
    !!(state.pending || state.subjectPending || state.manualPending || state.reviewPending) ||
    [state.recovery, state.subjectRecovery, state.manualRecovery, state.reviewRecovery].some(
      (recovery) => recovery !== 'ready',
    );
  const editable =
    eligible &&
    preview?.expected_subject_match === 'match' &&
    (pending ? originalPreview : state.selected?.state === 'open');
  const candidateBase = pending ? pending.base : baseMode === 'append' ? currentBase : null;
  const confirmed =
    !!consent &&
    consent.inspection === inspection &&
    consent.pending === pending &&
    consent.unit === unit &&
    consent.evidence === evidence &&
    consent.base === candidateBase;
  const complete = [...selected.values()].every(
    (entry) =>
      !!entry.role &&
      !!entry.disposition &&
      (!needsAssessment(entry) || (!!entry.kind && !!entry.confidence && !!entry.text.trim())),
  );
  const validChoice =
    editable &&
    (pending ? selected.size === pending.selected_count : baseReady) &&
    selected.size > 0 &&
    complete;
  const canSend = !mutationBlocked && validChoice && confirmed;

  function update(index, value) {
    setSelection((previous) => {
      const entries = new Map(previous.digest === preview.preview_digest ? previous.entries : []);
      if (value) entries.set(index, value);
      else entries.delete(index);
      return { digest: preview.preview_digest, entries };
    });
    setConsent(null);
  }

  function send() {
    if (!canSend) return;
    const selectedRows = [...selected].sort(([left], [right]) => left - right);
    const input = {
      confirmed: true,
      initial_language: pending
        ? pending.initial_language
        : baseMode === 'initial'
          ? language
          : null,
      selected: selectedRows.map(([index, entry]) => ({
        observation_index: index,
        role: entry.role,
        disposition: entry.disposition,
        human_assessment: needsAssessment(entry)
          ? { kind: entry.kind, confidence: entry.confidence, text: entry.text.normalize('NFC') }
          : null,
      })),
    };
    setConsent(null);
    if (pending) controller.replayOfflineSelection(input);
    else controller.createOfflineSelection(input);
  }

  return (
    <section className="panel review-actions offline-vt-panel" aria-labelledby="offline-vt-heading">
      <div className="panel-heading">
        <h2 id="offline-vt-heading">Offline VirusTotal evidence</h2>
        <button
          type="button"
          disabled={
            !eligible ||
            !!(pending && !originalSource) ||
            state.sending ||
            state.offlinePreview.status === 'loading'
          }
          onClick={() => {
            setConsent(null);
            controller.loadOfflinePreview();
          }}
        >
          {inspection ? 'Reload offline preview' : 'Open offline preview'}
        </button>
      </div>
      {!eligible && (
        <p>
          Select a sample-linked analysis unit and its available JSON evidence from a manual
          provider export.
        </p>
      )}
      {receipt?.case_id === state.selected?.case_id && receipt?.draft && (
        <p role="status">
          Draft {receipt.draft.draft_id}, revision {receipt.draft.analysis_revision_decimal}, was
          saved as proposed. Open it in the draft list to inspect its current state and submit for
          review.
        </p>
      )}
      {state.offlineRecovery === 'unavailable' && (
        <div className="error" role="alert">
          <p>Offline selection recovery storage is unavailable.</p>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.recheckOfflineStorage()}
          >
            Recheck offline recovery
          </button>
        </div>
      )}
      {pending && (
        <>
          <PendingSelection pending={pending} />
          {!originalSource && <p>Select the original case, unit and evidence before replay.</p>}
          {originalSource && inspection && !originalPreview && (
            <p role="alert">
              This preview differs from the original selection. Inspect the draft list before
              discarding the recovery entry.
            </p>
          )}
        </>
      )}
      {state.offlinePreview.status === 'loading' && <p role="status">Opening offline preview…</p>}
      {state.offlinePreview.error && (
        <p className="error" role="alert">
          {state.offlinePreview.error}
        </p>
      )}
      {preview && (
        <>
          <p>
            Reported sample SHA-256: <code>{preview.reported_subject_sha256}</code>
          </p>
          <p>
            Reported sample match: {preview.expected_subject_match}. Provider results are context
            for your analysis.
          </p>
          <ProviderContext key={'context:' + preview.preview_digest} preview={preview} />
          {!pending && editable && (
            <>
              <label>
                Draft basis
                <select
                  value={baseMode}
                  disabled={mutationBlocked}
                  onChange={(e) => {
                    setBaseMode(e.target.value);
                    setConsent(null);
                  }}
                >
                  <option value="">Choose a basis</option>
                  <option value="initial">Create the first draft</option>
                  <option value="append" disabled={!currentBase}>
                    Append to the selected draft
                  </option>
                </select>
              </label>
              {!currentBase && (
                <p>Select a draft in this unit and open its version 1.1 content to append.</p>
              )}
              {baseMode === 'append' && currentBase && (
                <p>
                  Base draft {currentBase.draft_id}, revision{' '}
                  {currentBase.analysis_revision_decimal}. Saving supersedes outstanding proposals
                  and review requests for this unit.
                </p>
              )}
              {baseMode === 'initial' && (
                <label>
                  Draft language
                  <select
                    value={language}
                    disabled={mutationBlocked}
                    onChange={(e) => {
                      setLanguage(e.target.value);
                      setConsent(null);
                    }}
                  >
                    <option value="">Choose a language</option>
                    <option value="en">English</option>
                    <option value="vi">Tiếng Việt</option>
                  </select>
                </label>
              )}
            </>
          )}
          <OccurrenceList
            key={'occurrences:' + preview.preview_digest}
            observations={preview.typed_observations}
            selected={selected}
            update={update}
            disabled={mutationBlocked || !editable}
          />
          {editable && (
            <>
              {validChoice && (
                <p>
                  {selected.size} selected {selected.size === 1 ? 'occurrence' : 'occurrences'} for{' '}
                  {candidateBase?.draft_id
                    ? 'base draft ' + candidateBase.draft_id
                    : 'the first draft (' + (pending?.initial_language ?? language) + ')'}
                  .
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={mutationBlocked || !validChoice}
                  onChange={(e) =>
                    setConsent(
                      e.target.checked
                        ? {
                            inspection,
                            pending,
                            unit,
                            evidence,
                            base: candidateBase,
                          }
                        : null,
                    )
                  }
                />
                {pending
                  ? 'I confirm replay of the exact original offline selection.'
                  : 'I confirm these occurrences, assessments and draft basis.'}
              </label>
              <button type="button" disabled={!canSend} onClick={send}>
                {pending ? 'Replay original offline selection' : 'Save proposed draft'}
              </button>
            </>
          )}
        </>
      )}
      {pending && (
        <div className="actions">
          {discard === pending ? (
            <>
              <p>
                Discard removes the local recovery entry. A server-side draft may already exist.
              </p>
              <button
                type="button"
                disabled={state.sending}
                onClick={() => {
                  setSelection({ digest: null, entries: emptyEntries });
                  setConsent(null);
                  setDiscard(null);
                  setBaseMode('');
                  setLanguage('');
                  controller.discardOfflineSelection();
                }}
              >
                Confirm discard offline recovery
              </button>
              <button type="button" onClick={() => setDiscard(null)}>
                Keep original recovery
              </button>
            </>
          ) : (
            <button type="button" disabled={state.sending} onClick={() => setDiscard(pending)}>
              Discard local offline recovery
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function OfflineVtPanel({ controller, state }) {
  if (
    state.auth !== 'ready' ||
    !state.offlinePreview ||
    (!state.selected && !state.offlinePending && state.offlineRecovery === 'ready')
  )
    return null;
  const unit = state.subjects?.selectedUnit;
  const evidence = state.evidence?.selected;
  return (
    <OfflineEditor
      key={[
        state.session?.principal_id,
        state.selected?.case_id,
        unit?.analysis_unit_id,
        evidence?.evidence_id,
        evidence?.custody_revision_decimal,
        ['idle', 'unavailable'].includes(state.offlinePreview.status),
      ].join(':')}
      controller={controller}
      state={state}
      unit={unit}
      evidence={evidence}
    />
  );
}
