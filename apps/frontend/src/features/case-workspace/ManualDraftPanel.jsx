import { useState } from 'react';
import { reportWorkspaceRecoveryBlocks } from './protocol.js';
import { manualDraftFields } from './draft-authoring-protocol.js';

const pageSize = 10;
const fieldNames = [
  'language',
  'summary',
  'methods',
  'scope_explanation',
  'claims',
  'indicators',
  'behaviors',
  'conclusion',
  'recommendations',
  'narrative_variants',
  'attack_mappings',
  'limitations',
  'citations',
];
const labels = {
  language: 'Language',
  summary: 'Summary',
  methods: 'Methods',
  scope_explanation: 'Scope explanation',
  claims: 'Claims',
  indicators: 'Indicators',
  behaviors: 'Behaviors',
  conclusion: 'Conclusion',
  recommendations: 'Recommendations',
  narrative_variants: 'Narrative variants',
  attack_mappings: 'ATT&CK mappings',
  limitations: 'Limitations',
  citations: 'Citations',
};
const confidence = ['high', 'medium', 'low', 'unknown'];
const roles = ['static_string', 'network_contact', 'c2', 'artifact', 'persistence_path', 'unknown'];
const dispositions = ['unconfirmed', 'suspicious', 'malicious', 'benign', 'unknown'];
const statuses = ['assessed', 'not_assessed', 'not_applicable'];
const title = (value) => value.replaceAll('_', ' ');
const inputField = (key, label, type = 'text', options = null) => ({ key, label, type, options });
const fields = {
  claims: [
    inputField('id', 'ID'),
    inputField('text', 'Text', 'long'),
    inputField('kind', 'Kind', 'select', [
      'direct_observation',
      'provider_assessment',
      'inference',
      'hypothesis',
    ]),
    inputField('confidence', 'Confidence', 'select', confidence),
    inputField('citation_ids', 'Supporting citation IDs', 'refs'),
    inputField('contradicting_citation_ids', 'Contradicting citation IDs', 'refs'),
  ],
  methods: [
    inputField('id', 'ID'),
    inputField('kind', 'Kind', 'select', ['static', 'dynamic', 'provider', 'manual']),
    inputField('tool', 'Tool'),
    inputField('version', 'Version'),
  ],
  behaviors: [
    inputField('id', 'ID'),
    inputField('category', 'Category'),
    inputField('text', 'Text', 'long'),
    inputField('claim_ids', 'Claim IDs', 'refs'),
    inputField('citation_ids', 'Citation IDs', 'refs'),
  ],
  recommendations: [
    inputField('id', 'ID'),
    inputField('text', 'Text', 'long'),
    inputField('related_claim_ids', 'Related claim IDs', 'refs'),
    inputField('rationale', 'Rationale', 'long'),
    inputField('priority', 'Priority', 'select', ['low', 'medium', 'high', 'critical']),
  ],
  attack_mappings: [
    inputField('id', 'ID'),
    inputField('technique_id', 'Technique ID'),
    inputField('catalogue_version', 'Catalogue version'),
    inputField('confidence', 'Confidence', 'select', confidence),
    inputField('claim_ids', 'Claim IDs', 'refs'),
    inputField('citation_ids', 'Citation IDs', 'refs'),
  ],
  narrative_sections: [
    inputField('section', 'Section', 'select', [
      'summary',
      'findings',
      'behaviors',
      'conclusion',
      'recommendations',
    ]),
    inputField('text', 'Text', 'long'),
    inputField('claim_ids', 'Claim IDs', 'refs'),
    inputField('citation_ids', 'Citation IDs', 'refs'),
  ],
};
function emptyFields() {
  return {
    language: '',
    summary: { text: '', claim_ids: [], citation_ids: [] },
    methods: [],
    scope_explanation: null,
    claims: [],
    indicators: [],
    behaviors: { status: '', reason: null, items: [] },
    conclusion: { status: '', reason: null, text: null, claim_ids: [], citation_ids: [] },
    recommendations: { status: '', reason: null, items: [] },
    narrative_variants: [],
    attack_mappings: [],
    limitations: [],
    citations: [],
  };
}
function nextId(items, prefix, key = 'id') {
  const used = new Set(items.map((item) => item[key]));
  for (let number = 1; number <= 1001; number++) {
    const candidate = prefix + '-' + number;
    if (!used.has(candidate)) return candidate;
  }
  return '';
}
const defaults = {
  claims: (items) => ({
    id: nextId(items, 'claim'),
    text: '',
    kind: '',
    confidence: '',
    citation_ids: [],
    contradicting_citation_ids: [],
  }),
  methods: (items) => ({ id: nextId(items, 'method'), kind: '', tool: '', version: '' }),
  behaviors: (items) => ({
    id: nextId(items, 'behavior'),
    category: '',
    text: '',
    claim_ids: [],
    citation_ids: [],
  }),
  recommendations: (items) => ({
    id: nextId(items, 'recommendation'),
    text: '',
    related_claim_ids: [],
    rationale: '',
    priority: '',
    action_status: 'proposed',
  }),
  attack_mappings: (items) => ({
    id: nextId(items, 'attack'),
    technique_id: '',
    catalogue_version: '',
    confidence: '',
    claim_ids: [],
    citation_ids: [],
  }),
  narrative_variants: (items) => ({
    variant_id: nextId(items, 'variant', 'variant_id'),
    language: '',
    detail_level: '',
    sections: [],
    claim_ids: [],
    citation_ids: [],
  }),
  narrative_sections: () => ({ section: '', text: '', claim_ids: [], citation_ids: [] }),
  citations: (items) => ({
    id: nextId(items, 'citation'),
    evidence_id: '',
    locator: { kind: 'text', value: '' },
  }),
  indicators: (items) => ({
    id: nextId(items, 'indicator'),
    type: '',
    normalization_kind: '',
    original: '',
    role: '',
    disposition: '',
    citation_ids: [],
    original_citation_ids: [],
  }),
};

