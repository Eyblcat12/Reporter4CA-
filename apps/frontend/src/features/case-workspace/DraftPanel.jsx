import React from 'react';

const labels = {
  draft_id: 'Draft ID',
  analysis_unit_id: 'Analysis unit ID',
  analysis_revision: 'Analysis revision',
  analysis_revision_decimal: 'Analysis revision',
  draft_digest: 'Draft digest',
  evidence_set_digest: 'Evidence set digest',
  recorded_state: 'Recorded state',
  state: 'Current recorded state',
  created_at: 'Created at (UTC)',
  workspace_id: 'Workspace ID',
  customer_id: 'Customer ID',
  case_id: 'Case ID',
  primary_sample_id: 'Primary sample ID',
  subject_kind: 'Subject kind',
  scope_explanation: 'Scope explanation',
  schema_version: 'Schema version',
  canonicalization_profile: 'Canonicalization profile',
  identity_status: 'Identity status',
  size_bytes: 'Size (bytes)',
  claim_ids: 'Supporting claim IDs',
  citation_ids: 'Supporting citation IDs',
  contradicting_citation_ids: 'Contradicting citation IDs',
  related_claim_ids: 'Related claim IDs',
  original_citation_ids: 'Original-value citation IDs',
  normalization_version: 'Normalization version',
  normalization_kind: 'Normalization kind',
  normalization_status: 'Normalization status',
  action_status: 'Action status',
  detail_level: 'Detail level',
  variant_id: 'Variant ID',
  technique_id: 'ATT&CK technique ID',
  catalogue_version: 'ATT&CK catalogue version',
  rights_policy_ref: 'Source rights policy reference',
  policy_id: 'Policy ID',
  source_type: 'Source type',
  source_name: 'Source name',
  subject_sha256: 'Subject SHA-256',
  artifact_sha256: 'Artifact SHA-256',
  evidence_id: 'Evidence ID',
  collected_at: 'Collected at (UTC)',
  observed_at: 'Observed at (UTC)',
  asset_id: 'Asset ID',
  address_space: 'Address space',
  byte_length: 'Byte length',
  sha256: 'SHA-256',
  data: 'Base64 bytes',
  author_principal_id: 'Author principal ID',
  contributor_principal_ids: 'Contributor principal IDs',
};
const label = (key) =>
  labels[key] ?? key.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
const textStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };

function Collection({ name, items }) {
  const [offset, setOffset] = React.useState(0);
  const start = Math.min(offset, Math.max(0, Math.ceil(items.length / 10) - 1) * 10);
  return (
    <section aria-label={`${name} collection`}>
      <p>
        {items.length} {name.toLowerCase()} ·{' '}
        {items.length
          ? `showing ${start + 1}–${Math.min(start + 10, items.length)}`
          : 'none recorded'}
      </p>
      {!!items.length && (
        <ol start={start + 1}>
          {items.slice(start, start + 10).map((item, index) => (
            <li key={start + index}>
              {item && typeof item === 'object' ? (
                <details open>
                  <summary>
                    {name} {start + index + 1}
                    {item.id ? ` · ${item.id}` : item.variant_id ? ` · ${item.variant_id}` : ''}
                  </summary>
                  <Value value={item} name={`${name} ${start + index + 1}`} />
                </details>
              ) : (
                <Value value={item} name={name} />
              )}
            </li>
          ))}
        </ol>
      )}
      {items.length > 10 && (
        <nav className="pagination" aria-label={`${name} collection pages`}>
          <button type="button" disabled={start === 0} onClick={() => setOffset(start - 10)}>
            Previous {name.toLowerCase()}
          </button>
          <button
            type="button"
            disabled={start + 10 >= items.length}
            onClick={() => setOffset(start + 10)}
          >
            Next {name.toLowerCase()}
          </button>
        </nav>
      )}
    </section>
  );
}