function Field({ label, value, onChange, disabled, type = 'text', options, maximum = 8000 }) {
  return (
    <label>
      {label}
      {type === 'select' ? (
        <select
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        >
          <option value="">Choose a value</option>
          {options.map((option) => (
            <option key={option} value={option}>
              {title(option)}
            </option>
          ))}
        </select>
      ) : type === 'long' ? (
        <textarea
          value={value ?? ''}
          rows={3}
          maxLength={maximum * 2}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
      ) : (
        <input
          value={value ?? ''}
          maxLength={maximum * 2}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        />
      )}
    </label>
  );
}
function Refs({ label, value, onChange, disabled }) {
  const [entry, setEntry] = useState(null);
  const shown = entry?.parsed === value ? entry.raw : (value ?? []).join(', ');
  return (
    <label>
      {label}
      <input
        value={shown}
        maxLength={130000}
        disabled={disabled}
        onChange={(event) => {
          const raw = event.target.value;
          const parsed = raw === '' ? [] : raw.split(',').map((item) => item.trim());
          setEntry({ raw, parsed });
          onChange(parsed);
        }}
      />
    </label>
  );
}
function RowFields({ schema, value, onChange, label, disabled }) {
  return schema.map((field) =>
    field.type === 'refs' ? (
      <Refs
        key={field.key}
        label={label + ' ' + field.label}
        value={value[field.key]}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, [field.key]: next })}
      />
    ) : (
      <Field
        key={field.key}
        label={label + ' ' + field.label}
        value={value[field.key]}
        type={field.type}
        options={field.options}
        maximum={field.type === 'long' ? 32768 : 8000}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, [field.key]: next })}
      />
    ),
  );
}
function Collection({
  label,
  singular,
  items,
  onChange,
  create,
  renderRow,
  disabled,
  maximum = 1000,
}) {
  const [page, setPage] = useState(0);
  const first = items.length
    ? Math.min(page * pageSize, Math.floor((items.length - 1) / pageSize) * pageSize)
    : 0;
  return (
    <section aria-label={label}>
      <p>
        {items.length} {label.toLowerCase()}
      </p>
      {items.slice(first, first + pageSize).map((item, offset) => {
        const index = first + offset;
        const rowLabel = singular + ' ' + (index + 1);
        return (
          <fieldset key={index} disabled={disabled}>
            <legend>{rowLabel}</legend>
            {renderRow(
              item,
              (next) => onChange(items.map((old, at) => (at === index ? next : old))),
              rowLabel,
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(items.filter((_, at) => at !== index))}
            >
              Remove {rowLabel}
            </button>
          </fieldset>
        );
      })}
      <div className="actions">
        <button
          type="button"
          disabled={disabled || items.length >= maximum}
          onClick={() => {
            onChange([...items, create(items)]);
            setPage(Math.floor(items.length / pageSize));
          }}
        >
          Add {singular.toLowerCase()}
        </button>
        {items.length > pageSize && (
          <>
            <span>
              Rows {first + 1}–{Math.min(first + pageSize, items.length)} of {items.length}
            </span>
            <button
              type="button"
              disabled={first === 0}
              onClick={() => setPage(first / pageSize - 1)}
            >
              Previous {label.toLowerCase()}
            </button>
            <button
              type="button"
              disabled={first + pageSize >= items.length}
              onClick={() => setPage(first / pageSize + 1)}
            >
              Next {label.toLowerCase()}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
function PlainCollection({ kind, label, singular, value, onChange, disabled }) {
  return (
    <Collection
      label={label}
      singular={singular}
      items={value}
      onChange={onChange}
      disabled={disabled}
      create={defaults[kind]}
      renderRow={(row, update, rowLabel) => (
        <RowFields
          schema={fields[kind]}
          value={row}
          onChange={update}
          label={rowLabel}
          disabled={disabled}
        />
      )}
    />
  );
}
function NarrativeFields({ label, value, onChange, disabled, nullable = false }) {
  return (
    <>
      <Field
        label={label + ' text'}
        value={value.text}
        type="long"
        maximum={32768}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, text: nullable && next === '' ? null : next })}
      />
      <Refs
        label={label + ' claim IDs'}
        value={value.claim_ids}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, claim_ids: next })}
      />
      <Refs
        label={label + ' citation IDs'}
        value={value.citation_ids}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, citation_ids: next })}
      />
    </>
  );
}
function AssessmentFields({ kind, value, onChange, disabled }) {
  const label = labels[kind];
  return (
    <>
      <Field
        label={label + ' status'}
        value={value.status}
        type="select"
        options={statuses}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, status: next })}
      />
      <Field
        label={label + ' non-assessment reason'}
        value={value.reason}
        type="long"
        disabled={disabled}
        onChange={(next) => onChange({ ...value, reason: next === '' ? null : next })}
      />
      <p className="muted">
        Assessed content requires findings and no non-assessment reason. Other states require a
        reason and empty findings.
      </p>
      {kind === 'conclusion' ? (
        <NarrativeFields
          label="Conclusion"
          value={value}
          onChange={onChange}
          disabled={disabled}
          nullable
        />
      ) : (
        <PlainCollection
          kind={kind}
          label={label}
          singular={kind === 'behaviors' ? 'Behavior' : 'Recommendation'}
          value={value.items}
          disabled={disabled}
          onChange={(items) => onChange({ ...value, items })}
        />
      )}
    </>
  );
}
function CitationFields({ value, onChange, label, sources, schema, disabled, existing }) {
  const options = sources.map((source) => ({
    id: source.source_pin.evidence_id,
    name: source.provenance.source_name,
    kinds: source.locator_kinds,
    media: source.media_type,
  }));
  const current = options.find((source) => source.id === value.evidence_id);
  let kinds = current?.kinds ?? [];
  if (schema === '1.0') kinds = kinds.filter((kind) => kind !== 'json_pointer_exact');
  if (schema === '1.0' && current?.kinds.includes('json_pointer_exact'))
    kinds = [...kinds, 'json_pointer'];
  const original = existing.find(
    (row) => row.id === value.id && row.evidence_id === value.evidence_id,
  );
  const preserved = original?.locator.kind === 'address';
  if (original && !kinds.includes(value.locator.kind)) kinds = [...kinds, value.locator.kind];
  return (
    <>
      <Field
        label={label + ' ID'}
        value={value.id}
        disabled={disabled || preserved}
        onChange={(next) => onChange({ ...value, id: next })}
      />
      <label>
        {label} source
        <select
          value={value.evidence_id}
          disabled={disabled || preserved}
          onChange={(event) =>
            onChange({
              ...value,
              evidence_id: event.target.value,
              locator: { kind: 'text', value: '' },
            })
          }
        >
          <option value="">Choose a loaded source</option>
          {value.evidence_id && !current && (
            <option value={value.evidence_id}>Existing source {value.evidence_id}</option>
          )}
          {options.map((source) => (
            <option key={source.id} value={source.id}>
              {source.name} · {source.id}
            </option>
          ))}
        </select>
      </label>
      {preserved ? (
        <p>
          Preserved address locator {value.locator.value} ({value.locator.address_space}).
        </p>
      ) : (
        <>
          <Field
            label={label + ' locator kind'}
            value={value.locator.kind}
            type="select"
            options={kinds}
            disabled={disabled}
            onChange={(next) => onChange({ ...value, locator: { kind: next, value: '' } })}
          />
          <Field
            label={label + ' locator value'}
            value={value.locator.value}
            type="long"
            maximum={value.locator.kind === 'text' ? 8000 : 2048}
            disabled={disabled}
            onChange={(next) => onChange({ ...value, locator: { ...value.locator, value: next } })}
          />
          <p className="muted">
            {value.locator.kind === 'text'
              ? 'Use an exact NFC quote from the retained text. Use an exact JSON pointer for decomposed Unicode when eligible.'
              : 'Enter the exact source pointer. The server verifies the retained value.'}
          </p>
        </>
      )}
    </>
  );
}
function IndicatorFields({ value, onChange, label, disabled, schema }) {
  return (
    <>
      <Field
        label={label + ' ID'}
        value={value.id}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, id: next })}
      />
      <Field
        label={label + ' type'}
        value={value.type}
        type="select"
        options={['hash', 'ip', 'domain', 'url', 'filename', 'registry_key', 'mutex']}
        disabled={disabled}
        onChange={(next) =>
          onChange({ ...value, type: next, normalization_kind: next === 'hash' ? '' : next })
        }
      />
      {value.type === 'hash' && (
        <Field
          label={label + ' hash kind'}
          value={value.normalization_kind}
          type="select"
          options={['md5', 'sha1', 'sha256']}
          disabled={disabled}
          onChange={(next) => onChange({ ...value, normalization_kind: next })}
        />
      )}
      <Field
        label={label + ' original value'}
        value={value.original}
        type="long"
        maximum={schema === '1.0' ? 8000 : 4096}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, original: next })}
      />
      <Field
        label={label + ' role'}
        value={value.role}
        type="select"
        options={roles}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, role: next })}
      />
      <Field
        label={label + ' disposition'}
        value={value.disposition}
        type="select"
        options={dispositions}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, disposition: next })}
      />
      <Refs
        label={label + ' citation IDs'}
        value={value.citation_ids}
        disabled={disabled}
        onChange={(next) => onChange({ ...value, citation_ids: next })}
      />
      {schema === '1.1' && (
        <Refs
          label={label + ' exact original citation IDs'}
          value={value.original_citation_ids}
          disabled={disabled}
          onChange={(next) => onChange({ ...value, original_citation_ids: next })}
        />
      )}
      <p className="muted">
        The source must support the original value and your chosen role and disposition.
        {schema === '1.1'
          ? ' Original citations require exact pointers into eligible manual JSON.'
          : 'This draft retains its NFC version 1.0 format.'}
      </p>
    </>
  );
}
function VariantFields({ value, onChange, label, disabled }) {
  return (
    <>
      <RowFields
        schema={[
          inputField('variant_id', 'ID'),
          inputField('language', 'Language'),
          inputField('detail_level', 'Detail level', 'select', ['detailed', 'executive']),
          inputField('claim_ids', 'Claim IDs', 'refs'),
          inputField('citation_ids', 'Citation IDs', 'refs'),
        ]}
        value={value}
        onChange={onChange}
        label={label}
        disabled={disabled}
      />
      <Collection
        label={label + ' sections'}
        singular={label + ' section'}
        items={value.sections}
        onChange={(sections) => onChange({ ...value, sections })}
        create={defaults.narrative_sections}
        maximum={5}
        disabled={disabled}
        renderRow={(row, update, rowLabel) => (
          <RowFields
            schema={fields.narrative_sections}
            value={row}
            onChange={update}
            label={rowLabel}
            disabled={disabled}
          />
        )}
      />
    </>
  );
}
function guardedBase(state, unit) {
  const row = state.drafts?.selected;
  const detail = state.draftDetail;
  if (
    !row ||
    !unit ||
    row.analysis_unit_id !== unit.analysis_unit_id ||
    state.drafts.status !== 'ready' ||
    !state.drafts.items.includes(row) ||
    detail?.status !== 'ready' ||
    detail.mode !== 'content' ||
    detail.value?.draft_id !== row.draft_id ||
    detail.value.analysis_revision_decimal !== row.analysis_revision_decimal ||
    detail.value.draft_digest !== row.draft_digest ||
    detail.value.evidence_set_digest !== row.evidence_set_digest ||
    row.analysis_revision_decimal === '9223372036854775807'
  )
    return null;
  return detail.value;
}
function sameBase(view, pending) {
  const base = pending?.base;
  return (
    !!view &&
    !!base &&
    view.draft_id === base.draft_id &&
    view.analysis_revision_decimal === base.revision &&
    view.draft_digest === base.draft_digest &&
    view.evidence_set_digest === base.evidence_set_digest
  );
}
function sourceInUnit(source, state, unit) {
  return (
    source?.scope?.workspace_id === state.context?.workspace_id &&
    source.scope.customer_id === state.selected?.customer_id &&
    source.scope.case_id === state.selected?.case_id &&
    source.analysis_unit?.analysis_unit_id === unit?.analysis_unit_id
  );
}
function draftErrors(value) {
  const errors = [];
  if (
    !value.summary.text.trim() ||
    !value.summary.claim_ids.length ||
    !value.summary.citation_ids.length
  )
    errors.push('Summary requires text, claim IDs and citation IDs.');
  if (
    !value.claims.length ||
    value.claims.some(
      (row) =>
        !row.id || !row.text.trim() || !row.kind || !row.confidence || !row.citation_ids.length,
    )
  )
    errors.push('Add cited claims with explicit kind and confidence.');
  if (
    !value.citations.length ||
    value.citations.some(
      (row) =>
        !row.id ||
        !row.evidence_id ||
        (row.locator.kind === 'text' &&
          (!row.locator.value.trim() ||
            row.locator.value !== row.locator.value.normalize('NFC'))) ||
        typeof row.locator.value !== 'string',
    )
  )
    errors.push('Add valid source locators. Text quotes must already be NFC.');
  if (!value.methods.length && !value.scope_explanation?.trim())
    errors.push('Add methods or explain the analysis scope.');
  if (!value.limitations.length || value.limitations.some((item) => !item.trim()))
    errors.push('State at least one limitation.');
  for (const name of ['behaviors', 'conclusion', 'recommendations']) {
    const section = value[name];
    const present =
      name === 'conclusion'
        ? !!section.text || !!section.claim_ids.length || !!section.citation_ids.length
        : !!section.items.length;
    if (
      !section.status ||
      (section.status === 'assessed'
        ? !present || section.reason !== null
        : present || !section.reason?.trim())
    )
      errors.push(
        labels[name] + ' requires an explicit assessment state and matching findings or reason.',
      );
  }

  const identifiers = (rows, label, key = 'id') => {
    const ids = rows.map((row) => row[key]);
    if (new Set(ids).size !== ids.length) errors.push(label + ' contains duplicate IDs.');
    return new Set(ids);
  };
  const claimIds = identifiers(value.claims, 'Claims');
  const citationIds = identifiers(value.citations, 'Citations');
  for (const [rows, label] of [
    [value.methods, 'Methods'],
    [value.indicators, 'Indicators'],
    [value.behaviors.items, 'Behaviors'],
    [value.recommendations.items, 'Recommendations'],
    [value.attack_mappings, 'ATT&CK mappings'],
  ])
    identifiers(rows, label);
  identifiers(value.narrative_variants, 'Narrative variants', 'variant_id');
  const references = (refs, allowed, label) => {
    if (new Set(refs).size !== refs.length || refs.some((id) => !allowed.has(id)))
      errors.push(label + ' contains duplicate or unknown references.');
  };
  for (const claim of value.claims) {
    references(claim.citation_ids, citationIds, 'Claim supporting citations');
    references(claim.contradicting_citation_ids, citationIds, 'Claim contradicting citations');
    if (claim.citation_ids.some((id) => claim.contradicting_citation_ids.includes(id)))
      errors.push('A claim cannot use the same citation as support and contradiction.');
  }
  for (const indicator of value.indicators) {
    references(indicator.citation_ids, citationIds, 'Indicator citations');
    references(
      indicator.original_citation_ids,
      new Set(indicator.citation_ids),
      'Indicator origin citations',
    );
  }
  const narratives = [
    value.summary,
    ...value.behaviors.items,
    value.conclusion,
    ...value.attack_mappings,
  ];
  for (const variant of value.narrative_variants) {
    narratives.push(variant, ...variant.sections);
    for (const section of variant.sections) {
      references(section.claim_ids, new Set(variant.claim_ids), 'Variant section claims');
      references(section.citation_ids, new Set(variant.citation_ids), 'Variant section citations');
    }
  }
  for (const item of narratives) {
    references(item.claim_ids, claimIds, 'Narrative claims');
    references(item.citation_ids, citationIds, 'Narrative citations');
    const support = new Set(
      value.claims
        .filter((claim) => item.claim_ids.includes(claim.id))
        .flatMap((claim) => [...claim.citation_ids, ...claim.contradicting_citation_ids]),
    );
    if (item.citation_ids.some((id) => !support.has(id)))
      errors.push('Narrative citations must support the referenced claims.');
  }
  for (const item of value.recommendations.items)
    references(item.related_claim_ids, claimIds, 'Recommendation claims');
  return [...new Set(errors)];
}