function Value({ value, name }) {
  if (value === null || value === undefined) return <span>Not recorded</span>;
  if (Array.isArray(value)) return <Collection name={name} items={value} />;
  if (typeof value === 'object') {
    if (value.version === 'exact-utf8-v1' && typeof value.text === 'string') {
      return (
        <div>
          <p style={textStyle} aria-label={`${name} exact text`}>
            {value.text === '' ? <span>Empty text</span> : value.text}
          </p>
          <details>
            <summary>{name} exact byte metadata</summary>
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

function Narrative({ content }) {
  const sections = [
    ['Summary', 'summary'],
    ['Sample identity', 'sample'],
    ['Methods', 'methods'],
    ['Claims', 'claims'],
    ['Indicators', 'indicators'],
    ['Behaviors', 'behaviors'],
    ['Conclusion', 'conclusion'],
    ['Recommendations', 'recommendations'],
    ['Narrative variants', 'narrative_variants'],
    ['ATT&CK mappings', 'attack_mappings'],
    ['Limitations', 'limitations'],
    ['Provenance citations', 'citations'],
  ];
  const scopeKeys = [
    'schema_version',
    'canonicalization_profile',
    'workspace_id',
    'customer_id',
    'case_id',
    'analysis_unit_id',
    'primary_sample_id',
    'subject_kind',
    'analysis_revision',
    'language',
    'scope_explanation',
  ];
  return (
    <section aria-labelledby="draft-narrative-heading">
      <h3 id="draft-narrative-heading">Guarded draft content</h3>
      <p>
        This is draft content for inspection. Recorded state and readable content do not establish
        approval or export permission.
      </p>
      <section aria-label="Draft scope">
        <h4>Draft scope</h4>
        <Fields
          value={Object.fromEntries(
            scopeKeys
              .filter((key) => Object.hasOwn(content, key))
              .map((key) => [key, content[key]]),
          )}
        />
      </section>
      {sections.map(([name, key]) => (
        <section key={key} aria-label={name}>
          <h4>{name}</h4>
          <Value name={name} value={content[key]} />
        </section>
      ))}
    </section>
  );
}

export function DraftPanel({ controller, state }) {
  const page = state.drafts;
  if (!page || state.auth !== 'ready') return null;
  const detail = state.draftDetail ?? { status: 'idle', mode: null, value: null, error: '' };
  const selected = page.selected;
  const value =
    detail.status === 'ready' && detail.value?.draft_id === selected?.draft_id
      ? detail.value
      : null;
  const contentOpen =
    value &&
    detail.mode === 'content' &&
    value.content &&
    value.content.case_id === state.selected?.case_id;
  const canRead = state.auth === 'ready' && !!state.selected && !state.sending;
  function retryMetadata() {
    if (controller.refreshDraftMetadata) controller.refreshDraftMetadata();
    else if (selected) controller.selectDraft(selected);
  }
  return (
    <section className="panel draft-panel" aria-labelledby="drafts-heading">
      <div className="panel-heading">
        <h2 id="drafts-heading">Case drafts</h2>
        <button
          type="button"
          disabled={!canRead || page.status === 'loading'}
          onClick={() => controller.refreshDrafts()}
        >
          Refresh drafts
        </button>
      </div>
      <p>
        All recorded draft states and historical revisions for this case, ordered by draft ID.
        Choose a draft to load its guarded metadata, then explicitly open content.
      </p>
      <p className="muted">
        An index row does not establish source access, the latest revision, review eligibility or
        approval.
      </p>
      {page.status === 'loading' && <p role="status">Loading case drafts…</p>}
      {(page.status === 'error' || page.status === 'unavailable') && (
        <div className="error" role="alert">
          <p>{page.error || 'Case draft metadata is unavailable.'}</p>
          <button type="button" disabled={!canRead} onClick={() => controller.refreshDrafts()}>
            Retry drafts
          </button>
        </div>
      )}
      {page.status === 'ready' && !page.items.length && (
        <p role="status">No recorded drafts on this page.</p>
      )}
      {page.status === 'ready' && !!page.items.length && (
        <div
          className="table-scroll"
          role="region"
          aria-label="Scrollable draft headers"
          tabIndex={0}
        >
          <table>
            <caption className="sr-only">
              Case-wide recorded draft headers and historical revisions
            </caption>
            <thead>
              <tr>
                <th scope="col">Draft / digests</th>
                <th scope="col">Analysis unit</th>
                <th scope="col">Revision</th>
                <th scope="col">Recorded state</th>
                <th scope="col">Created at (UTC)</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => (
                <tr key={row.draft_id} aria-selected={row.draft_id === selected?.draft_id}>
                  <td>
                    <button
                      type="button"
                      className="case-open"
                      aria-label={`Inspect draft metadata ${row.draft_id}`}
                      disabled={!canRead}
                      onClick={() => controller.selectDraft(row)}
                    >
                      {row.draft_id}
                    </button>
                    <span className="id">Draft digest: {row.draft_digest}</span>
                    <span className="id">Evidence set digest: {row.evidence_set_digest}</span>
                  </td>
                  <td>
                    <span className="id">{row.analysis_unit_id}</span>
                  </td>
                  <td>{row.analysis_revision_decimal}</td>
                  <td>{row.recorded_state}</td>
                  <td>{row.created_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav className="pagination" aria-label="Draft pages">
        <span>Current page · up to 25 rows · Previous pages available: {page.history.length}</span>
        <button
          type="button"
          disabled={
            !canRead ||
            !['ready', 'error', 'unavailable'].includes(page.status) ||
            !page.history.length
          }
          onClick={() => controller.previousDrafts()}
        >
          Previous
        </button>
        <button
          type="button"
          disabled={!canRead || page.status !== 'ready' || !page.next_after}
          onClick={() => controller.nextDrafts()}
        >
          Next
        </button>
      </nav>
      <section aria-labelledby="selected-draft-heading">
        <h3 id="selected-draft-heading">Selected recorded draft</h3>
        {selected ? (
          <>
            <Fields value={selected} />
            {detail.status === 'loading' && (
              <p role="status">
                Loading guarded draft {detail.mode === 'content' ? 'content' : 'metadata'}…
              </p>
            )}
            {(detail.status === 'error' || detail.status === 'unavailable') && (
              <div className="error" role="alert">
                <p>
                  {detail.error || 'The requested draft detail is unavailable with current access.'}
                </p>
                <p>
                  The recorded header remains visible. Narrative is not retained after a failed
                  content request.
                </p>
                <button
                  type="button"
                  disabled={!canRead}
                  onClick={
                    detail.mode === 'content' ? () => controller.openDraftContent() : retryMetadata
                  }
                >
                  Retry draft {detail.mode === 'content' ? 'content' : 'metadata'}
                </button>
              </div>
            )}
            {value && (
              <section aria-label="Guarded draft metadata">
                <h4>Guarded draft metadata</h4>
                <Fields value={value} omit={['content']} />
              </section>
            )}
            <div className="actions">
              <button
                type="button"
                disabled={!canRead || detail.status === 'loading' || !!contentOpen}
                onClick={() => controller.openDraftContent()}
              >
                Open draft content
              </button>
              <button
                type="button"
                disabled={!canRead || (!contentOpen && detail.mode !== 'content')}
                onClick={() => controller.closeDraftContent()}
              >
                Close draft content
              </button>
            </div>
            {contentOpen && (
              <Narrative key={`${value.draft_id}:${value.draft_digest}`} content={value.content} />
            )}
          </>
        ) : (
          <p>Select a listed draft to inspect guarded metadata.</p>
        )}
      </section>
    </section>
  );
}