function ManualEditor({ controller, state, unit }) {
  const [basis, setBasis] = useState(null);
  const [data, setData] = useState(emptyFields);
  const [dirty, setDirty] = useState([]);
  const [consent, setConsent] = useState(null);
  const [validation, setValidation] = useState([]);
  const [reset, setReset] = useState(false);
  const [discard, setDiscard] = useState(null);
  const pending = state.authoringPending;
  const activeBase = guardedBase(state, unit);
  const sources = (state.authoringSources ?? []).filter((source) =>
    sourceInUnit(source, state, unit),
  );
  const originalFields = basis?.view ? manualDraftFields(basis.view) : null;
  const effective = originalFields
    ? { ...originalFields, ...Object.fromEntries(dirty.map((name) => [name, data[name]])) }
    : data;
  const schema = basis?.view?.content.schema_version ?? '1.1';
  const originalCase =
    pending &&
    pending.case_id === state.selected?.case_id &&
    pending.customer_id === state.selected?.customer_id &&
    pending.analysis_unit_id === unit?.analysis_unit_id;
  const initialPending = pending?.base?.revision === '0';
  const basisReady =
    !!basis &&
    (pending
      ? originalCase && (initialPending ? basis.mode === 'initial' : sameBase(basis.view, pending))
      : basis.mode === 'initial' || basis.view === activeBase);
  const blocked =
    reportWorkspaceRecoveryBlocks(state) ||
    state.sending ||
    (!pending && state.selected?.state === 'archived') ||
    state.authoringRecovery !== 'ready' ||
    !!(
      state.pending ||
      state.subjectPending ||
      state.manualPending ||
      state.reviewPending ||
      state.offlinePending
    ) ||
    ['recovery', 'subjectRecovery', 'manualRecovery', 'reviewRecovery', 'offlineRecovery'].some(
      (name) => state[name] != null && state[name] !== 'ready',
    );
  const confirmed =
    !!consent &&
    consent.data === data &&
    consent.dirty === dirty &&
    consent.basis === basis &&
    consent.pending === pending &&
    consent.sources === state.authoringSources;
  const errors = basis ? draftErrors(effective) : [];
  const change = (name, value) => {
    setData((previous) => ({ ...previous, [name]: value }));
    setConsent(null);
    setValidation([]);
  };
  function choose(mode) {
    setValidation([]);
    setConsent(null);
    setDirty([]);
    if (mode === 'initial') {
      setData({ ...emptyFields(), language: pending?.initial_language ?? '' });
      setBasis({ mode: 'initial', view: null });
    } else if (activeBase && (!pending || sameBase(activeBase, pending))) {
      setData(manualDraftFields(activeBase));
      setBasis({ mode: 'edit', view: activeBase });
    } else {
      setValidation(['Select and open the exact original draft content before editing.']);
    }
  }
  function save() {
    if (blocked || !basisReady || !confirmed) return;
    const issues = draftErrors(effective);
    if (!effective.language) issues.push('Choose a draft language.');
    if (basis.mode === 'edit' && !dirty.length) issues.push('Select at least one field to change.');
    setValidation(issues);
    if (issues.length) return;
    const changes =
      basis.mode === 'initial'
        ? Object.fromEntries(fieldNames.map((name) => [name, data[name]]))
        : Object.fromEntries(dirty.map((name) => [name, data[name]]));
    const input = {
      confirmed: true,
      initial_language: basis.mode === 'initial' ? data.language : null,
      changes,
    };
    setConsent(null);
    if (pending) controller.replayDraftSave(input);
    else controller.createDraftSave(input);
  }
  function renderField(name) {
    const value = data[name];
    const set = (next) => change(name, next);
    if (name === 'language')
      return (
        <Field
          label="Draft language"
          value={value}
          disabled={blocked}
          type={basis.mode === 'initial' ? 'select' : 'text'}
          options={['en', 'vi']}
          onChange={set}
        />
      );
    if (name === 'summary')
      return <NarrativeFields label="Summary" value={value} onChange={set} disabled={blocked} />;
    if (name === 'scope_explanation')
      return (
        <Field
          label="Scope explanation"
          value={value}
          type="long"
          disabled={blocked}
          onChange={(next) => set(next === '' ? null : next)}
        />
      );
    if (['behaviors', 'conclusion', 'recommendations'].includes(name))
      return <AssessmentFields kind={name} value={value} onChange={set} disabled={blocked} />;
    if (name === 'limitations')
      return (
        <Collection
          label="Limitations"
          singular="Limitation"
          items={value}
          onChange={set}
          create={() => ''}
          disabled={blocked}
          renderRow={(row, update, rowLabel) => (
            <Field
              label={rowLabel + ' text'}
              value={row}
              type="long"
              onChange={update}
              disabled={blocked}
            />
          )}
        />
      );
    if (name === 'citations')
      return (
        <Collection
          label="Citations"
          singular="Citation"
          items={value}
          onChange={set}
          create={defaults.citations}
          disabled={blocked}
          renderRow={(row, update, rowLabel) => (
            <CitationFields
              value={row}
              onChange={update}
              label={rowLabel}
              sources={sources}
              schema={schema}
              disabled={blocked}
              existing={originalFields?.citations ?? []}
            />
          )}
        />
      );
    if (name === 'indicators')
      return (
        <Collection
          label="Indicators"
          singular="Indicator"
          items={value}
          onChange={set}
          create={defaults.indicators}
          disabled={blocked}
          renderRow={(row, update, rowLabel) => (
            <IndicatorFields
              value={row}
              onChange={update}
              label={rowLabel}
              disabled={blocked}
              schema={schema}
            />
          )}
        />
      );
    if (name === 'narrative_variants')
      return (
        <Collection
          label="Narrative variants"
          singular="Variant"
          items={value}
          onChange={set}
          create={defaults.narrative_variants}
          disabled={blocked}
          renderRow={(row, update, rowLabel) => (
            <VariantFields value={row} onChange={update} label={rowLabel} disabled={blocked} />
          )}
        />
      );
    return (
      <PlainCollection
        kind={name}
        label={labels[name]}
        singular={name === 'claims' ? 'Claim' : name === 'methods' ? 'Method' : 'Mapping'}
        value={value}
        onChange={set}
        disabled={blocked}
      />
    );
  }
  return (
    <section
      className="panel review-actions manual-draft-panel"
      aria-labelledby="manual-draft-heading"
    >
      <h2 id="manual-draft-heading">Manual analysis draft</h2>
      <p className="muted">References use the explicit row IDs, separated with commas.</p>
      <p>
        Select a unit, load its citation sources, then write the analysis and save a proposed
        revision.
      </p>
      {state.authoringReceipt && state.authoringReceipt.case_id === state.selected?.case_id && (
        <p role="status">
          Draft {state.authoringReceipt.draft_id}, revision{' '}
          {state.authoringReceipt.analysis_revision_decimal}, was saved. Open it in the recorded
          draft list to inspect and submit for independent review.
        </p>
      )}
      {pending && (
        <section aria-label="Original manual draft save">
          <h3>Manual draft awaiting confirmation</h3>
          <dl>
            <dt>Case</dt>
            <dd>{pending.case_id}</dd>
            <dt>Unit</dt>
            <dd>{pending.analysis_unit_id}</dd>
            <dt>Base revision</dt>
            <dd>{pending.base?.revision}</dd>
            <dt>Request ID</dt>
            <dd>{pending.request_id}</dd>
          </dl>
          <p>
            Restore the exact original fields, row IDs and source locators before replay. The server
            may already have saved this revision.
          </p>
          {pending.edited_fields && (
            <p>
              Original edited fields:{' '}
              {pending.edited_fields.map((name) => labels[name] ?? name).join(', ')}.
            </p>
          )}
          {!originalCase && <p>Select the original case and unit to reconstruct this save.</p>}
        </section>
      )}
      {state.authoringRecovery === 'unavailable' && (
        <div role="alert">
          <p>Manual draft recovery storage is unavailable.</p>
          <button
            type="button"
            disabled={state.sending}
            onClick={() => controller.recheckAuthoringStorage()}
          >
            Recheck manual draft recovery
          </button>
        </div>
      )}
      {unit && (
        <>
          <section aria-label="Manual draft sources">
            <h3>Citation sources</h3>
            <button
              type="button"
              disabled={
                state.sending ||
                !state.evidence?.selected ||
                state.authoringSource?.status === 'loading'
              }
              onClick={() => {
                setConsent(null);
                controller.loadAuthoringSource();
              }}
            >
              {state.authoringSource?.status === 'loading'
                ? 'Loading citation source…'
                : 'Load selected citation source'}
            </button>
            {state.authoringSource?.error && <p role="alert">{state.authoringSource.error}</p>}
            {sources.length ? (
              <ul>
                {sources.map((source) => (
                  <li key={source.source_pin.evidence_id}>
                    {source.provenance.source_name} · {source.source_pin.evidence_id}
                  </li>
                ))}
              </ul>
            ) : (
              <p>Select evidence above and load its current citation metadata.</p>
            )}
          </section>
          {!basis ? (
            <div className="actions">
              <button
                type="button"
                disabled={blocked || !!(pending && !initialPending)}
                onClick={() => choose('initial')}
              >
                Start first manual draft
              </button>
              <button
                type="button"
                disabled={
                  blocked ||
                  !activeBase ||
                  !!(pending && (initialPending || !sameBase(activeBase, pending)))
                }
                onClick={() => choose('edit')}
              >
                Edit selected draft
              </button>
            </div>
          ) : (
            <>
              <p>
                {basis.mode === 'initial'
                  ? 'First draft, version 1.1.'
                  : 'Editing draft ' +
                    basis.view.draft_id +
                    ', base revision ' +
                    basis.view.analysis_revision_decimal +
                    ', version ' +
                    schema +
                    '.'}
              </p>
              {!basisReady && (
                <p role="alert">
                  The selected draft differs from this form. Restore its original guarded base or
                  reset the form.
                </p>
              )}
              {basis.mode === 'edit' && (
                <p>
                  Untouched fields retain their original values. Saving supersedes outstanding
                  proposals and review requests for this unit.
                </p>
              )}
              {fieldNames.map((name) => (
                <details
                  key={name}
                  open={
                    basis.mode === 'initial'
                      ? ['language', 'citations', 'claims', 'summary'].includes(name)
                      : dirty.includes(name)
                  }
                >
                  <summary>{labels[name]}</summary>
                  {basis.mode === 'edit' && (
                    <label>
                      <input
                        type="checkbox"
                        checked={dirty.includes(name)}
                        disabled={blocked}
                        onChange={(event) => {
                          setDirty((previous) =>
                            event.target.checked
                              ? [...previous, name]
                              : previous.filter((field) => field !== name),
                          );
                          setConsent(null);
                          setValidation([]);
                        }}
                      />
                      Change {labels[name].toLowerCase()}
                    </label>
                  )}
                  {(basis.mode === 'initial' || dirty.includes(name)) && renderField(name)}
                </details>
              ))}
              {validation.length > 0 && (
                <div role="alert">
                  <ul>
                    {validation.map((message) => (
                      <li key={message}>{message}</li>
                    ))}
                  </ul>
                </div>
              )}
              <button
                type="button"
                disabled={blocked}
                onClick={() => setValidation(draftErrors(effective))}
              >
                Check manual draft
              </button>
              <p>
                {basis.mode === 'initial' ? 'New draft' : dirty.length + ' fields changed'} ·{' '}
                {effective.claims.length} claims · {effective.indicators.length} indicators ·{' '}
                {effective.citations.length} citations
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={blocked || !basisReady}
                  onChange={(event) =>
                    setConsent(
                      event.target.checked
                        ? { data, dirty, basis, pending, sources: state.authoringSources }
                        : null,
                    )
                  }
                />
                {pending
                  ? 'I confirm replay of the exact original manual draft.'
                  : 'I confirm this analysis, sources and draft basis.'}
              </label>
              <button
                type="button"
                className="primary"
                disabled={
                  blocked ||
                  !basisReady ||
                  !confirmed ||
                  !!errors.length ||
                  !effective.language ||
                  (basis.mode === 'edit' && !dirty.length)
                }
                onClick={save}
              >
                {pending ? 'Replay original manual draft' : 'Save manual draft'}
              </button>
              {reset ? (
                <div>
                  <p>
                    Resetting clears the current form text. Saved server revisions remain available.
                  </p>
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() => {
                      setBasis(null);
                      setData(emptyFields());
                      setDirty([]);
                      setConsent(null);
                      setValidation([]);
                      setReset(false);
                    }}
                  >
                    Confirm reset manual form
                  </button>
                  <button type="button" disabled={blocked} onClick={() => setReset(false)}>
                    Keep current form
                  </button>
                </div>
              ) : (
                <button type="button" disabled={blocked} onClick={() => setReset(true)}>
                  Reset manual form
                </button>
              )}
            </>
          )}
        </>
      )}
      {pending && (
        <div>
          {discard === pending ? (
            <>
              <p>Removing local recovery cannot undo a committed server revision.</p>
              <button
                type="button"
                disabled={state.sending}
                onClick={() => {
                  setConsent(null);
                  setDiscard(null);
                  setBasis(null);
                  setData(emptyFields());
                  setDirty([]);
                  setValidation([]);
                  controller.discardDraftSave();
                }}
              >
                Confirm discard manual draft recovery
              </button>
              <button type="button" disabled={state.sending} onClick={() => setDiscard(null)}>
                Keep manual draft recovery
              </button>
            </>
          ) : (
            <button type="button" disabled={state.sending} onClick={() => setDiscard(pending)}>
              Discard local manual draft recovery
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function ManualDraftPanel({ controller, state }) {
  if (state.auth !== 'ready' || state.authoringRecovery == null) return null;
  const unit = state.subjects?.selectedUnit;
  return (
    <ManualEditor
      key={[
        state.session?.principal_id,
        state.selected?.case_id,
        unit?.analysis_unit_id,
        state.authoringEpoch ?? 0,
      ].join(':')}
      controller={controller}
      state={state}
      unit={unit}
    />
  );
}
