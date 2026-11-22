import {
  STORAGE_KEY,
  csrfCookie,
  authorizationURL,
  closed,
  freezePending,
  makeAPI,
  parseContext,
  parsePage,
  parsePending,
  parseReceipt,
  parseSession,
} from './protocol.js';

import {
  SUBJECT_STORAGE_KEY,
  freezeSubjectPending,
  parseSubjectPage,
  parseSubjectPending,
  parseSampleReceipt,
  parseUnitReceipt,
} from './subject-protocol.js';
import { parseEvidencePage } from './evidence-protocol.js';
import { parseDraftPage, parseDraftMetadata, parseDraftView } from './draft-protocol.js';
import { parseApprovedAnalysisPage, parseApprovedAnalysisView } from './report-protocol.js';
import {
  REPORT_CONTEXT_STORAGE_KEY,
  parseReportContextPage,
  reportContextDetailPath,
  parseReportContextDetail,
  parseReportContextPending,
  prepareReportContext,
  rebuildReportContext,
  reportContextMutationPath,
  parseReportContextReceipt,
} from './report-context-protocol.js';
import {
  REPORT_ASSOCIATION_STORAGE_KEY,
  parseReportAssociationPage,
  reportAssociationDetailPath,
  parseReportAssociationDetail,
  parseReportAssociationPending,
  prepareReportAssociation,
  rebuildReportAssociation,
  reportAssociationMutationPath,
  parseReportAssociationReceipt,
} from './report-association-protocol.js';
import {
  REPORT_BINDING_STORAGE_KEY,
  parseReportTemplateCatalog,
  parseStandalonePackCatalog,
  parseStandaloneBindingReceipt,
  parseStandaloneArtifactReceipt,
  parseStandaloneAck,
  parseStandaloneExportHistory,
  parseStandaloneExportChunk,
  assembleStandaloneExportChunks,
  standaloneExportDownloadRequest,
  parseStandaloneExportReceipt,
  parseStandaloneExportStatus,
  prepareStandaloneExport,
  prepareStandaloneAck,
  prepareStandaloneBinding,
  parseReportBindingPage,
  parseReportBindingPending,
  prepareReportBinding,
  rebuildReportBinding,
  reportBindingMutationPath,
  parseReportBindingReceipt,
} from './report-binding-protocol.js';
import {
  REPORT_CANDIDATE_STORAGE_KEY,
  reportBindingDetailPath,
  parseReportBindingDetail,
  prepareReportCandidate as prepareReportCandidateCommand,
  rebuildReportCandidate as rebuildReportCandidateCommand,
  parseReportCandidatePending,
  parseReportCandidateReceipt,
  candidateMetadataPath,
  parseReportCandidateMetadata,
  parseCandidateChunk,
  verifyCandidateRange,
  assembleCandidateChunks,
} from './report-candidate-protocol.js';
import {
  REPORT_EXPORT_STORAGE_KEY,
  prepareReportExport,
  rebuildReportExport,
  parseReportExportPending,
  parseReportExportReceipt,
  reportExportRecoveryBindingPath,
  parseReportExportRecoveryBindingDetail,
} from './report-export-admission-protocol.js';
import {
  integratedExportHistoryPath,
  parseIntegratedExportHistory,
  integratedExportStatusPath,
  parseIntegratedExportStatus,
  integratedExportDownloadRequest,
  parseIntegratedExportChunk,
  assembleIntegratedExportChunks,
} from './report-export-protocol.js';
import {
  REVIEW_STORAGE_KEY,
  copyReviewInput,
  prepareReviewAction,
  parseReviewPending,
  reviewActionBody,
  reviewActionPath,
  parseReviewActionReceipt,
} from './review-action-protocol.js';
import {
  OFFLINE_STORAGE_KEY,
  offlinePreviewPath,
  parseOfflinePreview,
  prepareOfflineSelection,
  parseOfflinePending,
  offlineSelectionPath,
  offlineSelectionBody,
  parseOfflineSelectionReceipt,
} from './offline-vt-protocol.js';
import {
  DRAFT_SAVE_STORAGE_KEY,
  citationSourcePath,
  parseCitationSource,
  copyDraftInput,
  prepareDraftSave,
  draftSaveBody,
  parseDraftSavePending,
  draftSavePath,
  parseDraftSaveReceipt,
} from './draft-authoring-protocol.js';
import {
  MANUAL_STORAGE_KEY,
  copyManualInput,
  manualImportBlockReason,
  parseManualBasesPage,
  freezeManualPending,
  parseManualPending,
  readManualFile,
  manualCaptureBody,
  parseManualCaptureReceipt,
} from './manual-protocol.js';

const page = () => ({
  items: [],
  next_after: null,
  after: null,
  history: [],
  status: 'idle',
  error: '',
});
const evidencePage = () => ({ ...page(), selected: null });
const emptyReportExports = () => ({
  status: 'idle',
  items: [],
  next_cursor: null,
  has_more: false,
  as_of: null,
  observed_at: null,
  cursor: null,
  history: [],
  error: '',
  selected: null,
});
const emptyDraftDetail = () => ({ status: 'idle', mode: null, value: null, error: '' });
const emptyApprovedAnalysisDetail = () => ({ status: 'idle', value: null, error: '' });
const emptyOfflinePreview = () => ({ status: 'idle', value: null, error: '' });
const emptySubjects = () => ({
  samples: page(),
  units: page(),
  selectedSample: null,
  selectedUnit: null,
});
export function createWorkspaceController({
  fetcher = window.fetch.bind(window),
  storage = window.sessionStorage,
  origin = window.location.origin,
  cookie = () => document.cookie,
  navigate = (url) => window.location.assign(url),
  randomUUID = () => crypto.randomUUID(),
  hashBytes = async (bytes) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (value) =>
      value.toString(16).padStart(2, '0'),
    ).join(''),
  now = () => Date.now(),
  events = typeof window === 'undefined' ? null : window,
} = {}) {
  const api = makeAPI(fetcher, cookie),
    listeners = new Set();
  let state = {
    auth: 'loading',
    context: null,
    session: null,
    cases: page(),
    profiles: page(),
    selected: null,
    subjects: emptySubjects(),
    evidence: evidencePage(),
    drafts: evidencePage(),
    draftDetail: emptyDraftDetail(),
    approvedAnalyses: evidencePage(),
    approvedAnalysisDetail: emptyApprovedAnalysisDetail(),
    reportContexts: evidencePage(),
    reportContextDetail: emptyApprovedAnalysisDetail(),
    reportContextComparison: emptyApprovedAnalysisDetail(),
    reportContextPending: null,
    reportContextRecovery: 'unknown',
    reportContextReceipt: null,
    reportContextEpoch: 0,
    reportAssociations: evidencePage(),
    reportAssociationDetail: emptyApprovedAnalysisDetail(),
    reportAssociationPending: null,
    reportAssociationRecovery: 'unknown',
    reportAssociationReceipt: null,
    reportTemplates: { status: 'idle', value: null, error: '' },
    standalonePacks: { status: 'idle', value: null, error: '' },
    standaloneBindingReceipt: null,
    standaloneBindingError: '',
    standaloneArtifact: emptyApprovedAnalysisDetail(),
    standalonePreview: emptyApprovedAnalysisDetail(),
    standaloneAck: emptyApprovedAnalysisDetail(),
    standaloneExport: emptyApprovedAnalysisDetail(),
    standaloneExportHistory: emptyApprovedAnalysisDetail(),
    standaloneExportDownload: emptyApprovedAnalysisDetail(),
    reportBindingAssociations: [],
    reportBindingPending: null,
    reportBindingRecovery: 'unknown',
    reportBindingReceipt: null,
    reportBindings: evidencePage(),
    reportBindingDetail: emptyApprovedAnalysisDetail(),
    reportCandidateMetadata: emptyApprovedAnalysisDetail(),
    reportCandidatePreview: emptyApprovedAnalysisDetail(),
    reportCandidatePending: null,
    reportCandidateRecovery: 'unknown',
    reportCandidateReceipt: null,
    reportCandidateAcknowledgement: null,
    reportExportPending: null,
    reportExportRecovery: 'unknown',
    reportExportReceipt: null,
    reportExports: emptyReportExports(),
    reportExportDetail: emptyApprovedAnalysisDetail(),
    reportExportDownload: emptyApprovedAnalysisDetail(),
    manualBases: evidencePage(),
    manualReceipt: null,
    subjectPending: null,
    subjectRecovery: 'unknown',
    manualPending: null,
    manualRecovery: 'unknown',
    authoringSource: emptyOfflinePreview(),
    authoringSources: [],
    authoringPending: null,
    authoringRecovery: 'unknown',
    authoringReceipt: null,
    authoringEpoch: 0,
    offlinePreview: emptyOfflinePreview(),
    offlinePending: null,
    offlineRecovery: 'unknown',
    offlineReceipt: null,
    reviewPending: null,
    reviewRecovery: 'unknown',
    reviewReceipt: null,
    pending: null,
    recovery: 'unknown',
    sending: false,
    message: '',
    error: '',
  };
  let generation = 0,
    serial = {
      cases: 0,
      profiles: 0,
      samples: 0,
      units: 0,
      evidence: 0,
      manualBases: 0,
      drafts: 0,
      draftDetail: 0,
      approvedAnalyses: 0,
      approvedAnalysisDetail: 0,
      reportContexts: 0,
      reportContextDetail: 0,
      reportContextComparison: 0,
      reportAssociations: 0,
      reportAssociationDetail: 0,
      reportTemplates: 0,
      standalonePacks: 0,
      reportBindings: 0,
      reportBindingDetail: 0,
      reportCandidateMetadata: 0,
      reportCandidatePreview: 0,
      reportExports: 0,
      reportExportDetail: 0,
      reportExportDownload: 0,
      standaloneExportDownload: 0,
    },
    caseGeneration = 0,
    locked = false,
    expiryTimer = null,
    verifiedSessionCsrf = null;
  let clearRecoveryRequired = false,
    subjectDiscardRequired = false,
    manualDiscardRequired = false,
    reviewDiscardRequired = false,
    offlineDiscardRequired = false,
    authoringDiscardRequired = false,
    reportContextDiscardRequired = false,
    reportAssociationDiscardRequired = false,
    reportBindingDiscardRequired = false,
    reportCandidateDiscardRequired = false,
    reportExportDiscardRequired = false;
  const emit = (patch) => {
    const next = { ...state, ...patch };
    if (
      next.auth !== state.auth ||
      next.selected !== state.selected ||
      next.subjects.selectedUnit !== state.subjects.selectedUnit ||
      next.evidence.selected !== state.evidence.selected
    ) {
      next.offlinePreview = emptyOfflinePreview();
      next.offlineReceipt = null;
    }
    if (
      next.auth !== state.auth ||
      next.selected !== state.selected ||
      next.subjects.selectedUnit !== state.subjects.selectedUnit
    ) {
      next.authoringSource = emptyOfflinePreview();
      next.authoringSources = [];
      next.authoringReceipt = null;
      next.authoringEpoch = state.authoringEpoch + 1;
    } else if (next.evidence.selected !== state.evidence.selected) {
      next.authoringSource = emptyOfflinePreview();
    }
    if (next.auth !== state.auth || next.selected !== state.selected) {
      serial.approvedAnalyses++;
      serial.approvedAnalysisDetail++;
      next.approvedAnalyses = evidencePage();
      next.approvedAnalysisDetail = emptyApprovedAnalysisDetail();
    }
    if (
      next.auth !== state.auth ||
      next.session !== state.session ||
      next.selected !== state.selected ||
      next.approvedAnalyses.selected !== state.approvedAnalyses.selected ||
      next.approvedAnalysisDetail !== state.approvedAnalysisDetail
    ) {
      serial.reportContexts++;
      serial.reportAssociations++;
      serial.standalonePacks++;
      next.standaloneBindingReceipt = null;
      next.standaloneBindingError = '';
      next.standaloneArtifact = emptyApprovedAnalysisDetail();
      next.standalonePreview = emptyApprovedAnalysisDetail();
      next.standalonePacks = { status: 'idle', value: null, error: '' };
      Object.assign(next, clearReportContextDetails(), resetReportAssociationDetail(), {
        reportAssociations: evidencePage(),
        reportAssociationReceipt: null,
        reportContexts: evidencePage(),
        reportContextReceipt: null,
        reportBindings: evidencePage(),
        reportBindingDetail: emptyApprovedAnalysisDetail(),
        reportCandidateMetadata: emptyApprovedAnalysisDetail(),
        reportCandidatePreview: emptyApprovedAnalysisDetail(),
        reportCandidateReceipt: null,
        reportCandidateAcknowledgement: null,
      });
    }
    if (next.standaloneArtifact !== state.standaloneArtifact)
      next.standalonePreview = emptyApprovedAnalysisDetail();
    if (next.standalonePreview !== state.standalonePreview)
      next.standaloneAck = emptyApprovedAnalysisDetail();
    if (next.standaloneAck !== state.standaloneAck)
      next.standaloneExport = emptyApprovedAnalysisDetail();
    if (
      next.auth !== state.auth ||
      next.selected !== state.selected ||
      next.approvedAnalysisDetail !== state.approvedAnalysisDetail ||
      next.reportContextDetail !== state.reportContextDetail
    ) {
      serial.reportTemplates++;
      next.reportTemplates = { status: 'idle', value: null, error: '' };
      next.reportBindingAssociations = [];
      next.reportBindingReceipt = null;
    }
    if (
      next.auth !== state.auth ||
      next.selected !== state.selected ||
      next.approvedAnalysisDetail !== state.approvedAnalysisDetail ||
      next.reportBindingDetail !== state.reportBindingDetail
    ) {
      serial.reportCandidateMetadata++;
      serial.reportCandidatePreview++;
      next.reportCandidateMetadata = emptyApprovedAnalysisDetail();
      next.reportCandidatePreview = emptyApprovedAnalysisDetail();
      next.reportCandidateReceipt = null;
      next.reportCandidateAcknowledgement = null;
    }
    if (next.reportCandidateMetadata !== state.reportCandidateMetadata) {
      serial.reportCandidatePreview++;
      next.reportCandidatePreview = emptyApprovedAnalysisDetail();
      next.reportCandidateAcknowledgement = null;
    }
    if (
      next.auth !== state.auth ||
      next.session !== state.session ||
      next.selected !== state.selected
    ) {
      serial.reportExports++;
      serial.reportExportDetail++;
      serial.reportExportDownload++;
      next.reportExports = emptyReportExports();
      next.standaloneExportHistory = emptyApprovedAnalysisDetail();
      serial.standaloneExportDownload++;
      next.standaloneExportDownload = emptyApprovedAnalysisDetail();
      next.reportExportDetail = emptyApprovedAnalysisDetail();
      next.reportExportDownload = emptyApprovedAnalysisDetail();
      next.reportExportReceipt = null;
    } else if (next.reportExports.selected !== state.reportExports.selected) {
      serial.reportExportDetail++;
      serial.reportExportDownload++;
      next.reportExportDetail = emptyApprovedAnalysisDetail();
      next.reportExportDownload = emptyApprovedAnalysisDetail();
    }
    if (next.reportExportDetail !== state.reportExportDetail) {
      serial.reportExportDownload++;
      next.reportExportDownload = emptyApprovedAnalysisDetail();
    }
    state = next;
    listeners.forEach((fn) => fn());
  };
  const scope = () => ({
    origin,
    workspace_id: state.context.workspace_id,
    principal_id: state.session.principal_id,
  });
  const stopExpiry = () => {
    if (expiryTimer !== null) clearTimeout(expiryTimer);
    expiryTimer = null;
  };
  function clearStored() {
    storage.removeItem(STORAGE_KEY);
    storage.removeItem(SUBJECT_STORAGE_KEY);
    storage.removeItem(MANUAL_STORAGE_KEY);
    storage.removeItem(OFFLINE_STORAGE_KEY);
    storage.removeItem(DRAFT_SAVE_STORAGE_KEY);
    storage.removeItem(REVIEW_STORAGE_KEY);
    storage.removeItem(REPORT_CONTEXT_STORAGE_KEY);
    storage.removeItem(REPORT_ASSOCIATION_STORAGE_KEY);
    storage.removeItem(REPORT_BINDING_STORAGE_KEY);
    storage.removeItem(REPORT_CANDIDATE_STORAGE_KEY);
    storage.removeItem(REPORT_EXPORT_STORAGE_KEY);
    if (
      storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== null ||
      storage.getItem(REPORT_BINDING_STORAGE_KEY) !== null ||
      storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== null ||
      storage.getItem(REPORT_EXPORT_STORAGE_KEY) !== null ||
      storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== null ||
      storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== null ||
      storage.getItem(OFFLINE_STORAGE_KEY) !== null ||
      storage.getItem(REVIEW_STORAGE_KEY) !== null ||
      storage.getItem(MANUAL_STORAGE_KEY) !== null ||
      storage.getItem(STORAGE_KEY) !== null ||
      storage.getItem(SUBJECT_STORAGE_KEY) !== null
    )
      throw new Error('Recovery storage could not be cleared.');
  }
  function resetSubjects() {
    caseGeneration++;
    serial.samples++;
    serial.units++;
    serial.evidence++;
    serial.manualBases++;
    serial.drafts++;
    serial.draftDetail++;
    return emptySubjects();
  }
  function expired() {
    verifiedSessionCsrf = null;
    stopExpiry();
    generation++;
    serial.cases++;
    serial.profiles++;
    emit({
      auth: 'expired',
      session: null,
      cases: page(),
      profiles: page(),
      selected: null,
      subjects: resetSubjects(),
      evidence: evidencePage(),
      drafts: evidencePage(),
      draftDetail: emptyDraftDetail(),
      manualBases: evidencePage(),
      manualReceipt: null,
      reviewReceipt: null,
      sending: false,
      message: '',
      error:
        'Your session ended. Sign in to continue. The pending command is retained for the same person.',
    });
  }
  function checkExpiry() {
    if (state.session && now() >= Date.parse(state.session.authenticated_until)) {
      expired();
      return true;
    }
    return false;
  }
  function armExpiry() {
    stopExpiry();
    if (!state.session || checkExpiry()) return;
    const epoch = generation;
    expiryTimer = setTimeout(
      () => {
        if (epoch !== generation) return;
        checkSessionEnvironment();
        if (epoch === generation && state.auth === 'ready') armExpiry();
      },
      // Local cookie observation only: it never refreshes or extends server authority.
      Math.min(1000, Math.max(0, Date.parse(state.session.authenticated_until) - now())),
    );
    expiryTimer?.unref?.();
  }
  function checkSessionEnvironment() {
    if (!checkExpiry() && state.auth === 'ready') manualSessionCurrent();
  }
  events?.addEventListener?.('focus', checkSessionEnvironment);
  events?.document?.addEventListener?.('visibilitychange', checkSessionEnvironment);
  function failure(error, patch = {}) {
    if (error.status === 401) expired();
    else
      emit({
        ...patch,
        error:
          error.status === 403
            ? 'This action is not permitted. Refresh your session or contact your workspace owner.'
            : error.status === 409
              ? 'The server reported a conflict. Keep the original command. For an already registered sample, refresh samples and select the existing record; explicitly discard recovery only when you accept that the operation may already have committed.'
              : error.message,
      });
  }
  async function load(kind, after = null, history = []) {
    if (checkExpiry() || state.auth !== 'ready') return;
    const epoch = generation,
      seq = ++serial[kind];
    emit({ [kind]: { ...page(), after, history, status: 'loading' } });
    try {
      const path = kind === 'profiles' ? 'case-start-profiles' : 'cases';
      const result = parsePage(
        await api(`/workspace/${path}?limit=25${after ? `&after=${after}` : ''}`, {
          limit: 1048576,
        }),
        kind,
      );
      if (epoch !== generation || seq !== serial[kind] || checkExpiry()) return;
      emit({ [kind]: { ...result, after, history, status: 'ready', error: '' } });
    } catch (error) {
      if (epoch !== generation || seq !== serial[kind] || checkExpiry()) return;
      if (error.status === 401) expired();
      else
        emit({
          [kind]: {
            ...page(),
            after,
            history,
            status: 'error',
            error:
              error.status === 403
                ? 'You do not have access to this list.'
                : 'Unable to load this page. Retry when the connection is available.',
          },
        });
    }
  }
  function restoreSubject(authScope) {
    let previous = null;
    try {
      if (state.subjectPending)
        previous = parseSubjectPending(JSON.stringify(state.subjectPending), authScope);
    } catch {
      /* A different HUMAN never inherits a command. */
    }
    try {
      if (subjectDiscardRequired) {
        storage.removeItem(SUBJECT_STORAGE_KEY);
        if (storage.getItem(SUBJECT_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        subjectDiscardRequired = false;
        previous = null;
      }
      let pending = previous;
      const raw = storage.getItem(SUBJECT_STORAGE_KEY);
      if (raw !== null) {
        try {
          pending = parseSubjectPending(raw, authScope);
        } catch {
          storage.removeItem(SUBJECT_STORAGE_KEY);
          if (storage.getItem(SUBJECT_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        }
      }
      if (pending && JSON.stringify(pending) !== raw) {
        const saved = JSON.stringify(pending);
        storage.setItem(SUBJECT_STORAGE_KEY, saved);
        if (storage.getItem(SUBJECT_STORAGE_KEY) !== saved) throw new Error('Recovery changed.');
      }
      return { subjectPending: pending, subjectRecovery: 'ready' };
    } catch {
      return { subjectPending: previous, subjectRecovery: 'unavailable' };
    }
  }
  function subjectKey(kind) {
    if (kind === 'samples') return 'samples';
    if (kind === 'analysis-units') return 'units';
    throw new Error('Invalid subject list.');
  }
  async function loadSubjects(kind, after = null, history = []) {
    const key = subjectKey(kind);
    if (checkExpiry() || state.auth !== 'ready' || !state.selected) return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      seq = ++serial[key];
    const selectedScope = {
      workspace_id: state.context.workspace_id,
      customer_id: state.selected.customer_id,
      case_id: state.selected.case_id,
    };
    // Clear the affected selection when refreshing authority, not only its rows.
    emit({
      subjects: {
        ...state.subjects,
        [key]: { ...page(), after, history, status: 'loading' },
        [key === 'samples' ? 'selectedSample' : 'selectedUnit']: null,
      },
    });
    try {
      const result = parseSubjectPage(
        await api(
          `/cases/${selectedScope.case_id}/subjects/${kind}?limit=25${after ? `&after=${after}` : ''}`,
          { limit: 1048576 },
        ),
        kind,
        selectedScope,
      );
      if (epoch !== generation || caseEpoch !== caseGeneration || seq !== serial[key]) return;
      if (checkExpiry()) return;
      // No prior-page UUIDs, duplicate rows or backwards cursor can be selected.
      const idKey = key === 'samples' ? 'sample_id' : 'analysis_unit_id';
      if (after && result.items.some((row) => row[idKey] <= after))
        throw new Error('Invalid subject page.');
      emit({
        subjects: {
          ...state.subjects,
          [key]: { ...result, after, history, status: 'ready', error: '' },
        },
      });
    } catch (error) {
      if (
        epoch !== generation ||
        caseEpoch !== caseGeneration ||
        seq !== serial[key] ||
        checkExpiry()
      )
        return;
      if (error.status === 401) expired();
      else
        emit({
          subjects: {
            ...state.subjects,
            [key]: {
              ...page(),
              after,
              history,
              status: 'error',
              error:
                error.status === 403 || error.status === 404
                  ? 'This subject list is not available with your current case access.'
                  : 'Unable to load this page. Retry when the connection is available.',
            },
          },
        });
    }
  }
  async function loadEvidence(after = null, history = []) {
    if (checkExpiry() || state.auth !== 'ready' || !state.selected) return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      seq = ++serial.evidence;
    const selectedScope = {
      workspace_id: state.context.workspace_id,
      customer_id: state.selected.customer_id,
      case_id: state.selected.case_id,
    };
    emit({ evidence: { ...evidencePage(), after, history, status: 'loading' } });
    try {
      const result = parseEvidencePage(
        await api(
          `/cases/${selectedScope.case_id}/evidence/custody?limit=25${after ? `&after=${after}` : ''}`,
          { limit: 1048576 },
        ),
        selectedScope,
      );
      if (
        epoch !== generation ||
        caseEpoch !== caseGeneration ||
        seq !== serial.evidence ||
        checkExpiry()
      )
        return;
      if (after && result.items.some((row) => row.evidence_id <= after))
        throw new Error('Invalid evidence page.');
      emit({ evidence: { ...result, after, history, status: 'ready', error: '', selected: null } });
    } catch (error) {
      if (
        epoch !== generation ||
        caseEpoch !== caseGeneration ||
        seq !== serial.evidence ||
        checkExpiry()
      )
        return;
      if (error.status === 401) expired();
      else
        emit({
          evidence: {
            ...evidencePage(),
            after,
            history,
            status: 'error',
            error:
              error.status === 403 || error.status === 404
                ? 'Evidence metadata is unavailable with your current case access.'
                : 'Unable to load evidence metadata. Retry when the connection is available.',
          },
        });
    }
  }

  function caseReadCurrent(lane, epoch, caseEpoch, sequence) {
    return (
      epoch === generation &&
      caseEpoch === caseGeneration &&
      sequence === serial[lane] &&
      !checkExpiry() &&
      manualSessionCurrent() &&
      !!state.selected
    );
  }
  async function loadDrafts(after = null, history = []) {
    if (checkExpiry() || !manualSessionCurrent() || !state.selected) return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      sequence = ++serial.drafts,
      selectedScope = {
        workspace_id: state.context.workspace_id,
        customer_id: state.selected.customer_id,
        case_id: state.selected.case_id,
      };
    serial.draftDetail++;
    emit({
      drafts: { ...evidencePage(), after, history, status: 'loading' },
      draftDetail: emptyDraftDetail(),
    });
    try {
      const value = parseDraftPage(
        await api(
          `/cases/${selectedScope.case_id}/drafts/index?limit=25${after ? `&after=${after}` : ''}`,
          { limit: 1048576 },
        ),
        selectedScope,
      );
      if (!caseReadCurrent('drafts', epoch, caseEpoch, sequence)) return;
      if (after && value.items.some((row) => row.draft_id <= after))
        throw new Error('Invalid draft page.');
      emit({ drafts: { ...value, after, history, status: 'ready', error: '', selected: null } });
    } catch (error) {
      if (!caseReadCurrent('drafts', epoch, caseEpoch, sequence)) return;
      if (error.status === 401) expired();
      else
        emit({
          drafts: {
            ...evidencePage(),
            after,
            history,
            status: error.status === 403 || error.status === 404 ? 'unavailable' : 'error',
            error:
              error.status === 403 || error.status === 404
                ? 'Draft metadata is unavailable with your current case access.'
                : 'Unable to load drafts. Refresh to try again.',
          },
        });
    }
  }
  async function loadDraftDetail(mode, row = state.drafts.selected) {
    if (
      checkExpiry() ||
      !manualSessionCurrent() ||
      !state.selected ||
      state.drafts.status !== 'ready' ||
      !state.drafts.items.includes(row)
    )
      return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      sequence = ++serial.draftDetail,
      selectedScope = {
        ...scope(),
        customer_id: state.selected.customer_id,
        case_id: state.selected.case_id,
      };
    emit({
      drafts: { ...state.drafts, selected: row },
      draftDetail: { ...emptyDraftDetail(), mode, status: 'loading' },
    });
    try {
      const value = await api(
        `/cases/${selectedScope.case_id}/drafts/${row.draft_id}${mode === 'metadata' ? '/metadata' : ''}`,
        {
          limit: mode === 'metadata' ? 65536 : 3 * 1024 * 1024,
          responseParser: (raw) =>
            mode === 'metadata'
              ? parseDraftMetadata(raw, selectedScope, row)
              : parseDraftView(raw, selectedScope, row),
        },
      );
      if (
        !caseReadCurrent('draftDetail', epoch, caseEpoch, sequence) ||
        state.drafts.selected !== row
      )
        return;
      emit({ draftDetail: { status: 'ready', mode, value, error: '' } });
    } catch (error) {
      if (
        !caseReadCurrent('draftDetail', epoch, caseEpoch, sequence) ||
        state.drafts.selected !== row
      )
        return;
      if (error.status === 401) expired();
      else
        emit({
          ...([403, 404].includes(error.status) &&
          state.subjects.selectedUnit?.analysis_unit_id === row.analysis_unit_id
            ? clearAuthoringContent()
            : {}),
          draftDetail: {
            status: error.status === 403 || error.status === 404 ? 'unavailable' : 'error',
            mode,
            value: null,
            error:
              error.status === 403 || error.status === 404
                ? mode === 'content'
                  ? 'Draft content is unavailable with current source rights or case access. Recorded headers remain visible.'
                  : 'Current draft metadata is unavailable with your case access.'
                : 'Unable to load the selected draft. Retry to check current access.',
          },
        });
    }
  }

  async function loadApprovedAnalyses(after = null, history = []) {
    if (checkExpiry() || !manualSessionCurrent() || !state.selected) return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      sequence = ++serial.approvedAnalyses,
      selectedScope = {
        workspace_id: state.context.workspace_id,
        customer_id: state.selected.customer_id,
        case_id: state.selected.case_id,
      };
    serial.approvedAnalysisDetail++;
    emit({
      approvedAnalyses: { ...evidencePage(), after, history, status: 'loading' },
      approvedAnalysisDetail: emptyApprovedAnalysisDetail(),
    });
    try {
      const path = `/cases/${selectedScope.case_id}/reporting/approved-analyses`;
      const value = parseApprovedAnalysisPage(
        await api(`${path}?limit=25${after ? `&after=${after}` : ''}`, { limit: 1048576 }),
        selectedScope,
      );
      if (!caseReadCurrent('approvedAnalyses', epoch, caseEpoch, sequence)) return;
      if (after && value.items.some((row) => row.snapshot_id <= after)) {
        throw new Error('Invalid approved analyses page.');
      }
      emit({
        approvedAnalyses: {
          ...value,
          after,
          history,
          status: 'ready',
          error: '',
          selected: null,
        },
      });
    } catch (error) {
      if (!caseReadCurrent('approvedAnalyses', epoch, caseEpoch, sequence)) return;
      if (error.status === 401) {
        expired();
        return;
      }
      const unavailable = error.status === 403 || error.status === 404;
      emit({
        approvedAnalyses: {
          ...evidencePage(),
          after,
          history,
          status: unavailable ? 'unavailable' : 'error',
          error: unavailable
            ? 'Approved analyses are unavailable with your current case access.'
            : 'Unable to load approved analyses. Refresh to try again.',
        },
      });
    }
  }

  async function openApprovedAnalysis(row) {
    if (
      checkExpiry() ||
      !manualSessionCurrent() ||
      !state.selected ||
      state.approvedAnalyses.status !== 'ready' ||
      !state.approvedAnalyses.items.includes(row) ||
      row.recorded_status !== 'active'
    ) {
      return;
    }
    const epoch = generation,
      caseEpoch = caseGeneration,
      sequence = ++serial.approvedAnalysisDetail,
      selectedScope = {
        workspace_id: state.context.workspace_id,
        customer_id: state.selected.customer_id,
        case_id: state.selected.case_id,
      };
    const isCurrent = () =>
      caseReadCurrent('approvedAnalysisDetail', epoch, caseEpoch, sequence) &&
      state.approvedAnalyses.selected === row;
    emit({
      approvedAnalyses: { ...state.approvedAnalyses, selected: row },
      approvedAnalysisDetail: { ...emptyApprovedAnalysisDetail(), status: 'loading' },
    });
    try {
      const path = `/cases/${selectedScope.case_id}/reporting/approved-analyses/${row.snapshot_id}`;
      const value = await api(`${path}?content_digest=${row.content_digest}`, {
        limit: 3 * 1024 * 1024,
        responseParser: (raw) => parseApprovedAnalysisView(raw, selectedScope, row),
      });
      if (isCurrent()) emit({ approvedAnalysisDetail: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!isCurrent()) return;
      if (error.status === 401) {
        expired();
        return;
      }
      const status =
        error.status === 409
          ? 'conflict'
          : error.status === 403 || error.status === 404
            ? 'unavailable'
            : 'error';
      const message = {
        conflict: 'The selected analysis no longer matches its recorded digest. Refresh the list.',
        unavailable:
          'The selected analysis is unavailable with your current case or source access.',
        error: 'Unable to open the selected analysis. Retry to check current access.',
      };
      emit({ approvedAnalysisDetail: { status, value: null, error: message[status] } });
    }
  }

  function reportContextTarget() {
    const row = state.approvedAnalyses.selected;
    const detail = state.approvedAnalysisDetail;
    const snapshot = detail.value;
    if (
      state.auth !== 'ready' ||
      !state.context ||
      !state.session ||
      !state.selected ||
      state.approvedAnalyses.status !== 'ready' ||
      !state.approvedAnalyses.items.includes(row) ||
      row.recorded_status !== 'active' ||
      detail.status !== 'ready' ||
      snapshot?.snapshot_id !== row.snapshot_id ||
      snapshot?.content_digest !== row.content_digest ||
      snapshot?.content?.case_id !== state.selected.case_id ||
      snapshot.content.customer_id !== state.selected.customer_id ||
      snapshot.content.workspace_id !== state.context.workspace_id
    )
      return null;
    return {
      snapshot,
      scope: {
        ...scope(),
        customer_id: state.selected.customer_id,
        case_id: state.selected.case_id,
        snapshot_id: snapshot.snapshot_id,
        snapshot_content_digest: snapshot.content_digest,
      },
    };
  }

  function reportContextCurrent(target, epoch, caseEpoch) {
    return (
      epoch === generation &&
      caseEpoch === caseGeneration &&
      !checkExpiry() &&
      manualSessionCurrent() &&
      reportContextTarget()?.snapshot === target.snapshot
    );
  }

  function clearReportContextDetails() {
    serial.reportContextDetail++;
    serial.reportContextComparison++;
    return {
      reportContextDetail: emptyApprovedAnalysisDetail(),
      reportContextComparison: emptyApprovedAnalysisDetail(),
      reportContextEpoch: state.reportContextEpoch + 1,
    };
  }

  function reportContextReadError(error, kind) {
    const status =
      error.status === 409
        ? 'conflict'
        : [403, 404].includes(error.status)
          ? 'unavailable'
          : 'error';
    return {
      status,
      error:
        status === 'conflict'
          ? 'The requested context pins no longer match. Refresh and explicitly review the revision.'
          : status === 'unavailable'
            ? 'Report context is unavailable with current case access.'
            : `Unable to load ${kind}. Retry to check current access.`,
    };
  }

  function sameContextPins(left, right) {
    return (
      !!left &&
      !!right &&
      left.report_context_id === right.report_context_id &&
      left.revision_decimal === right.revision_decimal &&
      left.authority_digest === right.authority_digest &&
      (!left.context_digest ||
        !right.context_digest ||
        left.context_digest === right.context_digest)
    );
  }

  async function loadReportContexts(after = null, history = [], preserve = false) {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const target = reportContextTarget();
    if (!target) return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const sequence = ++serial.reportContexts;
    const priorDetail =
      preserve && state.reportContextDetail.status === 'ready' ? state.reportContextDetail : null;
    const priorSelected = state.reportContexts.selected;
    const reset = clearReportContextDetails();
    emit({
      ...reset,
      // Do not clear an exact historical comparison candidate on same-page refresh.
      ...(priorDetail
        ? { reportContextDetail: priorDetail, reportContextEpoch: state.reportContextEpoch }
        : {}),
      reportContexts: { ...evidencePage(), after, history, status: 'loading' },
    });
    const current = () =>
      sequence === serial.reportContexts && reportContextCurrent(target, epoch, caseEpoch);
    if (!current()) return;
    try {
      const value = parseReportContextPage(
        await api(
          `/cases/${target.scope.case_id}/reporting/report-contexts?limit=25${after ? `&after=${after}` : ''}`,
          {
            limit: 1048576,
          },
        ),
        target.scope,
      );
      if (!current()) return;
      if (after && value.items.some((item) => item.report_context_id <= after))
        throw new Error('Invalid context order.');
      const base = priorDetail?.value;
      const listed = value.items.find((item) => item.report_context_id === base?.report_context_id);
      const retain =
        state.reportContextDetail === priorDetail &&
        listed &&
        (sameContextPins(listed, base) ||
          BigInt(listed.revision_decimal) > BigInt(base.revision_decimal));
      emit({
        ...(retain ? {} : clearReportContextDetails()),
        reportContexts: {
          ...value,
          after,
          history,
          status: 'ready',
          error: '',
          selected: retain ? priorSelected : null,
        },
      });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        ...clearReportContextDetails(),
        reportContexts: {
          ...evidencePage(),
          after,
          history,
          ...reportContextReadError(error, 'report contexts'),
        },
      });
    }
  }

  async function readReportContext(pins, { row = null, comparison = false } = {}) {
    if (
      locked ||
      state.reportContexts.status === 'loading' ||
      checkExpiry() ||
      !manualSessionCurrent()
    )
      return;
    const target = reportContextTarget();
    if (!target) return;
    const kind = comparison ? 'reportContextComparison' : 'reportContextDetail';
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const base = state.reportContextDetail;
    if (!comparison) {
      emit({
        ...clearReportContextDetails(),
        reportContexts: { ...state.reportContexts, selected: row },
      });
      if (!reportContextCurrent(target, epoch, caseEpoch)) return;
    }
    const sequence = ++serial[kind];
    const current = () =>
      serial[kind] === sequence &&
      reportContextCurrent(target, epoch, caseEpoch) &&
      (!comparison || state.reportContextDetail === base);
    emit({ [kind]: { ...emptyApprovedAnalysisDetail(), status: 'loading' } });
    if (!current()) return;
    try {
      const value = await api(reportContextDetailPath(target.scope, pins), {
        limit: 3 * 1024 * 1024,
        responseParser: (raw) => parseReportContextDetail(raw, target.scope, pins),
      });
      if (!current()) return;
      if (comparison && value.current_revision_decimal !== value.revision_decimal) {
        emit({
          [kind]: {
            value: null,
            status: 'conflict',
            error: 'The context advanced again. Refresh its list before comparing.',
          },
        });
        return;
      }
      emit({ [kind]: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      const problem = { value: null, ...reportContextReadError(error, 'the selected revision') };
      if (comparison && problem.status === 'unavailable') {
        // They share the case READ authority; do not keep old inventory visible
        // after the other guarded revision reported that access was denied.
        emit({ ...clearReportContextDetails(), reportContextDetail: problem });
      } else emit({ [kind]: problem });
    }
  }

  function reportContextPendingPins(pending) {
    return pending?.report_context_id
      ? {
          report_context_id: pending.report_context_id,
          revision_decimal: pending.base_revision_decimal,
          authority_digest: pending.expected_authority_digest,
        }
      : null;
  }

  function restoreReportContext(authScope) {
    let previous = null;
    try {
      if (state.reportContextPending)
        previous = parseReportContextPending(JSON.stringify(state.reportContextPending), authScope);
    } catch {
      // Another HUMAN never inherits saved intent.
    }
    try {
      if (reportContextDiscardRequired) {
        storage.removeItem(REPORT_CONTEXT_STORAGE_KEY);
        if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== null)
          throw new Error('Removal failed.');
        reportContextDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(REPORT_CONTEXT_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          pending = parseReportContextPending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(pending))
            throw new Error('Recovery changed.');
        } catch {
          if (previous)
            return { reportContextPending: previous, reportContextRecovery: 'unavailable' };
          storage.removeItem(REPORT_CONTEXT_STORAGE_KEY);
          if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== null)
            throw new Error('Removal failed.');
          pending = null;
        }
      }
      if (pending && raw !== JSON.stringify(pending)) {
        const saved = JSON.stringify(pending);
        storage.setItem(REPORT_CONTEXT_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== saved)
          throw new Error('Readback failed.');
      }
      return { reportContextPending: pending, reportContextRecovery: 'ready' };
    } catch {
      return { reportContextPending: previous, reportContextRecovery: 'unavailable' };
    }
  }

  function reportContextLaneClear() {
    if (
      state.reportContextPending ||
      state.reportContextRecovery !== 'ready' ||
      reportContextDiscardRequired ||
      clearRecoveryRequired
    )
      return false;
    try {
      if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) === null) return true;
      emit({
        ...restoreReportContext(scope()),
        error: 'Resolve the saved report context before sending another command.',
      });
    } catch {
      emit({
        reportContextRecovery: 'unavailable',
        error: 'Recheck report context recovery before continuing.',
      });
    }
    return false;
  }

  function reportContextOtherLanesReady({
    association = true,
    binding = true,
    candidate = true,
    exportLane = true,
  } = {}) {
    return (
      (!exportLane || reportExportLaneClear()) &&
      (!association || reportAssociationLaneClear({ binding, candidate })) &&
      !clearRecoveryRequired &&
      !subjectDiscardRequired &&
      !manualDiscardRequired &&
      !reviewDiscardRequired &&
      !offlineDiscardRequired &&
      !authoringDiscardRequired &&
      [
        ['pending', 'recovery', STORAGE_KEY],
        ['subjectPending', 'subjectRecovery', SUBJECT_STORAGE_KEY],
        ['manualPending', 'manualRecovery', MANUAL_STORAGE_KEY],
        ['reviewPending', 'reviewRecovery', REVIEW_STORAGE_KEY],
        ['offlinePending', 'offlineRecovery', OFFLINE_STORAGE_KEY],
        ['authoringPending', 'authoringRecovery', DRAFT_SAVE_STORAGE_KEY],
        ...(candidate
          ? [['reportCandidatePending', 'reportCandidateRecovery', REPORT_CANDIDATE_STORAGE_KEY]]
          : []),
        ...(exportLane
          ? [['reportExportPending', 'reportExportRecovery', REPORT_EXPORT_STORAGE_KEY]]
          : []),
      ].every(
        ([pending, readiness, key]) =>
          !state[pending] && state[readiness] === 'ready' && storage.getItem(key) === null,
      )
    );
  }

  async function sendReportContext(operation, input) {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.selected?.state === 'archived' ||
      state.reportContextRecovery !== 'ready' ||
      reportContextDiscardRequired ||
      clearRecoveryRequired
    )
      return;
    const target = reportContextTarget();
    if (!target) return;
    const replay = operation === 'replay';
    let pending = state.reportContextPending;
    if (replay !== !!pending || (!replay && !reportContextLaneClear())) return;
    const detail = state.reportContextDetail;
    const list = state.reportContexts;
    const base = (replay ? reportContextPendingPins(pending) : operation === 'save')
      ? detail.status === 'ready'
        ? detail.value
        : null
      : null;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const csrf = verifiedSessionCsrf;
    const current = () => reportContextCurrent(target, epoch, caseEpoch);
    const selectionCurrent = () =>
      current() &&
      (!base ||
        (state.reportContextDetail === detail && (replay || state.reportContexts === list)));
    locked = true;
    emit({
      sending: true,
      reportContextReceipt: null,
      error: '',
      message: 'Checking the report contextâ€¦',
    });
    try {
      if (!reportContextOtherLanesReady())
        throw new Error('Resolve other saved commands before saving a report context.');
      let body;
      if (replay) {
        pending = parseReportContextPending(JSON.stringify(pending), target.scope);
        const pins = reportContextPendingPins(pending);
        if (pins && !sameContextPins(pins, base))
          throw new Error('Open the exact original base revision before replay.');
        if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('Original report context recovery changed.');
        body = await rebuildReportContext(pending, target.scope, base, input, hashBytes);
      } else {
        if (
          operation === 'save' &&
          (!base ||
            base.revision_decimal !== base.current_revision_decimal ||
            list.status !== 'ready' ||
            !list.items.some((row) => sameContextPins(row, base)))
        )
          throw new Error(
            'Refresh the list and open the exact current context revision before saving.',
          );
        if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== null)
          throw new Error('Resolve the existing report context recovery first.');
        const prepared = await prepareReportContext(
          target.scope,
          base,
          input,
          randomUUID,
          hashBytes,
        );
        if (!selectionCurrent()) return;
        if (!reportContextOtherLanesReady() || storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== null)
          throw new Error('Recovery changed while preparing the report context.');
        pending = prepared.pending;
        body = prepared.body;
        const saved = JSON.stringify(pending);
        // Keep a known uncertain intent in memory even if storage write/readback fails.
        emit({ reportContextPending: pending });
        if (!selectionCurrent()) return;
        storage.setItem(REPORT_CONTEXT_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== saved)
          throw new Error('Recovery readback failed.');
      }
      if (!selectionCurrent()) return;
      if (
        !reportContextOtherLanesReady() ||
        storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== JSON.stringify(pending)
      )
        throw new Error('Recovery changed before sending the report context.');
      const receipt = await api(reportContextMutationPath(pending), {
        method: 'POST',
        body,
        limit: 3 * 1024 * 1024,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Request-ID': pending.request_id,
          'Idempotency-Key': pending.idempotency_key,
        },
        responseParser: (raw) => parseReportContextReceipt(raw, pending, body, hashBytes),
      });
      if (!selectionCurrent()) return;
      if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== JSON.stringify(pending))
        throw new Error('The receipt arrived but original recovery changed.');
      storage.removeItem(REPORT_CONTEXT_STORAGE_KEY);
      if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== null)
        throw new Error('The receipt arrived but recovery could not be removed.');
      serial.reportContexts++;
      emit({
        ...clearReportContextDetails(),
        reportContexts: evidencePage(),
        reportContextPending: null,
        reportContextRecovery: 'ready',
        reportContextReceipt: receipt,
        error: '',
        message: 'Report context saved. Open the confirmed revision or refresh its list.',
      });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      let recovery = state.reportContextRecovery;
      try {
        if (
          storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== (pending ? JSON.stringify(pending) : null)
        )
          recovery = 'unavailable';
      } catch {
        recovery = 'unavailable';
      }
      emit({
        ...([403, 404].includes(error.status)
          ? { ...clearReportContextDetails(), reportContexts: evidencePage() }
          : {}),
        reportContextRecovery: recovery,
        error:
          error.status === 409
            ? 'Report context conflict. Review the exact current revision; the original command is unchanged.'
            : [403, 404].includes(error.status)
              ? 'Report context save is unavailable with current case access.'
              : 'Report context was not confirmed. Check the original inputs and recovery before retrying.',
        message: state.reportContextPending
          ? 'The original command is retained. Only explicit exact replay or discard is available.'
          : '',
      });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  function resetReportAssociationDetail() {
    serial.reportAssociationDetail++;
    return { reportAssociationDetail: emptyApprovedAnalysisDetail() };
  }

  function associationMatchesSnapshot(row, target) {
    return (
      row?.snapshot_id === target.scope.snapshot_id &&
      row?.snapshot_content_digest === target.scope.snapshot_content_digest
    );
  }

  async function loadReportAssociations(after = null, history = []) {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const target = reportContextTarget();
    if (!target) return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const sequence = ++serial.reportAssociations;
    const current = () =>
      reportContextCurrent(target, epoch, caseEpoch) && sequence === serial.reportAssociations;
    emit({
      ...resetReportAssociationDetail(),
      reportAssociations: { ...evidencePage(), after, history, status: 'loading' },
    });
    if (!current()) return;
    try {
      const value = parseReportAssociationPage(
        await api(
          `/cases/${target.scope.case_id}/reporting/association-proposals?limit=25${after ? `&after=${after}` : ''}`,
          { limit: 1048576 },
        ),
        target.scope,
      );
      if (!current()) return;
      if (after && value.items.some((row) => row.proposal_id <= after))
        throw new Error('Invalid association order.');
      emit({
        reportAssociations: {
          ...value,
          items: value.items.filter((row) => associationMatchesSnapshot(row, target)),
          after,
          history,
          selected: null,
          status: 'ready',
          error: '',
        },
      });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        reportAssociations: {
          ...evidencePage(),
          after,
          history,
          ...reportAssociationReadError(error, 'association proposals'),
        },
      });
    }
  }

  function reportAssociationReadError(error, label) {
    const status =
      error.status === 409
        ? 'conflict'
        : [403, 404].includes(error.status)
          ? 'unavailable'
          : 'error';
    return {
      status,
      error:
        status === 'conflict'
          ? 'The association no longer matches its original pins. Refresh and review it again.'
          : status === 'unavailable'
            ? 'The selected association is unavailable with current case or source access.'
            : `Unable to load ${label}. Retry to check current access.`,
    };
  }

  function sameProposalPins(left, right) {
    return (
      !!left &&
      !!right &&
      left.proposal_id === right.proposal_id &&
      left.proposal_digest === right.proposal_digest &&
      left.citation_set_digest === right.citation_set_digest
    );
  }

  async function readReportAssociation(row) {
    if (
      locked ||
      state.reportAssociations.status === 'loading' ||
      checkExpiry() ||
      !manualSessionCurrent()
    )
      return;
    const target = reportContextTarget();
    if (!target || !associationMatchesSnapshot(row, target)) return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const sequence = ++serial.reportAssociationDetail;
    const current = () =>
      reportContextCurrent(target, epoch, caseEpoch) && sequence === serial.reportAssociationDetail;
    emit({
      reportAssociations: { ...state.reportAssociations, selected: row },
      reportAssociationDetail: { ...emptyApprovedAnalysisDetail(), status: 'loading' },
    });
    if (!current()) return;
    try {
      const value = await api(reportAssociationDetailPath(target.scope, row), {
        limit: 3 * 1024 * 1024,
        responseParser: (raw) => parseReportAssociationDetail(raw, target.scope, row),
      });
      if (current()) emit({ reportAssociationDetail: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        reportAssociationDetail: {
          value: null,
          ...reportAssociationReadError(error, 'the selected proposal'),
        },
      });
    }
  }

  function restoreReportAssociation(authScope) {
    let previous = null;
    try {
      if (state.reportAssociationPending)
        previous = parseReportAssociationPending(
          JSON.stringify(state.reportAssociationPending),
          authScope,
        );
    } catch {
      // A different HUMAN never inherits an original command.
    }
    try {
      if (reportAssociationDiscardRequired) {
        storage.removeItem(REPORT_ASSOCIATION_STORAGE_KEY);
        if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== null)
          throw new Error('Removal failed.');
        reportAssociationDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          pending = parseReportAssociationPending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(pending))
            throw new Error('Recovery changed.');
        } catch {
          if (previous)
            return { reportAssociationPending: previous, reportAssociationRecovery: 'unavailable' };
          storage.removeItem(REPORT_ASSOCIATION_STORAGE_KEY);
          if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== null)
            throw new Error('Removal failed.');
          pending = null;
        }
      }
      if (pending && raw !== JSON.stringify(pending)) {
        const saved = JSON.stringify(pending);
        storage.setItem(REPORT_ASSOCIATION_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== saved)
          throw new Error('Readback failed.');
      }
      return { reportAssociationPending: pending, reportAssociationRecovery: 'ready' };
    } catch {
      return { reportAssociationPending: previous, reportAssociationRecovery: 'unavailable' };
    }
  }

  function reportAssociationLaneClear({ binding = true, candidate = true } = {}) {
    if (
      state.reportAssociationPending ||
      state.reportAssociationRecovery !== 'ready' ||
      reportAssociationDiscardRequired ||
      clearRecoveryRequired ||
      (binding && !reportBindingLaneClear({ candidate })) ||
      (candidate && !reportCandidateLaneClear())
    )
      return false;
    try {
      if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) === null) return true;
      emit({
        ...restoreReportAssociation(scope()),
        error: 'Resolve the saved association command before sending another command.',
      });
    } catch {
      emit({
        reportAssociationRecovery: 'unavailable',
        error: 'Recheck association recovery before continuing.',
      });
    }
    return false;
  }

  function restoreReportBinding(authScope) {
    let previous = null;
    try {
      if (state.reportBindingPending)
        previous = parseReportBindingPending(JSON.stringify(state.reportBindingPending), authScope);
    } catch {
      // A different HUMAN never inherits the original command.
    }
    try {
      if (reportBindingDiscardRequired) {
        storage.removeItem(REPORT_BINDING_STORAGE_KEY);
        if (storage.getItem(REPORT_BINDING_STORAGE_KEY) !== null)
          throw new Error('Removal failed.');
        reportBindingDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(REPORT_BINDING_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          pending = parseReportBindingPending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(pending))
            throw new Error('Recovery changed.');
        } catch {
          if (previous)
            return { reportBindingPending: previous, reportBindingRecovery: 'unavailable' };
          storage.removeItem(REPORT_BINDING_STORAGE_KEY);
          if (storage.getItem(REPORT_BINDING_STORAGE_KEY) !== null)
            throw new Error('Removal failed.');
          pending = null;
        }
      }
      if (pending && raw !== JSON.stringify(pending)) {
        const saved = JSON.stringify(pending);
        storage.setItem(REPORT_BINDING_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_BINDING_STORAGE_KEY) !== saved)
          throw new Error('Readback failed.');
      }
      return { reportBindingPending: pending, reportBindingRecovery: 'ready' };
    } catch {
      return { reportBindingPending: previous, reportBindingRecovery: 'unavailable' };
    }
  }

  function reportBindingLaneClear({ candidate = true } = {}) {
    if (
      state.reportBindingPending ||
      state.reportBindingRecovery !== 'ready' ||
      reportBindingDiscardRequired ||
      clearRecoveryRequired ||
      (candidate && !reportCandidateLaneClear())
    )
      return false;
    try {
      if (storage.getItem(REPORT_BINDING_STORAGE_KEY) === null) return true;
      emit({
        ...restoreReportBinding(scope()),
        error: 'Resolve the saved report binding before sending another command.',
      });
    } catch {
      emit({
        reportBindingRecovery: 'unavailable',
        error: 'Recheck binding recovery before continuing.',
      });
    }
    return false;
  }

  function reportBindingOtherLanesReady() {
    return (
      reportContextOtherLanesReady({ association: false, binding: false }) &&
      reportAssociationLaneClear({ binding: false }) &&
      reportContextLaneClear()
    );
  }

  function restoreReportCandidate(authScope) {
    let previous = null;
    try {
      if (state.reportCandidatePending)
        previous = parseReportCandidatePending(
          JSON.stringify(state.reportCandidatePending),
          authScope,
        );
    } catch {
      // A different HUMAN never inherits the original candidate command.
    }
    try {
      if (reportCandidateDiscardRequired) {
        storage.removeItem(REPORT_CANDIDATE_STORAGE_KEY);
        if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== null)
          throw new Error('Removal failed.');
        reportCandidateDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(REPORT_CANDIDATE_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          pending = parseReportCandidatePending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(pending))
            throw new Error('Recovery changed.');
        } catch {
          if (previous)
            return { reportCandidatePending: previous, reportCandidateRecovery: 'unavailable' };
          storage.removeItem(REPORT_CANDIDATE_STORAGE_KEY);
          if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== null)
            throw new Error('Removal failed.');
          pending = null;
        }
      }
      if (pending && raw !== JSON.stringify(pending)) {
        const saved = JSON.stringify(pending);
        storage.setItem(REPORT_CANDIDATE_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== saved)
          throw new Error('Readback failed.');
      }
      return { reportCandidatePending: pending, reportCandidateRecovery: 'ready' };
    } catch {
      return { reportCandidatePending: previous, reportCandidateRecovery: 'unavailable' };
    }
  }

  function restoreReportExport(authScope) {
    let previous = null;
    try {
      if (state.reportExportPending)
        previous = parseReportExportPending(JSON.stringify(state.reportExportPending), authScope);
    } catch {
      // A different HUMAN never inherits an uncertain export command.
    }
    try {
      if (reportExportDiscardRequired) {
        storage.removeItem(REPORT_EXPORT_STORAGE_KEY);
        if (storage.getItem(REPORT_EXPORT_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        reportExportDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(REPORT_EXPORT_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          pending = parseReportExportPending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(pending))
            throw new Error('Recovery changed.');
        } catch {
          if (previous)
            return { reportExportPending: previous, reportExportRecovery: 'unavailable' };
          storage.removeItem(REPORT_EXPORT_STORAGE_KEY);
          if (storage.getItem(REPORT_EXPORT_STORAGE_KEY) !== null)
            throw new Error('Removal failed.');
          pending = null;
        }
      }
      if (pending && raw !== JSON.stringify(pending)) {
        const saved = JSON.stringify(pending);
        storage.setItem(REPORT_EXPORT_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_EXPORT_STORAGE_KEY) !== saved)
          throw new Error('Readback failed.');
      }
      return { reportExportPending: pending, reportExportRecovery: 'ready' };
    } catch {
      return { reportExportPending: previous, reportExportRecovery: 'unavailable' };
    }
  }

  function reportExportLaneClear() {
    if (
      state.reportExportPending ||
      state.reportExportRecovery !== 'ready' ||
      reportExportDiscardRequired ||
      clearRecoveryRequired
    )
      return false;
    try {
      if (storage.getItem(REPORT_EXPORT_STORAGE_KEY) === null) return true;
      emit({
        ...restoreReportExport(scope()),
        error: 'Resolve the saved report export before sending another command.',
      });
    } catch {
      emit({
        reportExportRecovery: 'unavailable',
        error: 'Recheck report export recovery before continuing.',
      });
    }
    return false;
  }

  function exportReadScope() {
    if (locked || checkExpiry() || !manualSessionCurrent() || !state.selected) return null;
    return {
      workspace_id: state.context.workspace_id,
      customer_id: state.selected.customer_id,
      case_id: state.selected.case_id,
    };
  }

  function exportReadFence() {
    const epoch = generation,
      caseEpoch = caseGeneration;
    const session = state.session,
      selected = state.selected;
    return () =>
      epoch === generation &&
      caseEpoch === caseGeneration &&
      state.session === session &&
      state.selected === selected &&
      !checkExpiry() &&
      manualSessionCurrent();
  }

  function requireExportNoStore(headers) {
    if (
      !headers
        ?.get('cache-control')
        ?.split(',')
        .some((v) => v.trim().toLowerCase() === 'no-store')
    )
      throw new Error('Invalid export cache policy.');
  }

  function exportFailure(error, fallback) {
    const unavailable = [403, 404, 409, 410, 412, 416].includes(error.status);
    return {
      status: unavailable ? 'unavailable' : 'error',
      value: null,
      error: unavailable ? 'The export is unavailable with current case access.' : fallback,
    };
  }

  async function loadReportExports(position = null, history = []) {
    const target = exportReadScope();
    if (!target) return;
    const principal = state.session.principal_id;
    const current = exportReadFence(),
      sequence = ++serial.reportExports;
    const active = () => sequence === serial.reportExports && current();
    const cursor = position?.cursor ?? null;
    emit({
      reportExports: { ...emptyReportExports(), cursor, position, history, status: 'loading' },
    });
    try {
      const result = await api(integratedExportHistoryPath(target, { cursor }), {
        limit: 65536,
        responseParser(raw, _limit, headers) {
          requireExportNoStore(headers);
          return parseIntegratedExportHistory(raw, target, principal, hashBytes);
        },
      });
      if (!active()) return;
      if (position) {
        const utc = (v) => v.replace(/(?:\.(\d+))?Z$/, (_, f = '') => '.' + f.padEnd(6, '0'));
        if (
          result.as_of !== position.as_of ||
          result.next_cursor === cursor ||
          result.items.some(
            (item) =>
              utc(item.created_at) > utc(position.created_at) ||
              (utc(item.created_at) === utc(position.created_at) &&
                item.export_id >= position.export_id),
          )
        )
          throw new Error('Export history traversal changed.');
      }
      emit({
        reportExports: {
          ...result,
          cursor,
          position,
          history,
          status: 'ready',
          error: '',
          selected: null,
        },
      });
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return expired();
      emit({
        reportExports: {
          ...emptyReportExports(),
          cursor,
          position,
          history,
          ...exportFailure(error, 'Unable to verify export history. Refresh to retry.'),
        },
      });
    }
  }

  async function readReportExport(row) {
    const target = exportReadScope();
    if (!target || !state.reportExports.items.includes(row)) return;
    const prior = state.reportExports.selected === row ? state.reportExportDetail.value : null;
    const current = exportReadFence();
    emit({ reportExports: { ...state.reportExports, selected: row } });
    const sequence = ++serial.reportExportDetail;
    const active = () =>
      sequence === serial.reportExportDetail && current() && state.reportExports.selected === row;
    emit({ reportExportDetail: { ...emptyApprovedAnalysisDetail(), status: 'loading' } });
    try {
      const value = await api(integratedExportStatusPath(target, row.export_id), {
        limit: 8192,
        responseParser(raw, _limit, headers) {
          requireExportNoStore(headers);
          return parseIntegratedExportStatus(raw);
        },
      });
      if (!active()) return;
      if (
        [
          'export_id',
          'artifact_id',
          'artifact_revision_decimal',
          'artifact_sha256',
          'report_type',
        ].some((key) => value[key] !== row[key]) ||
        BigInt(value.state_revision_decimal) < BigInt((prior ?? row).state_revision_decimal)
      )
        throw new Error('Export identity or revision changed.');
      emit({ reportExportDetail: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return expired();
      emit({ reportExportDetail: exportFailure(error, 'Unable to verify this export status.') });
    }
  }

  async function loadReportExportDownload() {
    const target = exportReadScope();
    const detail = state.reportExportDetail;
    const status = detail.value;
    if (!target || detail.status !== 'ready' || status?.status !== 'ready') return;
    const current = exportReadFence(),
      sequence = ++serial.reportExportDownload;
    const active = () =>
      sequence === serial.reportExportDownload && current() && state.reportExportDetail === detail;
    emit({ reportExportDownload: { ...emptyApprovedAnalysisDetail(), status: 'loading' } });
    const chunks = [],
      deadline = now() + 120000;
    try {
      let offset = 0,
        total = null;
      do {
        if (!active()) return;
        if (now() >= deadline) throw new Error('Export download expired.');
        const request = integratedExportDownloadRequest(target, status, offset);
        const chunk = await api(request.path, {
          limit: request.max_bytes,
          status: 206,
          headers: { Range: request.range, 'If-Match': request.if_match },
          binaryParser: (data, headers, code) =>
            parseIntegratedExportChunk(data, headers, status, offset, code),
        });
        if (!active()) return;
        if (total !== null && chunk.total !== total) throw new Error('Export size changed.');
        total = chunk.total;
        offset = chunk.end + 1;
        chunks.push(chunk);
        if (chunks.length > 400 || now() >= deadline)
          throw new Error('Export download limit exceeded.');
      } while (offset < total);
      const bytes = await assembleIntegratedExportChunks(chunks, status, hashBytes);
      if (!active()) return;
      if (now() >= deadline) throw new Error('Export download expired.');
      emit({
        reportExportDownload: {
          status: 'ready',
          error: '',
          value: {
            bytes,
            export_id: status.export_id,
            artifact_sha256: status.artifact_sha256,
            state_revision_decimal: status.state_revision_decimal,
            verified: true,
          },
        },
      });
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return expired();
      emit({ reportExportDownload: exportFailure(error, 'Unable to verify the exported DOCX.') });
    }
  }

  function exportOtherLanesReady() {
    return (
      reportContextOtherLanesReady({ exportLane: false, candidate: false, association: false }) &&
      reportCandidateLaneClear() &&
      reportContextLaneClear() &&
      reportAssociationLaneClear()
    );
  }

  async function sendReportExport(input, replay = false) {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.selected?.state === 'archived' ||
      state.reportExportRecovery !== 'ready' ||
      reportExportDiscardRequired ||
      clearRecoveryRequired
    )
      return;
    let pending = state.reportExportPending;
    if (replay !== !!pending || (!replay && !reportExportLaneClear())) return;
    const base = reportContextTarget(),
      detail = state.reportBindingDetail,
      metadata = state.reportCandidateMetadata;
    const acknowledgement = state.reportCandidateAcknowledgement;
    if (
      !base ||
      detail.status !== 'ready' ||
      metadata.status !== 'ready' ||
      (!replay && !acknowledgement)
    )
      return;
    if (!replay && !state.reportBindings.items.includes(state.reportBindings.selected)) return;
    const use = {
      audience: input?.audience,
      purpose: input?.purpose,
      retry_of_export_id: input?.retry_of_export_id,
    };
    const retryDetail = state.reportExportDetail;
    const current = exportReadFence();
    const active = () =>
      current() &&
      reportContextTarget()?.snapshot === base.snapshot &&
      state.reportBindingDetail === detail &&
      state.reportCandidateMetadata === metadata &&
      (replay || state.reportCandidateAcknowledgement === acknowledgement) &&
      (replay || !use.retry_of_export_id || state.reportExportDetail === retryDetail);
    const target = { binding: detail.value, metadata: metadata.value, acknowledgement };
    const csrf = verifiedSessionCsrf,
      epoch = generation;
    locked = true;
    emit({ sending: true, error: '', message: '' });
    try {
      if (!exportOtherLanesReady()) throw new Error('Resolve other saved commands.');
      if (
        !replay &&
        use.retry_of_export_id !== null &&
        (state.reportExportReceipt?.export_id !== use.retry_of_export_id ||
          retryDetail.value?.export_id !== use.retry_of_export_id ||
          !['restricted', 'blocked', 'failed', 'cancelled', 'expired'].includes(
            retryDetail.value.status,
          ))
      )
        throw new Error('Select the original terminal export.');
      const command = replay
        ? await rebuildReportExport(pending, base.scope, target, use, hashBytes)
        : await prepareReportExport(base.scope, target, use, randomUUID, hashBytes);
      if (!active()) return;
      pending = command.pending;
      const saved = JSON.stringify(pending);
      if (
        !exportOtherLanesReady() ||
        storage.getItem(REPORT_EXPORT_STORAGE_KEY) !== (replay ? saved : null)
      )
        throw new Error('Export recovery changed.');
      if (!replay) {
        emit({ reportExportPending: pending });
        if (!active()) return;
        storage.setItem(REPORT_EXPORT_STORAGE_KEY, saved);
      }
      if (
        !active() ||
        !exportOtherLanesReady() ||
        storage.getItem(REPORT_EXPORT_STORAGE_KEY) !== saved
      )
        throw new Error('Export recovery could not be verified.');
      const receipt = await api(command.path, {
        method: 'POST',
        status: 202,
        limit: 65536,
        body: command.body,
        requestTimeoutMs: 60000,
        headers: { ...command.headers, 'X-CSRF-Token': csrf },
        responseParser: (raw, _limit, headers) => {
          requireExportNoStore(headers);
          return parseReportExportReceipt(raw, base.scope, target, pending, use, hashBytes);
        },
      });
      if (!active()) return;
      if (storage.getItem(REPORT_EXPORT_STORAGE_KEY) !== saved)
        throw new Error('Export recovery changed.');
      storage.removeItem(REPORT_EXPORT_STORAGE_KEY);
      if (storage.getItem(REPORT_EXPORT_STORAGE_KEY) !== null)
        throw new Error('Export recovery could not be cleared.');
      emit({
        reportExportPending: null,
        reportExportReceipt: receipt,
        message: 'Export request admitted. Open export history to check its status.',
        error: '',
      });
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return expired();
      emit({
        error:
          'Unable to verify export admission. Check the original inputs or recover the saved request.',
        message: '',
      });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  async function openReportExportRecovery() {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.reportExportRecovery !== 'ready'
    )
      return;
    const pending = state.reportExportPending,
      base = reportContextTarget();
    if (!pending || !base) return;
    const current = exportReadFence();
    const sequence = ++serial.reportBindingDetail;
    const active = () =>
      current() &&
      state.reportExportPending === pending &&
      state.reportExportRecovery === 'ready' &&
      reportContextTarget()?.snapshot === base.snapshot &&
      sequence === serial.reportBindingDetail;
    let metadataSequence = null;
    try {
      const path = reportExportRecoveryBindingPath(pending, base.scope);
      emit({
        reportBindings: { ...state.reportBindings, selected: null },
        reportBindingDetail: { ...emptyApprovedAnalysisDetail(), status: 'loading' },
      });
      const binding = await api(path, {
        limit: 3 * 1024 * 1024,
        responseParser: (raw) =>
          parseReportExportRecoveryBindingDetail(
            raw,
            base.scope,
            pending,
            base.snapshot,
            hashBytes,
          ),
      });
      if (!active()) return;
      emit({
        reportBindings: { ...state.reportBindings, selected: binding.header },
        reportBindingDetail: { status: 'ready', value: binding, error: '' },
      });
      metadataSequence = ++serial.reportCandidateMetadata;
      const value = await api(candidateMetadataPath(base.scope, pending.artifact_id), {
        limit: 65536,
        responseParser: (raw, _limit, headers) =>
          parseReportCandidateMetadata(raw, base.scope, binding, headers),
      });
      if (!active() || metadataSequence !== serial.reportCandidateMetadata) return;
      if (
        value.artifact_id !== pending.artifact_id ||
        value.revision_decimal !== pending.artifact_revision_decimal ||
        value.artifact_sha256 !== pending.artifact_sha256
      )
        throw new Error('Original artifact changed.');
      emit({ reportCandidateMetadata: { status: 'ready', value, error: '' }, error: '' });
    } catch (error) {
      if (
        !active() ||
        (metadataSequence !== null && metadataSequence !== serial.reportCandidateMetadata)
      )
        return;
      if (error.status === 401) return expired();
      emit({
        reportBindingDetail: exportFailure(error, 'Unable to restore the original export inputs.'),
      });
    }
  }

  function reportCandidateLaneClear() {
    if (
      state.reportCandidatePending ||
      state.reportCandidateRecovery !== 'ready' ||
      reportCandidateDiscardRequired ||
      clearRecoveryRequired
    )
      return false;
    try {
      if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) === null) return true;
      emit({
        ...restoreReportCandidate(scope()),
        error: 'Resolve the saved report candidate before sending another command.',
      });
    } catch {
      emit({
        reportCandidateRecovery: 'unavailable',
        error: 'Recheck candidate recovery before continuing.',
      });
    }
    return false;
  }

  function reportCandidateOtherLanesReady() {
    return (
      reportContextOtherLanesReady({ association: false, binding: false, candidate: false }) &&
      reportAssociationLaneClear({ binding: false, candidate: false }) &&
      reportBindingLaneClear({ candidate: false }) &&
      reportContextLaneClear()
    );
  }

  function reportCandidateCurrent(base, epoch, caseEpoch, bindingDetail, metadataState = null) {
    return (
      epoch === generation &&
      caseEpoch === caseGeneration &&
      !checkExpiry() &&
      manualSessionCurrent() &&
      reportContextTarget()?.snapshot === base.snapshot &&
      state.reportBindingDetail === bindingDetail &&
      (!metadataState || state.reportCandidateMetadata === metadataState)
    );
  }

  function candidateOperationTarget({ operation, replay = false, pending = null } = {}) {
    const base = reportContextTarget();
    const detailState = state.reportBindingDetail;
    const binding = detailState.status === 'ready' ? detailState.value : null;
    const row = state.reportBindings.selected;
    if (!base || !binding || !row) return null;
    const header = binding.header;
    if (
      header.binding_id !== row.binding_id ||
      header.binding_digest !== row.binding_digest ||
      header.snapshot_id !== base.scope.snapshot_id ||
      header.content_digest !== base.scope.snapshot_content_digest
    )
      return null;
    if (replay) {
      if (
        !pending ||
        pending.binding_id !== header.binding_id ||
        pending.binding_digest !== header.binding_digest ||
        pending.snapshot_id !== base.scope.snapshot_id ||
        pending.snapshot_content_digest !== base.scope.snapshot_content_digest ||
        pending.report_context_id !== header.report_context_id ||
        pending.context_revision_decimal !== header.report_context_revision_decimal ||
        pending.report_type !== header.report_type
      )
        return null;
    } else if (
      state.reportBindings.status !== 'ready' ||
      !state.reportBindings.items.includes(row) ||
      header.schema_version !== '1.1' ||
      header.binding_contract_version !== 'integrated-exact-binding-v2'
    )
      return null;
    let metadata = null;
    if (operation === 'ack') {
      metadata =
        state.reportCandidateMetadata.status === 'ready'
          ? state.reportCandidateMetadata.value
          : null;
      if (!metadata) return null;
    }
    return { scope: base.scope, binding, metadata, snapshot: base.snapshot, header };
  }

  async function loadReportBindings(after = null, history = []) {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const base = reportContextTarget();
    if (!base) return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const sequence = ++serial.reportBindings;
    const current = () =>
      epoch === generation &&
      caseEpoch === caseGeneration &&
      sequence === serial.reportBindings &&
      reportContextCurrent(base, epoch, caseEpoch);
    serial.reportBindingDetail++;
    emit({
      reportBindings: { ...evidencePage(), after, history, status: 'loading' },
      reportBindingDetail: emptyApprovedAnalysisDetail(),
    });
    try {
      const value = parseReportBindingPage(
        await api(
          `/cases/${base.scope.case_id}/reporting/report-bindings?limit=25${after ? `&after=${after}` : ''}`,
          { limit: 1048576 },
        ),
        base.scope,
      );
      if (!current()) return;
      if (after && value.items.some((item) => item.binding_id <= after))
        throw new Error('Invalid binding order.');
      emit({
        reportBindings: {
          ...value,
          items: value.items.filter(
            (item) =>
              item.snapshot_id === base.scope.snapshot_id &&
              item.content_digest === base.scope.snapshot_content_digest,
          ),
          after,
          history,
          status: 'ready',
          error: '',
          selected: null,
        },
      });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        reportBindings: {
          ...evidencePage(),
          after,
          history,
          status: [403, 404].includes(error.status) ? 'unavailable' : 'error',
          error: [403, 404].includes(error.status)
            ? 'Report bindings are unavailable with current case access.'
            : 'Unable to load report bindings. Retry to check current access.',
        },
      });
    }
  }

  async function readReportBinding(row, { recovery = false } = {}) {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const base = reportContextTarget();
    if (!base) return;
    if (
      row?.schema_version !== '1.1' ||
      row?.binding_contract_version !== 'integrated-exact-binding-v2'
    )
      return;
    if (
      !recovery &&
      (state.reportBindings.status !== 'ready' || !state.reportBindings.items.includes(row))
    )
      return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const sequence = ++serial.reportBindingDetail;
    const current = () =>
      sequence === serial.reportBindingDetail &&
      reportContextCurrent(base, epoch, caseEpoch) &&
      state.reportBindings.selected === row;
    emit({
      reportBindings: { ...state.reportBindings, selected: row },
      reportBindingDetail: { ...emptyApprovedAnalysisDetail(), status: 'loading' },
      reportCandidateMetadata: emptyApprovedAnalysisDetail(),
      reportCandidatePreview: emptyApprovedAnalysisDetail(),
    });
    try {
      const value = await api(reportBindingDetailPath(base.scope, row), {
        limit: 3 * 1024 * 1024,
        responseParser: (raw) => parseReportBindingDetail(raw, base.scope, row, base.snapshot),
      });
      if (current()) emit({ reportBindingDetail: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        reportBindingDetail: {
          status: [403, 404].includes(error.status) ? 'unavailable' : 'error',
          value: null,
          error: [403, 404].includes(error.status)
            ? 'The selected report binding is unavailable with current case access.'
            : 'Unable to verify the selected report binding. Refresh and retry.',
        },
        reportCandidateMetadata: emptyApprovedAnalysisDetail(),
        reportCandidatePreview: emptyApprovedAnalysisDetail(),
        reportCandidateAcknowledgement: null,
      });
    }
  }

  function candidateArtifactId() {
    return (
      state.reportCandidateMetadata.value?.artifact_id ||
      state.reportCandidateReceipt?.artifact_id ||
      state.reportCandidatePending?.artifact_id ||
      null
    );
  }

  async function refreshReportCandidateMetadata() {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const base = reportContextTarget();
    const detailState = state.reportBindingDetail;
    const binding = detailState.status === 'ready' ? detailState.value : null;
    const artifactId = candidateArtifactId();
    if (!base || !binding || !artifactId) return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const sequence = ++serial.reportCandidateMetadata;
    const current = () =>
      sequence === serial.reportCandidateMetadata &&
      reportCandidateCurrent(base, epoch, caseEpoch, detailState);
    emit({
      reportCandidateMetadata: { ...emptyApprovedAnalysisDetail(), status: 'loading' },
      reportCandidatePreview: emptyApprovedAnalysisDetail(),
      reportCandidateAcknowledgement: null,
    });
    const metadataState = state.reportCandidateMetadata;
    try {
      const value = await api(candidateMetadataPath(base.scope, artifactId), {
        limit: 65536,
        responseParser: (raw, _limit, headers) =>
          parseReportCandidateMetadata(raw, base.scope, binding, headers),
      });
      if (
        current() &&
        state.reportCandidateMetadata === metadataState &&
        value.binding_id === binding.header.binding_id &&
        value.artifact_id === artifactId
      )
        emit({ reportCandidateMetadata: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!current() || state.reportCandidateMetadata !== metadataState) return;
      if (error.status === 401) return expired();
      emit({
        reportCandidateMetadata: {
          status: [403, 404].includes(error.status) ? 'unavailable' : 'error',
          value: null,
          error: [403, 404].includes(error.status)
            ? 'Candidate metadata is unavailable with current case access.'
            : 'Unable to verify candidate metadata. Refresh to check current state.',
        },
        reportCandidatePreview: emptyApprovedAnalysisDetail(),
        reportCandidateAcknowledgement: null,
      });
    }
  }

  async function loadReportCandidatePreview() {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const base = reportContextTarget();
    const detailState = state.reportBindingDetail;
    const binding = detailState.status === 'ready' ? detailState.value : null;
    const metadataState = state.reportCandidateMetadata;
    const metadata = metadataState.status === 'ready' ? metadataState.value : null;
    if (!base || !binding || !metadata) return;
    if (metadata.status !== 'available' || metadata.integrity_outcome !== 'verified') {
      emit({
        reportCandidatePreview: {
          status: 'unavailable',
          value: null,
          error: 'Only an available, verified candidate can be previewed.',
        },
      });
      return;
    }
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const sequence = ++serial.reportCandidatePreview;
    const current = () =>
      sequence === serial.reportCandidatePreview &&
      reportCandidateCurrent(base, epoch, caseEpoch, detailState, metadataState);
    const total = metadata.artifact_size_bytes;
    const chunks = [];
    const maxChunk = 65536;
    const deadline = now() + 120000;
    const path = `/cases/${base.scope.case_id}/integrated-exact-artifacts/${metadata.artifact_id}/preview`;
    const etag = `"integrated-exact-v2.${metadata.revision_decimal}.${metadata.artifact_sha256}"`;
    emit({
      reportCandidatePreview: {
        status: 'loading',
        value: { received_bytes: 0, total_bytes: total },
        error: '',
      },
      reportCandidateAcknowledgement: null,
    });
    try {
      for (let start = 0; start < total; start += maxChunk) {
        if (!current()) return;
        if (now() >= deadline) throw new Error('Candidate preview request deadline exceeded.');
        const end = Math.min(start + maxChunk, total) - 1;
        const accepted = await api(path, {
          method: 'GET',
          requestTimeoutMs: Math.min(60000, Math.max(1, deadline - now())),
          headers: { Range: `bytes=${start}-${end}`, 'If-Match': etag },
          limit: maxChunk,
          status: 206,
          binaryParser: (data, headers, status) => {
            if (status !== 206)
              throw new Error('Candidate preview response was not partial content.');
            return parseCandidateChunk(data, headers, metadata, start, end);
          },
        });
        if (!current()) return;
        chunks.push(accepted);
        emit({
          reportCandidatePreview: {
            status: 'loading',
            value: { received_bytes: end + 1, total_bytes: total },
            error: '',
          },
        });
      }
      if (!current()) return;
      const data = await assembleCandidateChunks(chunks, metadata, hashBytes);
      if (!current()) return;
      if (now() >= deadline) throw new Error('Candidate preview request deadline exceeded.');
      emit({
        reportCandidatePreview: {
          status: 'ready',
          value: {
            bytes: data,
            artifact_id: metadata.artifact_id,
            artifact_sha256: metadata.artifact_sha256,
            revision_decimal: metadata.revision_decimal,
            verified: true,
          },
          error: '',
        },
        reportCandidateAcknowledgement: null,
      });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        reportCandidatePreview: {
          status: [403, 404, 409, 412].includes(error.status) ? 'unavailable' : 'error',
          value: null,
          error: [403, 404, 409, 412].includes(error.status)
            ? 'The candidate changed or is unavailable. Refresh metadata before loading bytes again.'
            : 'Candidate bytes could not be verified. Refresh metadata before retrying.',
        },
        reportCandidateAcknowledgement: null,
      });
    }
  }

  async function sendReportCandidate(operation, replay = false, confirmed = false) {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.reportCandidateRecovery !== 'ready' ||
      reportCandidateDiscardRequired ||
      clearRecoveryRequired
    )
      return;
    let pending = state.reportCandidatePending;
    if (replay !== !!pending || (!replay && !reportCandidateLaneClear())) return;
    if (replay) {
      try {
        pending = parseReportCandidatePending(JSON.stringify(pending), scope());
      } catch {
        emit({
          reportCandidateRecovery: 'unavailable',
          error: 'Candidate recovery pins are invalid.',
        });
        return;
      }
      operation = pending.operation;
    }
    if (operation === 'ack' && confirmed !== true) {
      emit({
        error:
          'Open and inspect the verified DOCX, then explicitly confirm inspection before acknowledgement.',
        message: '',
      });
      return;
    }
    const base = reportContextTarget();
    const detailState = state.reportBindingDetail;
    const metadataState = state.reportCandidateMetadata;
    const previewState = state.reportCandidatePreview;
    const bindingPage = state.reportBindings;
    if (!base) return;
    const target = candidateOperationTarget({ operation, replay, pending });
    if (!target) {
      emit({ error: 'Open the exact guarded binding and candidate metadata before continuing.' });
      return;
    }
    if (
      operation === 'ack' &&
      (previewState.status !== 'ready' ||
        previewState.value?.verified !== true ||
        previewState.value?.artifact_id !== target.metadata.artifact_id ||
        previewState.value?.artifact_sha256 !== target.metadata.artifact_sha256 ||
        previewState.value?.revision_decimal !== target.metadata.revision_decimal)
    ) {
      emit({
        error: 'Load and inspect the complete verified candidate before acknowledging it.',
        message: '',
      });
      return;
    }
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const csrf = verifiedSessionCsrf;
    const current = () =>
      reportCandidateCurrent(
        base,
        epoch,
        caseEpoch,
        detailState,
        operation === 'ack' ? metadataState : null,
      ) &&
      state.reportBindings === bindingPage &&
      (operation !== 'ack' || state.reportCandidatePreview === previewState);
    locked = true;
    emit({
      sending: true,
      reportCandidateAcknowledgement: null,
      error: '',
      message:
        operation === 'register'
          ? 'Registering the exact candidate…'
          : 'Acknowledging the inspected candidate…',
    });
    try {
      if (!reportCandidateOtherLanesReady())
        throw new Error('Resolve other saved commands before continuing with a candidate.');
      if (state.selected?.state === 'archived') throw new Error('This case is archived.');
      if (operation === 'register' && target.binding.header.recorded_status === 'retired')
        throw new Error('Retired bindings cannot register a candidate.');
      let command;
      if (replay) {
        if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('Original candidate recovery changed.');
        command = await rebuildReportCandidateCommand(
          pending,
          target.scope,
          {
            binding: target.binding,
            metadata: target.metadata,
          },
          hashBytes,
        );
      } else {
        command = await prepareReportCandidateCommand(
          target.scope,
          { binding: target.binding, metadata: target.metadata },
          operation,
          randomUUID,
          hashBytes,
        );
        if (!current()) return;
        if (
          !reportCandidateOtherLanesReady() ||
          storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== null
        )
          throw new Error('Recovery changed while preparing the candidate command.');
        pending = command.pending;
        const saved = JSON.stringify(pending);
        emit({ reportCandidatePending: pending });
        if (!current()) return;
        storage.setItem(REPORT_CANDIDATE_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== saved)
          throw new Error('Candidate recovery readback failed.');
      }
      if (!current()) return;
      if (
        !reportCandidateOtherLanesReady() ||
        storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== JSON.stringify(pending)
      )
        throw new Error('Candidate recovery changed before sending.');
      const receipt = await api(command.path, {
        method: 'POST',
        body: command.body,
        limit: 65536,
        requestTimeoutMs: operation === 'register' ? 90000 : 60000,
        headers: { ...command.headers, 'X-CSRF-Token': csrf },
        responseParser: (raw) =>
          parseReportCandidateReceipt(
            raw,
            target.scope,
            {
              binding: target.binding,
              metadata: target.metadata,
            },
            pending,
          ),
      });
      if (!current()) return;
      if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== JSON.stringify(pending))
        throw new Error('The receipt arrived but original candidate recovery changed.');
      storage.removeItem(REPORT_CANDIDATE_STORAGE_KEY);
      if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== null)
        throw new Error('The receipt arrived but candidate recovery could not be removed.');
      emit({
        reportCandidatePending: null,
        reportCandidateRecovery: 'ready',
        ...(operation === 'register'
          ? {
              reportCandidateReceipt: receipt,
              reportCandidateMetadata: { status: 'ready', value: receipt, error: '' },
              reportCandidatePreview: emptyApprovedAnalysisDetail(),
            }
          : { reportCandidateAcknowledgement: receipt }),
        error: '',
        message:
          operation === 'register'
            ? 'Candidate registered. Refresh its metadata before previewing bytes.'
            : 'Candidate acknowledgement recorded. Final export remains a separate action.',
      });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        ...([403, 404, 409, 412].includes(error.status)
          ? {
              reportCandidateMetadata: emptyApprovedAnalysisDetail(),
              reportCandidatePreview: emptyApprovedAnalysisDetail(),
              reportCandidateAcknowledgement: null,
            }
          : {}),
        reportCandidateRecovery: state.reportCandidatePending
          ? state.reportCandidateRecovery
          : 'ready',
        error: [403, 404].includes(error.status)
          ? 'The candidate operation is unavailable with current case access.'
          : error.status === 409 || error.status === 412
            ? 'The candidate changed or conflicted. Keep the original command, refresh guarded state, then replay or discard explicitly.'
            : 'The candidate operation was not confirmed. Keep its original recovery and replay explicitly after restoring the exact inputs.',
        message: state.reportCandidatePending
          ? 'The original candidate command is retained. Reopen its exact binding and metadata before replay.'
          : '',
      });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  async function openReportCandidateRecovery() {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const pending = state.reportCandidatePending;
    if (!pending || state.reportCandidateRecovery !== 'ready') return;
    const base = reportContextTarget();
    if (
      !base ||
      pending.workspace_id !== base.scope.workspace_id ||
      pending.customer_id !== base.scope.customer_id ||
      pending.case_id !== base.scope.case_id ||
      pending.snapshot_id !== base.scope.snapshot_id ||
      pending.snapshot_content_digest !== base.scope.snapshot_content_digest
    ) {
      emit({
        error: 'Select the original case and approved snapshot before opening candidate recovery.',
        message: '',
      });
      return;
    }
    const epoch = generation;
    const caseEpoch = caseGeneration;
    let sequence = serial.reportBindingDetail;
    try {
      const checked = parseReportCandidatePending(JSON.stringify(pending), base.scope);
      const rowOrPending = {
        ...checked,
        binding_id: checked.binding_id,
        binding_digest: checked.binding_digest,
      };
      serial.reportBindingDetail++;
      emit({
        reportBindings: { ...state.reportBindings, selected: rowOrPending },
        reportBindingDetail: { ...emptyApprovedAnalysisDetail(), status: 'loading' },
        reportCandidateMetadata: emptyApprovedAnalysisDetail(),
        reportCandidatePreview: emptyApprovedAnalysisDetail(),
        reportCandidateAcknowledgement: null,
      });
      sequence = serial.reportBindingDetail;
      const value = await api(reportBindingDetailPath(base.scope, checked), {
        limit: 3 * 1024 * 1024,
        responseParser: (raw) => parseReportBindingDetail(raw, base.scope, checked, base.snapshot),
      });
      if (
        epoch !== generation ||
        caseEpoch !== caseGeneration ||
        sequence !== serial.reportBindingDetail ||
        !reportContextCurrent(base, epoch, caseEpoch) ||
        state.reportCandidatePending !== pending
      )
        return;
      emit({
        reportBindingDetail: { status: 'ready', value, error: '' },
        reportCandidateReceipt: state.reportCandidateReceipt,
      });
      if (pending.operation === 'ack') await refreshReportCandidateMetadata();
    } catch (error) {
      if (
        epoch !== generation ||
        caseEpoch !== caseGeneration ||
        sequence !== serial.reportBindingDetail ||
        !reportContextCurrent(base, epoch, caseEpoch) ||
        state.reportCandidatePending !== pending
      )
        return;
      if (error.status === 401) return expired();
      emit({
        reportBindingDetail: {
          status: [403, 404].includes(error.status) ? 'unavailable' : 'error',
          value: null,
          error: [403, 404].includes(error.status)
            ? 'The original binding is unavailable with current case access.'
            : 'Unable to verify the original binding. Recheck recovery and retry.',
        },
        reportCandidateMetadata: emptyApprovedAnalysisDetail(),
        reportCandidatePreview: emptyApprovedAnalysisDetail(),
      });
    }
  }

  function reportBindingTarget({ replay = false, pending = null } = {}) {
    const base = reportContextTarget();
    const detail = state.reportContextDetail;
    const context = detail.status === 'ready' ? detail.value : null;
    const list = state.reportContexts;
    const catalog = state.reportTemplates;
    if (
      !base ||
      !context ||
      (!replay &&
        (list.status !== 'ready' ||
          context.current_revision_decimal !== context.revision_decimal ||
          !list.items.some((row) => sameContextPins(row, context)))) ||
      (replay &&
        (!pending ||
          context.report_context_id !== pending.report_context_id ||
          context.revision_decimal !== pending.context_revision_decimal ||
          context.context_digest !== pending.context_digest ||
          context.authority_digest !== pending.context_authority_digest)) ||
      catalog.status !== 'ready' ||
      !catalog.value
    )
      return null;
    return { context, snapshot: base.snapshot, catalog: catalog.value, scope: base.scope };
  }

  function reportBindingSelectionCurrent(
    target,
    contextDetail,
    contextList,
    catalogState,
    associations,
    replay,
    pending,
  ) {
    const current = reportBindingTarget({ replay, pending });
    return (
      !!current &&
      current.snapshot === target.snapshot &&
      current.context === target.context &&
      current.catalog === target.catalog &&
      state.reportContextDetail === contextDetail &&
      state.reportContexts === contextList &&
      state.reportTemplates === catalogState &&
      state.reportBindingAssociations === associations
    );
  }

  async function refreshReportTemplates() {
    return refreshTemplateCatalog(false);
  }

  async function refreshStandalonePacks() {
    return refreshTemplateCatalog(true);
  }

  async function refreshTemplateCatalog(standalone) {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const target = reportContextTarget();
    if (!target) return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const field = standalone ? 'standalonePacks' : 'reportTemplates';
    const sequence = ++serial[field];
    const current = () =>
      epoch === generation &&
      caseEpoch === caseGeneration &&
      sequence === serial[field] &&
      reportContextCurrent(target, epoch, caseEpoch);
    emit({
      [field]: { status: 'loading', value: null, error: '' },
      ...(standalone && {
        standaloneBindingReceipt: null,
        standaloneBindingError: '',
        standaloneArtifact: emptyApprovedAnalysisDetail(),
      }),
    });
    try {
      const parse = standalone ? parseStandalonePackCatalog : parseReportTemplateCatalog;
      const resource = standalone ? 'standalone-packs' : 'integrated-templates';
      const value = parse(
        await api(`/cases/${target.scope.case_id}/reporting/${resource}`, {
          limit: 32768,
        }),
        target.scope,
      );
      if (current()) emit({ [field]: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      const label = standalone ? 'Standalone Template Packs' : 'Integrated templates';
      emit({
        [field]: {
          status: 'error',
          value: null,
          error: [403, 404].includes(error.status)
            ? `${label} are unavailable with current case access.`
            : `Unable to load ${label.toLowerCase()}. Retry to check current access.`,
        },
      });
    }
  }

  async function createStandaloneBinding(audience) {
    if (locked || checkExpiry() || !manualSessionCurrent() || !reportBindingLaneClear()) return;
    const target = reportContextTarget();
    const catalog = state.standalonePacks;
    if (
      !target ||
      catalog.status !== 'ready' ||
      !catalog.value.items.length ||
      state.selected.state === 'archived' ||
      !reportBindingOtherLanesReady()
    )
      return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const current = () =>
      reportContextCurrent(target, epoch, caseEpoch) && state.standalonePacks === catalog;
    const csrf = verifiedSessionCsrf;
    locked = true;
    emit({
      sending: true,
      standaloneBindingReceipt: null,
      standaloneBindingError: '',
      standaloneArtifact: emptyApprovedAnalysisDetail(),
    });
    try {
      const { body, key } = await prepareStandaloneBinding(
        target,
        catalog.value,
        audience,
        hashBytes,
      );
      if (!current()) return;
      const receipt = await api(`/cases/${target.scope.case_id}/standalone-bindings`, {
        method: 'POST',
        body,
        limit: 4096,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Request-ID': randomUUID(),
          'Idempotency-Key': key,
        },
        responseParser: parseStandaloneBindingReceipt,
      });
      if (current()) emit({ standaloneBindingReceipt: { ...receipt, audience } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        standaloneBindingError: [403, 404].includes(error.status)
          ? 'Current case access does not allow this standalone binding.'
          : error.status === 409
            ? 'The standalone binding conflicted. Reload the Pack and approved analysis.'
            : 'Binding creation was not confirmed. Retry with the same Pack and audience.',
      });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  async function createStandaloneArtifact() {
    if (locked || checkExpiry() || !manualSessionCurrent() || !reportBindingLaneClear()) return;
    const target = reportContextTarget();
    const binding = state.standaloneBindingReceipt;
    const catalog = state.standalonePacks;
    const pack = catalog.value?.items[0];
    if (
      !target ||
      !binding ||
      !pack ||
      state.selected.state === 'archived' ||
      !reportBindingOtherLanesReady()
    )
      return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const current = () =>
      reportContextCurrent(target, epoch, caseEpoch) &&
      state.standaloneBindingReceipt === binding &&
      state.standalonePacks === catalog;
    const csrf = verifiedSessionCsrf;
    locked = true;
    emit({ sending: true, standaloneArtifact: { status: 'loading', value: null, error: '' } });
    try {
      const body = JSON.stringify({
        binding_id: binding.binding_id,
        expected_binding_digest: binding.binding_digest,
      });
      const key = await hashBytes(new TextEncoder().encode(body));
      if (!current()) return;
      const receipt = await api(`/cases/${target.scope.case_id}/standalone-artifacts`, {
        method: 'POST',
        body,
        limit: 4096,
        requestTimeoutMs: 90000,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Request-ID': randomUUID(),
          'Idempotency-Key': key,
        },
        responseParser: (raw, _, headers) =>
          parseStandaloneArtifactReceipt(raw, target, binding, pack, headers),
      });
      if (current()) emit({ standaloneArtifact: { status: 'ready', value: receipt, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        standaloneArtifact: {
          status: 'error',
          value: null,
          error: [403, 404].includes(error.status)
            ? 'Current case access does not allow creating the standalone candidate.'
            : 'Candidate creation was not confirmed. Retry to check the same binding.',
        },
      });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  async function loadStandalonePreview() {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const target = reportContextTarget();
    const artifactState = state.standaloneArtifact;
    const artifact = artifactState.status === 'ready' ? artifactState.value : null;
    if (!target || !artifact || state.standalonePreview.status === 'loading') return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const current = () =>
      reportContextCurrent(target, epoch, caseEpoch) && state.standaloneArtifact === artifactState;
    const limit = 65536;
    const deadline = now() + 120000;
    const total = artifact.artifact_size_bytes;
    const path = `/cases/${target.scope.case_id}/native-artifacts/${artifact.artifact_id}/preview`;
    emit({ standalonePreview: { status: 'loading', value: null, error: '' } });
    try {
      const bytes = new Uint8Array(total);
      for (let start = 0; start < total; start += limit) {
        if (!current()) return;
        if (now() >= deadline) throw new Error('Standalone preview deadline exceeded.');
        const end = Math.min(start + limit, total) - 1;
        const chunk = await api(path, {
          requestTimeoutMs: Math.min(60000, Math.max(1, deadline - now())),
          status: 206,
          limit,
          headers: { Range: `bytes=${start}-${end}`, 'If-Match': artifact.etag },
          binaryParser: (data, headers) =>
            verifyCandidateRange(data, headers, artifact, start, end, artifact.etag),
        });
        if (!current()) return;
        bytes.set(chunk, start);
      }
      const actual = await hashBytes(bytes);
      if (!current()) return;
      if (actual !== artifact.artifact_sha256 || now() >= deadline)
        throw new Error('Standalone preview verification failed.');
      emit({ standalonePreview: { status: 'ready', value: { bytes, artifact }, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        standalonePreview: {
          status: 'error',
          value: null,
          error: [403, 404, 409, 412].includes(error.status)
            ? 'Current access or candidate revision changed. Generate the candidate again to recheck.'
            : 'Candidate bytes could not be verified. Retry loading the DOCX.',
        },
      });
    }
  }

  async function acknowledgeStandalonePreview(confirmed) {
    if (
      confirmed !== true ||
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      !reportBindingLaneClear() ||
      !reportBindingOtherLanesReady()
    )
      return;
    const target = reportContextTarget();
    const preview = state.standalonePreview;
    const artifact = state.standaloneArtifact.value;
    const binding = state.standaloneBindingReceipt;
    const pack = state.standalonePacks.value?.items[0];
    if (
      !target ||
      !artifact ||
      !binding ||
      !pack ||
      preview.status !== 'ready' ||
      preview.value.artifact !== artifact ||
      state.selected.state === 'archived'
    )
      return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const current = () =>
      reportContextCurrent(target, epoch, caseEpoch) && state.standalonePreview === preview;
    const csrf = verifiedSessionCsrf;
    locked = true;
    emit({ sending: true, standaloneAck: { status: 'loading', value: null, error: '' } });
    try {
      const { command, body, key } = await prepareStandaloneAck(
        target,
        binding,
        artifact,
        pack,
        hashBytes,
      );
      if (!current()) return;
      const value = await api(
        `/cases/${target.scope.case_id}/native-artifacts/${artifact.artifact_id}/preview-acknowledgements`,
        {
          method: 'POST',
          body,
          limit: 4096,
          requestTimeoutMs: 60000,
          headers: {
            'Content-Type': 'application/json',
            'If-Match': artifact.etag,
            'X-CSRF-Token': csrf,
            'X-Request-ID': randomUUID(),
            'Idempotency-Key': key,
          },
          responseParser: (raw, _, headers) =>
            parseStandaloneAck(raw, target.scope, command, artifact, headers),
        },
      );
      if (current()) emit({ standaloneAck: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      if ([403, 404, 409, 412].includes(error.status)) {
        emit({
          standalonePreview: {
            status: 'error',
            value: null,
            error: 'The acknowledgement was refused. Reload the exact candidate to recheck access.',
          },
        });
      } else {
        emit({
          standaloneAck: {
            status: 'error',
            value: null,
            error: 'Acknowledgement was not confirmed. Retry for the same verified DOCX.',
          },
        });
      }
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  async function loadStandaloneExportHistory(nextPage = false) {
    const target = exportReadScope();
    const prior = state.standaloneExportHistory;
    if (!target || prior.status === 'loading') return;
    const after = nextPage ? prior.value?.next_after : null;
    if (nextPage && !after) return;
    const current = exportReadFence();
    emit({ standaloneExportHistory: { ...prior, status: 'loading', error: '' } });
    const pending = state.standaloneExportHistory;
    const active = () => current() && state.standaloneExportHistory === pending;
    try {
      const path =
        '/cases/' + target.case_id + '/native-exports' + (after ? '?after=' + after : '');
      const value = await api(path, {
        limit: 16384,
        responseParser: (raw, _, headers) => parseStandaloneExportHistory(raw, target, headers),
      });
      if (!active()) return;
      if (after && value.items.some((item) => item.export_id === after))
        throw new Error('History page repeated its cursor.');
      emit({ standaloneExportHistory: { status: 'ready', value, error: '' } });
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return expired();
      emit({
        standaloneExportHistory: {
          status: 'error',
          value: prior.value,
          error: [403, 404].includes(error.status)
            ? 'Standalone export history is unavailable for this case.'
            : 'Export history could not be loaded. Check again.',
        },
      });
    }
  }

  async function loadStandaloneExportDownload(exportId) {
    const target = exportReadScope();
    const history = state.standaloneExportHistory;
    const item = history.value?.items?.find((value) => value.export_id === exportId);
    if (!target || history.status !== 'ready' || item?.status !== 'completed') return;
    const current = exportReadFence(),
      sequence = ++serial.standaloneExportDownload;
    const active = () =>
      sequence === serial.standaloneExportDownload &&
      current() &&
      state.standaloneExportHistory.value === history.value;
    emit({
      standaloneExportDownload: {
        ...emptyApprovedAnalysisDetail(),
        status: 'loading',
        value: { export_id: item.export_id },
      },
    });
    const chunks = [],
      deadline = now() + 120000;
    const readRange = async (offset) => {
      // Each attempt is a fresh request re-authorized by the server. Retry a
      // range once only for a lost response or a transient owner failure.
      for (let attempt = 0; ; attempt++) {
        const request = standaloneExportDownloadRequest(target, item, offset);
        try {
          return await api(request.path, {
            limit: request.max_bytes,
            status: 206,
            headers: { Range: request.range, 'If-Match': request.if_match },
            binaryParser: (data, headers, code) =>
              parseStandaloneExportChunk(data, headers, item, offset, code),
          });
        } catch (error) {
          const transient = error.status === undefined || error.status === 503;
          if (attempt > 0 || !transient || !active() || now() >= deadline) throw error;
        }
      }
    };
    try {
      let offset = 0,
        total = null;
      do {
        if (!active()) return;
        if (now() >= deadline) throw new Error('Export download expired.');
        const chunk = await readRange(offset);
        if (!active()) return;
        if (total !== null && chunk.total !== total) throw new Error('Export size changed.');
        total = chunk.total;
        offset = chunk.end + 1;
        chunks.push(chunk);
        if (chunks.length > 400 || now() >= deadline)
          throw new Error('Export download limit exceeded.');
      } while (offset < total);
      const bytes = await assembleStandaloneExportChunks(chunks, item, hashBytes);
      if (!active()) return;
      if (now() >= deadline) throw new Error('Export download expired.');
      emit({
        standaloneExportDownload: {
          status: 'ready',
          error: '',
          value: {
            bytes,
            export_id: item.export_id,
            artifact_sha256: item.artifact_sha256,
            verified: true,
          },
        },
      });
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return expired();
      emit({
        standaloneExportDownload: {
          status: 'error',
          value: { export_id: item.export_id },
          error:
            error.status === 410
              ? 'This export is no longer available: Pack approval, source rights, retention or hold changed.'
              : error.status === 412
                ? 'The stored export changed. Refresh history before retrying.'
                : [403, 404].includes(error.status)
                  ? 'This export is unavailable for your current access.'
                  : 'The exported DOCX could not be downloaded and verified. Try again.',
        },
      });
    }
  }

  async function requestStandaloneExport(purpose) {
    if (locked || checkExpiry() || !manualSessionCurrent() || !reportBindingLaneClear()) return;
    const target = reportContextTarget();
    const ack = state.standaloneAck.value;
    const artifact = state.standaloneArtifact.value;
    const binding = state.standaloneBindingReceipt;
    if (
      !target ||
      !ack ||
      !artifact ||
      !binding ||
      state.standaloneExport.value ||
      state.selected.state === 'archived' ||
      !reportBindingOtherLanesReady()
    )
      return;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const current = () =>
      reportContextCurrent(target, epoch, caseEpoch) && state.standaloneAck.value === ack;
    const csrf = verifiedSessionCsrf;
    locked = true;
    emit({ sending: true, standaloneExport: { status: 'loading', value: null, error: '' } });
    try {
      const { body, key } = await prepareStandaloneExport(
        target,
        binding,
        artifact,
        ack,
        purpose,
        hashBytes,
      );
      if (!current()) return;
      const requestId = randomUUID();
      const receipt = await api(
        `/cases/${target.scope.case_id}/native-artifacts/${artifact.artifact_id}/export-requests`,
        {
          method: 'POST',
          status: 202,
          body,
          limit: 8192,
          requestTimeoutMs: 60000,
          headers: {
            'Content-Type': 'application/json',
            'If-Match': artifact.etag,
            'X-CSRF-Token': csrf,
            'X-Request-ID': requestId,
            'Idempotency-Key': key,
          },
          responseParser: (raw, _, headers) =>
            parseStandaloneExportReceipt(raw, ack, requestId, headers),
        },
      );
      if (current()) {
        emit({
          standaloneExport: { status: 'ready', value: { receipt, detail: null }, error: '' },
        });
      }
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        standaloneExport: {
          status: 'error',
          value: null,
          error:
            error.status === 409
              ? 'Export was refused. Check Pack release approval and the approved case purpose.'
              : 'Export could not be confirmed. Check the case purpose and retry with the same DOCX.',
        },
      });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  async function refreshStandaloneExport() {
    const previous = state.standaloneExport;
    const target = reportContextTarget();
    if (
      !target ||
      !previous.value ||
      previous.status === 'loading' ||
      checkExpiry() ||
      !manualSessionCurrent()
    )
      return;
    const { receipt } = previous.value;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    emit({ standaloneExport: { ...previous, status: 'loading', error: '' } });
    const pending = state.standaloneExport;
    const current = () =>
      reportContextCurrent(target, epoch, caseEpoch) && state.standaloneExport === pending;
    try {
      const detail = await api(
        `/cases/${target.scope.case_id}/native-exports/${receipt.export_id}/metadata`,
        {
          limit: 8192,
          responseParser: (raw, _, headers) => parseStandaloneExportStatus(raw, receipt, headers),
        },
      );
      if (current())
        emit({ standaloneExport: { status: 'ready', value: { receipt, detail }, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      emit({
        standaloneExport: {
          status: 'error',
          value: previous.value,
          error: 'Status could not be verified. Check the status again.',
        },
      });
    }
  }

  function addReportBindingAssociation() {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const target = reportBindingTarget({
      replay: !!state.reportBindingPending,
      pending: state.reportBindingPending,
    });
    const detailState = state.reportAssociationDetail;
    const association = detailState.status === 'ready' ? detailState.value : null;
    const row = state.reportAssociations.selected;
    const header = association?.header;
    if (
      !target ||
      !association ||
      !row ||
      !sameProposalPins(header, row) ||
      !associationMatchesSnapshot(header, target) ||
      header.recorded_decision !== 'accepted' ||
      header.recorded_status !== 'active' ||
      header.status_revision_decimal !== '1' ||
      header.report_context_id !== target.context.report_context_id ||
      header.context_revision_decimal !== target.context.revision_decimal ||
      association.context_digest !== target.context.context_digest ||
      association.context_authority_digest !== target.context.authority_digest ||
      !target.context.assets.some((asset) => asset.asset_id === header.asset_id)
    ) {
      emit({
        error: 'Open a current accepted active association for this exact context and snapshot.',
      });
      return;
    }
    const current = state.reportBindingAssociations;
    if (
      current.some(
        (item) =>
          item.header.association_decision_id === header.association_decision_id ||
          item.header.asset_id === header.asset_id ||
          item.header.proposal_id === header.proposal_id,
      )
    ) {
      emit({ error: 'Each selected asset and decision must be unique.' });
      return;
    }
    emit({ reportBindingAssociations: [...current, association], error: '', message: '' });
  }

  function removeReportBindingAssociation(proposalId) {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    if (typeof proposalId !== 'string') return;
    emit({
      reportBindingAssociations: state.reportBindingAssociations.filter(
        (item) => item.header.proposal_id !== proposalId,
      ),
      error: '',
      message: '',
    });
  }

  async function sendReportBinding(input, replay = false) {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.reportBindingRecovery !== 'ready' ||
      reportBindingDiscardRequired ||
      clearRecoveryRequired
    )
      return;
    const target = reportBindingTarget({ replay, pending: state.reportBindingPending });
    if (!target) return;
    let pending = state.reportBindingPending;
    if (replay !== !!pending || (!replay && !reportBindingLaneClear())) return;
    const contextDetail = state.reportContextDetail;
    const contextList = state.reportContexts;
    const catalogState = state.reportTemplates;
    const associations = state.reportBindingAssociations;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const csrf = verifiedSessionCsrf;
    const selectionCurrent = () =>
      epoch === generation &&
      caseEpoch === caseGeneration &&
      !checkExpiry() &&
      manualSessionCurrent() &&
      reportBindingSelectionCurrent(
        target,
        contextDetail,
        contextList,
        catalogState,
        associations,
        replay,
        state.reportBindingPending,
      );
    locked = true;
    emit({
      sending: true,
      reportBindingReceipt: null,
      error: '',
      message: 'Checking the selected report binding…',
    });
    try {
      if (!reportBindingOtherLanesReady())
        throw new Error('Resolve other saved commands before creating a report binding.');
      if (state.selected?.state === 'archived') throw new Error('This case is archived.');
      if (!associations.length) throw new Error('Add at least one accepted active association.');
      let body;
      if (replay) {
        pending = parseReportBindingPending(JSON.stringify(pending), target.scope);
        if (storage.getItem(REPORT_BINDING_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('Original report binding recovery changed.');
        body = await rebuildReportBinding(
          pending,
          target.scope,
          {
            context: target.context,
            snapshot: target.snapshot,
            catalog: target.catalog,
            associations,
          },
          input,
          hashBytes,
        );
      } else {
        const prepared = await prepareReportBinding(
          target.scope,
          {
            context: target.context,
            snapshot: target.snapshot,
            catalog: target.catalog,
            associations,
          },
          input,
          randomUUID,
          hashBytes,
        );
        if (!selectionCurrent()) return;
        if (!reportBindingOtherLanesReady() || storage.getItem(REPORT_BINDING_STORAGE_KEY) !== null)
          throw new Error('Recovery changed while preparing the report binding.');
        pending = prepared.pending;
        body = prepared.body;
        const saved = JSON.stringify(pending);
        emit({ reportBindingPending: pending });
        if (!selectionCurrent()) return;
        storage.setItem(REPORT_BINDING_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_BINDING_STORAGE_KEY) !== saved)
          throw new Error('Recovery readback failed.');
      }
      if (!selectionCurrent()) return;
      if (
        !reportBindingOtherLanesReady() ||
        storage.getItem(REPORT_BINDING_STORAGE_KEY) !== JSON.stringify(pending)
      )
        throw new Error('Recovery changed before sending the report binding.');
      const receipt = await api(reportBindingMutationPath(pending), {
        method: 'POST',
        body,
        limit: 3 * 1024 * 1024,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Request-ID': pending.request_id,
          'Idempotency-Key': pending.idempotency_key,
        },
        responseParser: (raw) => parseReportBindingReceipt(raw, pending, body, hashBytes),
      });
      if (!selectionCurrent()) return;
      if (storage.getItem(REPORT_BINDING_STORAGE_KEY) !== JSON.stringify(pending))
        throw new Error('The receipt arrived but original recovery changed.');
      storage.removeItem(REPORT_BINDING_STORAGE_KEY);
      if (storage.getItem(REPORT_BINDING_STORAGE_KEY) !== null)
        throw new Error('The receipt arrived but recovery could not be removed.');
      emit({
        reportBindingPending: null,
        reportBindingRecovery: 'ready',
        reportBindingReceipt: receipt,
        error: '',
        message: 'Proposed binding created. Open its guarded details explicitly to review it.',
      });
    } catch (error) {
      if (epoch !== generation || caseEpoch !== caseGeneration || checkExpiry()) return;
      if (error.status === 401) return expired();
      emit({
        reportBindingRecovery: state.reportBindingPending ? state.reportBindingRecovery : 'ready',
        error:
          error.status === 403 || error.status === 404
            ? 'The report binding is unavailable with current case access.'
            : error.status === 409
              ? 'The report binding conflicted. Keep the original command and refresh current context and decisions.'
              : 'The report binding was not confirmed. Keep the original recovery and replay explicitly after restoring its exact inputs.',
        message: state.reportBindingPending
          ? 'The original binding command is retained. Reselect its exact decisions, then replay or discard explicitly.'
          : '',
      });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  function reportAssociationOtherLanesReady() {
    return (
      reportContextOtherLanesReady({ association: false }) &&
      reportContextLaneClear() &&
      reportBindingLaneClear()
    );
  }

  function associationContextPins(pending) {
    return {
      report_context_id: pending.report_context_id,
      revision_decimal: pending.context_revision_decimal,
      context_digest: pending.context_digest,
      authority_digest: pending.context_authority_digest,
    };
  }

  function openReportAssociationRecovery() {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.reportAssociationRecovery !== 'ready'
    )
      return;
    const target = reportContextTarget();
    if (!target || !state.reportAssociationPending) return;
    try {
      const pending = parseReportAssociationPending(
        JSON.stringify(state.reportAssociationPending),
        target.scope,
      );
      if (pending.operation === 'propose') {
        const pins = associationContextPins(pending);
        // Keep the original historical revision as an explicit guarded selection.
        return readReportContext(pins, { row: pins });
      }
      return readReportAssociation(pending);
    } catch {
      emit({
        error: 'Select the original case and approved analysis before opening recovery.',
        message: '',
      });
    }
  }

  async function sendReportAssociation(operation, input) {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.reportAssociationRecovery !== 'ready' ||
      reportAssociationDiscardRequired ||
      clearRecoveryRequired
    )
      return;
    const snapshotTarget = reportContextTarget();
    if (!snapshotTarget) return;
    const replay = operation === 'replay';
    let pending = state.reportAssociationPending;
    if (replay !== !!pending || (!replay && !reportAssociationLaneClear())) return;
    const kind = replay ? pending.operation : operation;
    const contextDetail = state.reportContextDetail;
    const contextList = state.reportContexts;
    const proposalDetail = state.reportAssociationDetail;
    const selectedProposal = state.reportAssociations.selected;
    const context = contextDetail.status === 'ready' ? contextDetail.value : null;
    const detail = proposalDetail.status === 'ready' ? proposalDetail.value : null;
    const epoch = generation;
    const caseEpoch = caseGeneration;
    const csrf = verifiedSessionCsrf;
    const current = () => reportContextCurrent(snapshotTarget, epoch, caseEpoch);
    const selectionCurrent = () =>
      current() &&
      (kind === 'propose'
        ? state.reportContextDetail === contextDetail &&
          (replay || state.reportContexts === contextList)
        : state.reportAssociationDetail === proposalDetail &&
          state.reportAssociations.selected === selectedProposal);
    locked = true;
    emit({
      sending: true,
      reportAssociationReceipt: null,
      error: '',
      message: 'Checking the report association…',
    });
    try {
      if (!reportAssociationOtherLanesReady())
        throw new Error('Resolve other saved commands before sending an association.');
      if (replay)
        pending = parseReportAssociationPending(JSON.stringify(pending), snapshotTarget.scope);
      if (!replay && state.selected?.state === 'archived')
        throw new Error('This case is archived.');
      let target;
      if (kind === 'propose') {
        if (!context || !context.assets.some((asset) => asset.asset_id === input?.asset_id))
          throw new Error('Open the exact asset context before proposing.');
        if (
          replay
            ? !sameContextPins(context, associationContextPins(pending))
            : context.revision_decimal !== context.current_revision_decimal ||
              contextList.status !== 'ready' ||
              !contextList.items.some((row) => sameContextPins(row, context))
        )
          throw new Error('Open the required exact context revision before proposing.');
        target = { operation: kind, context, snapshot: snapshotTarget.snapshot };
      } else {
        if (
          !detail ||
          !sameProposalPins(detail.header, selectedProposal) ||
          !associationMatchesSnapshot(detail.header, snapshotTarget) ||
          (replay
            ? !sameProposalPins(detail.header, pending)
            : detail.header.recorded_status !== 'pending')
        )
          throw new Error('Open the exact proposal before deciding.');
        target = { operation: kind, detail, snapshot: snapshotTarget.snapshot };
      }
      let body;
      if (replay) {
        if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('Original association recovery changed.');
        body = await rebuildReportAssociation(
          pending,
          snapshotTarget.scope,
          target,
          input,
          hashBytes,
        );
      } else {
        const prepared = await prepareReportAssociation(
          snapshotTarget.scope,
          target,
          input,
          randomUUID,
          hashBytes,
        );
        if (!selectionCurrent()) return;
        if (
          !reportAssociationOtherLanesReady() ||
          storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== null
        )
          throw new Error('Recovery changed while preparing the report association.');
        pending = prepared.pending;
        body = prepared.body;
        const saved = JSON.stringify(pending);
        emit({ reportAssociationPending: pending });
        if (!selectionCurrent()) return;
        storage.setItem(REPORT_ASSOCIATION_STORAGE_KEY, saved);
        if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== saved)
          throw new Error('Recovery readback failed.');
      }
      if (!selectionCurrent()) return;
      if (
        !reportAssociationOtherLanesReady() ||
        storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== JSON.stringify(pending)
      )
        throw new Error('Recovery changed before sending the report association.');
      const receipt = await api(reportAssociationMutationPath(pending), {
        method: 'POST',
        body,
        limit: 3 * 1024 * 1024,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Request-ID': pending.request_id,
          'Idempotency-Key': pending.idempotency_key,
        },
        responseParser: (raw) => parseReportAssociationReceipt(raw, pending, body, hashBytes),
      });
      if (
        replay &&
        kind === 'decision' &&
        detail.header.recorded_decision !== 'pending' &&
        (receipt.association_decision_id !== detail.header.association_decision_id ||
          receipt.decision !== detail.header.recorded_decision)
      )
        throw new Error('The replay receipt does not match the recorded association decision.');
      if (!selectionCurrent()) return;
      if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== JSON.stringify(pending))
        throw new Error('The receipt arrived but original recovery changed.');
      storage.removeItem(REPORT_ASSOCIATION_STORAGE_KEY);
      if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== null)
        throw new Error('The receipt arrived but recovery could not be removed.');
      serial.reportAssociations++;
      emit({
        ...resetReportAssociationDetail(),
        reportAssociations: evidencePage(),
        reportAssociationPending: null,
        reportAssociationRecovery: 'ready',
        reportAssociationReceipt: receipt,
        error: '',
        message:
          kind === 'propose'
            ? 'Report association proposal recorded. Refresh proposals to review its current state.'
            : 'Report association decision confirmed. Refresh proposals to verify its current state.',
      });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) return expired();
      let recovery = state.reportAssociationRecovery;
      try {
        if (
          storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !==
          (pending ? JSON.stringify(pending) : null)
        )
          recovery = 'unavailable';
      } catch {
        recovery = 'unavailable';
      }
      emit({
        ...([403, 404].includes(error.status) ? resetReportAssociationDetail() : {}),
        reportAssociationRecovery: recovery,
        error:
          error.status === 409
            ? 'Association conflict. Keep the original command and review its exact targets.'
            : [403, 404].includes(error.status)
              ? 'The association is unavailable with current case or source access.'
              : 'The association was not confirmed. Check the exact inputs and recovery before retrying.',
        message: state.reportAssociationPending
          ? 'The original command is retained. Only explicit exact replay or discard is available.'
          : '',
      });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  function restoreReview(authScope) {
    let previous = null;
    try {
      if (state.reviewPending)
        previous = parseReviewPending(JSON.stringify(state.reviewPending), authScope);
    } catch {
      /* A different HUMAN never inherits the original intent. */
    }
    try {
      if (reviewDiscardRequired) {
        storage.removeItem(REVIEW_STORAGE_KEY);
        if (storage.getItem(REVIEW_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        reviewDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(REVIEW_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          const restored = parseReviewPending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(restored))
            return { reviewPending: previous, reviewRecovery: 'unavailable' };
          pending = restored;
        } catch {
          // A known uncertain intent must survive storage corruption until explicit discard.
          if (previous) return { reviewPending: previous, reviewRecovery: 'unavailable' };
          storage.removeItem(REVIEW_STORAGE_KEY);
          if (storage.getItem(REVIEW_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        }
      }
      if (pending && JSON.stringify(pending) !== raw) {
        const saved = JSON.stringify(pending);
        storage.setItem(REVIEW_STORAGE_KEY, saved);
        if (storage.getItem(REVIEW_STORAGE_KEY) !== saved) throw new Error('Recovery changed.');
      }
      return { reviewPending: pending, reviewRecovery: 'ready' };
    } catch {
      return { reviewPending: previous, reviewRecovery: 'unavailable' };
    }
  }
  function restoreOffline(authScope) {
    let previous = null;
    try {
      if (state.offlinePending)
        previous = parseOfflinePending(JSON.stringify(state.offlinePending), authScope);
    } catch {
      /* A different HUMAN never inherits the original intent. */
    }
    try {
      if (offlineDiscardRequired) {
        storage.removeItem(OFFLINE_STORAGE_KEY);
        if (storage.getItem(OFFLINE_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        offlineDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(OFFLINE_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          const restored = parseOfflinePending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(restored))
            return { offlinePending: previous, offlineRecovery: 'unavailable' };
          pending = restored;
        } catch {
          // A known uncertain intent must survive storage corruption until explicit discard.
          if (previous) return { offlinePending: previous, offlineRecovery: 'unavailable' };
          storage.removeItem(OFFLINE_STORAGE_KEY);
          if (storage.getItem(OFFLINE_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        }
      }
      if (pending && JSON.stringify(pending) !== raw) {
        const saved = JSON.stringify(pending);
        storage.setItem(OFFLINE_STORAGE_KEY, saved);
        if (storage.getItem(OFFLINE_STORAGE_KEY) !== saved) throw new Error('Recovery changed.');
      }
      return { offlinePending: pending, offlineRecovery: 'ready' };
    } catch {
      return { offlinePending: previous, offlineRecovery: 'unavailable' };
    }
  }
  function restoreAuthoring(authScope) {
    let previous = null;
    try {
      if (state.authoringPending)
        previous = parseDraftSavePending(JSON.stringify(state.authoringPending), authScope);
    } catch {
      /* A different HUMAN never inherits the original intent. */
    }
    try {
      if (authoringDiscardRequired) {
        storage.removeItem(DRAFT_SAVE_STORAGE_KEY);
        if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        authoringDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(DRAFT_SAVE_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          const restored = parseDraftSavePending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(restored))
            return { authoringPending: previous, authoringRecovery: 'unavailable' };
          pending = restored;
        } catch {
          // A known uncertain intent must survive storage corruption until explicit discard.
          if (previous) return { authoringPending: previous, authoringRecovery: 'unavailable' };
          storage.removeItem(DRAFT_SAVE_STORAGE_KEY);
          if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        }
      }
      if (pending && JSON.stringify(pending) !== raw) {
        const saved = JSON.stringify(pending);
        storage.setItem(DRAFT_SAVE_STORAGE_KEY, saved);
        if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== saved) throw new Error('Recovery changed.');
      }
      return { authoringPending: pending, authoringRecovery: 'ready' };
    } catch {
      return { authoringPending: previous, authoringRecovery: 'unavailable' };
    }
  }
  function restoreManual(authScope) {
    let previous = null;
    try {
      if (state.manualPending)
        previous = parseManualPending(JSON.stringify(state.manualPending), authScope);
    } catch {
      /* A different HUMAN never inherits the original intent. */
    }
    try {
      if (manualDiscardRequired) {
        storage.removeItem(MANUAL_STORAGE_KEY);
        if (storage.getItem(MANUAL_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        manualDiscardRequired = false;
        previous = null;
      }
      const raw = storage.getItem(MANUAL_STORAGE_KEY);
      let pending = previous;
      if (raw !== null) {
        try {
          const restored = parseManualPending(raw, authScope);
          if (previous && JSON.stringify(previous) !== JSON.stringify(restored))
            return { manualPending: previous, manualRecovery: 'unavailable' };
          pending = restored;
        } catch {
          // A known uncertain intent must survive storage corruption until explicit discard.
          if (previous) return { manualPending: previous, manualRecovery: 'unavailable' };
          storage.removeItem(MANUAL_STORAGE_KEY);
          if (storage.getItem(MANUAL_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        }
      }
      if (pending && JSON.stringify(pending) !== raw) {
        const saved = JSON.stringify(pending);
        storage.setItem(MANUAL_STORAGE_KEY, saved);
        if (storage.getItem(MANUAL_STORAGE_KEY) !== saved) throw new Error('Recovery changed.');
      }
      return { manualPending: pending, manualRecovery: 'ready' };
    } catch {
      return { manualPending: previous, manualRecovery: 'unavailable' };
    }
  }
  async function loadManualBases(after = null, history = []) {
    if (checkExpiry() || state.auth !== 'ready' || !state.selected) return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      seq = ++serial.manualBases;
    const selectedScope = {
      workspace_id: state.context.workspace_id,
      customer_id: state.selected.customer_id,
      case_id: state.selected.case_id,
    };
    emit({ manualBases: { ...evidencePage(), after, history, status: 'loading' } });
    try {
      const value = parseManualBasesPage(
        await api(
          `/cases/${selectedScope.case_id}/evidence/manual-bases?limit=25${after ? `&after=${after}` : ''}`,
          { limit: 1048576 },
        ),
        selectedScope,
      );
      if (
        epoch !== generation ||
        caseEpoch !== caseGeneration ||
        seq !== serial.manualBases ||
        checkExpiry()
      )
        return;
      emit({
        manualBases: { ...value, after, history, selected: null, status: 'ready', error: '' },
      });
    } catch (error) {
      if (
        epoch !== generation ||
        caseEpoch !== caseGeneration ||
        seq !== serial.manualBases ||
        checkExpiry()
      )
        return;
      if (error.status === 401) expired();
      else
        emit({
          manualBases: {
            ...evidencePage(),
            after,
            history,
            status: 'error',
            error:
              error.status === 403 || error.status === 404
                ? 'Legal-basis terms are unavailable with your current case access.'
                : 'Unable to load legal-basis terms. Refresh to retry.',
          },
        });
    }
  }
  function manualSessionCurrent() {
    if (state.auth !== 'ready') return false;
    try {
      if (verifiedSessionCsrf && csrfCookie(cookie()) === verifiedSessionCsrf) return true;
    } catch {
      /* Invalid or replaced cookie requires a fresh session verification. */
    }
    expired();
    return false;
  }
  function manualLaneClear() {
    if (!reviewLaneClear()) return false;
    if (
      state.manualPending ||
      state.manualRecovery !== 'ready' ||
      manualDiscardRequired ||
      clearRecoveryRequired
    )
      return false;
    try {
      if (storage.getItem(MANUAL_STORAGE_KEY) === null) return true;
      emit({
        ...restoreManual(scope()),
        error: 'Resolve the saved manual import before sending another command.',
      });
    } catch {
      emit({
        manualRecovery: 'unavailable',
        error: 'Recheck manual recovery storage before sending another command.',
      });
    }
    return false;
  }
  function manualOtherLanesReady() {
    return (
      reviewLaneClear() &&
      !state.pending &&
      !state.subjectPending &&
      state.recovery === 'ready' &&
      state.subjectRecovery === 'ready' &&
      !clearRecoveryRequired &&
      !subjectDiscardRequired &&
      storage.getItem(STORAGE_KEY) === null &&
      storage.getItem(SUBJECT_STORAGE_KEY) === null
    );
  }
  function reviewLaneClear() {
    if (!offlineLaneClear()) return false;
    if (
      state.reviewPending ||
      state.reviewRecovery !== 'ready' ||
      reviewDiscardRequired ||
      clearRecoveryRequired
    )
      return false;
    try {
      if (storage.getItem(REVIEW_STORAGE_KEY) === null) return true;
      emit({
        ...restoreReview(scope()),
        error: 'Resolve the saved draft action before sending another command.',
      });
    } catch {
      emit({
        reviewRecovery: 'unavailable',
        error: 'Recheck draft action recovery before continuing.',
      });
    }
    return false;
  }
  function reviewOtherLanesReady() {
    return (
      reportAssociationLaneClear() &&
      reportContextLaneClear() &&
      !state.pending &&
      !state.subjectPending &&
      !state.manualPending &&
      state.recovery === 'ready' &&
      state.subjectRecovery === 'ready' &&
      state.manualRecovery === 'ready' &&
      !clearRecoveryRequired &&
      !subjectDiscardRequired &&
      !manualDiscardRequired &&
      storage.getItem(STORAGE_KEY) === null &&
      storage.getItem(SUBJECT_STORAGE_KEY) === null &&
      storage.getItem(MANUAL_STORAGE_KEY) === null
    );
  }

  function offlineLaneClear() {
    if (!authoringLaneClear()) return false;
    if (state.offlinePending || state.offlineRecovery !== 'ready' || offlineDiscardRequired)
      return false;
    try {
      if (storage.getItem(OFFLINE_STORAGE_KEY) === null) return true;
      emit({
        ...restoreOffline(scope()),
        error: 'Resolve the saved offline selection before sending another command.',
      });
    } catch {
      emit({
        offlineRecovery: 'unavailable',
        error: 'Recheck offline selection recovery before continuing.',
      });
    }
    return false;
  }

  function offlineOtherLanesReady() {
    return (
      authoringLaneClear() &&
      reviewOtherLanesReady() &&
      !state.reviewPending &&
      state.reviewRecovery === 'ready' &&
      !reviewDiscardRequired &&
      storage.getItem(REVIEW_STORAGE_KEY) === null
    );
  }

  function offlineTarget() {
    const { selected, subjects, evidence } = state;
    const unit = subjects.selectedUnit;
    const source = evidence.selected;
    if (
      !selected ||
      subjects.units.status !== 'ready' ||
      !subjects.units.items.includes(unit) ||
      evidence.status !== 'ready' ||
      !evidence.items.includes(source)
    )
      return null;
    return {
      unit,
      source,
      scope: { ...scope(), customer_id: selected.customer_id, case_id: selected.case_id },
    };
  }

  function offlineSession(epoch, caseEpoch) {
    return (
      epoch === generation &&
      caseEpoch === caseGeneration &&
      !checkExpiry() &&
      manualSessionCurrent()
    );
  }

  async function loadOfflinePreview() {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const target = offlineTarget();
    if (!target) return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      loading = { status: 'loading', value: null, error: '' };
    const current = () => offlineSession(epoch, caseEpoch) && state.offlinePreview === loading;
    emit({ offlinePreview: loading, offlineReceipt: null });
    try {
      const inspection = await api(offlinePreviewPath(target.scope, target.unit, target.source), {
        limit: 3 * 1024 * 1024,
        responseParser: (raw) =>
          parseOfflinePreview(raw, target.scope, target.unit, target.source, hashBytes),
      });
      if (current()) emit({ offlinePreview: { status: 'ready', value: inspection, error: '' } });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) expired();
      else
        emit({
          ...([403, 404].includes(error.status) &&
          state.authoringSources.some(
            (item) => item.source_pin.evidence_id === target.source.evidence_id,
          )
            ? clearAuthoringContent()
            : {}),
          offlinePreview: {
            status: error.status === 403 || error.status === 404 ? 'unavailable' : 'error',
            value: null,
            error:
              error.status === 403 || error.status === 404
                ? 'The retained preview is unavailable with current case or source access.'
                : 'Unable to verify the retained VirusTotal preview. Check the source and try again.',
          },
        });
    }
  }

  async function sendOfflineSelection(input, replay = false) {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.offlineRecovery !== 'ready' ||
      offlineDiscardRequired ||
      state.offlinePreview.status !== 'ready'
    )
      return;
    const target = offlineTarget();
    if (!target || (!replay && (state.offlinePending || state.selected.state === 'archived')))
      return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      csrf = verifiedSessionCsrf,
      preview = state.offlinePreview,
      detail = state.draftDetail,
      row =
        state.drafts.status === 'ready' && state.drafts.items.includes(state.drafts.selected)
          ? state.drafts.selected
          : null;
    const sessionCurrent = () => offlineSession(epoch, caseEpoch);
    const selectionCurrent = () =>
      state.offlinePreview === preview &&
      (replay || (state.drafts.selected === row && state.draftDetail === detail));
    let pending = state.offlinePending;
    locked = true;
    emit({
      sending: true,
      error: '',
      message: 'Checking the offline selection…',
      offlineReceipt: null,
    });
    try {
      if (!offlineOtherLanesReady()) throw new Error('Other command recovery is active.');
      let body;
      if (replay) {
        pending = parseOfflinePending(JSON.stringify(pending), target.scope);
        if (storage.getItem(OFFLINE_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('Original recovery is unavailable.');
        body = await offlineSelectionBody(pending, preview.value, input, hashBytes);
      } else {
        if (storage.getItem(OFFLINE_STORAGE_KEY) !== null)
          throw new Error('Offline recovery already exists.');
        const prepared = await prepareOfflineSelection(
          target.scope,
          preview.value,
          row,
          row ? detail : null,
          input,
          randomUUID,
          hashBytes,
        );
        if (!sessionCurrent()) return;
        if (
          !selectionCurrent() ||
          !offlineOtherLanesReady() ||
          storage.getItem(OFFLINE_STORAGE_KEY) !== null
        )
          throw new Error('The selection changed while preparing the command.');
        pending = prepared.pending;
        body = prepared.body;
        emit({ offlinePending: pending });
        if (!sessionCurrent() || !selectionCurrent()) return;
        storage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(pending));
      }
      if (!sessionCurrent()) return;
      if (
        !selectionCurrent() ||
        !offlineOtherLanesReady() ||
        storage.getItem(OFFLINE_STORAGE_KEY) !== JSON.stringify(pending)
      )
        throw new Error('The exact selection or recovery changed before sending.');
      const receipt = await api(offlineSelectionPath(pending), {
        method: 'POST',
        body,
        limit: 65536,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Request-ID': pending.request_id,
          'Idempotency-Key': pending.idempotency_key,
        },
        responseParser: (raw) => parseOfflineSelectionReceipt(raw, pending),
      });
      if (!sessionCurrent()) return;
      if (storage.getItem(OFFLINE_STORAGE_KEY) !== JSON.stringify(pending))
        throw new Error('The original recovery changed before confirmation.');
      storage.removeItem(OFFLINE_STORAGE_KEY);
      if (storage.getItem(OFFLINE_STORAGE_KEY) !== null)
        throw new Error('Recovery could not be removed.');
      emit({
        offlinePending: null,
        offlineRecovery: 'ready',
        offlineReceipt: selectionCurrent() ? { ...receipt, case_id: pending.case_id } : null,
        offlinePreview: emptyOfflinePreview(),
        draftDetail: emptyDraftDetail(),
        error: '',
        message: 'Offline selection saved. Open the recorded draft to inspect and submit it.',
      });
      await loadDrafts();
    } catch (error) {
      if (!sessionCurrent()) return;
      if (error.status === 401) expired();
      else {
        try {
          if (storage.getItem(OFFLINE_STORAGE_KEY) !== (pending ? JSON.stringify(pending) : null))
            emit({ offlineRecovery: 'unavailable' });
        } catch {
          emit({ offlineRecovery: 'unavailable' });
        }
        const invalidated = [403, 404, 409].includes(error.status);
        if (invalidated) serial.draftDetail++;
        emit({
          ...(invalidated
            ? {
                offlinePreview: { status: 'unavailable', value: null, error: '' },
                draftDetail: emptyDraftDetail(),
              }
            : {}),
          error:
            error.status === 409
              ? 'Selection conflict. Inspect current drafts and source state before choosing a new action.'
              : error.status === 403 || error.status === 404
                ? 'The selection is unavailable with current case, source or draft access.'
                : 'Unable to confirm this exact offline selection. Check the preview, inputs and recovery.',
          message: state.offlinePending
            ? 'Explicit replay requires the original preview and choices. Discard only removes local recovery.'
            : '',
        });
      }
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  function authoringLaneClear() {
    if (!reportExportLaneClear() || !reportAssociationLaneClear() || !reportContextLaneClear())
      return false;
    if (
      state.authoringPending ||
      state.authoringRecovery !== 'ready' ||
      authoringDiscardRequired ||
      clearRecoveryRequired
    )
      return false;
    try {
      if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) === null) return true;
      emit({
        ...restoreAuthoring(scope()),
        error: 'Resolve the saved manual draft before continuing.',
      });
    } catch {
      emit({
        authoringRecovery: 'unavailable',
        error: 'Recheck draft save recovery before continuing.',
      });
    }
    return false;
  }
  function authoringOtherLanesReady() {
    return (
      reviewOtherLanesReady() &&
      !state.reviewPending &&
      state.reviewRecovery === 'ready' &&
      !reviewDiscardRequired &&
      !state.offlinePending &&
      state.offlineRecovery === 'ready' &&
      !offlineDiscardRequired &&
      storage.getItem(REVIEW_STORAGE_KEY) === null &&
      storage.getItem(OFFLINE_STORAGE_KEY) === null
    );
  }
  function authoringUnit() {
    const unit = state.subjects.selectedUnit;
    return state.selected &&
      state.subjects.units.status === 'ready' &&
      state.subjects.units.items.includes(unit)
      ? unit
      : null;
  }
  function clearAuthoringContent() {
    serial.draftDetail++;
    return {
      authoringSource: { status: 'unavailable', value: null, error: '' },
      authoringSources: [],
      authoringEpoch: state.authoringEpoch + 1,
      draftDetail: emptyDraftDetail(),
    };
  }
  async function loadAuthoringSource() {
    if (locked || checkExpiry() || !manualSessionCurrent()) return;
    const target = offlineTarget();
    if (!target) return;
    const epoch = generation,
      caseEpoch = caseGeneration;
    const loading = { status: 'loading', value: null, error: '' };
    const current = () => offlineSession(epoch, caseEpoch) && state.authoringSource === loading;
    emit({ authoringSource: loading });
    try {
      const source = await api(citationSourcePath(target.scope, target.unit, target.source), {
        limit: 65536,
        responseParser: (raw) => parseCitationSource(raw, target.scope, target.unit, target.source),
      });
      if (!current()) return;
      const sources = state.authoringSources.filter(
        (item) => item.source_pin.evidence_id !== source.source_pin.evidence_id,
      );
      sources.push(source);
      if (
        sources.length > 1000 ||
        new TextEncoder().encode(JSON.stringify(sources)).length > 2 * 1024 * 1024
      )
        throw new Error('Source collection exceeds the authoring limit.');
      emit({
        authoringSource: { status: 'ready', value: source, error: '' },
        authoringSources: sources,
      });
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) expired();
      else {
        const denied = [403, 404].includes(error.status);
        emit({
          ...(denied ? clearAuthoringContent() : {}),
          authoringSource: {
            status: denied ? 'unavailable' : 'error',
            value: null,
            error: denied
              ? 'Citation source is unavailable with current case or source access.'
              : 'Unable to verify this citation source. Retry or inspect the evidence.',
          },
        });
      }
    }
  }
  async function sendDraftSave(input, replay = false) {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      state.authoringRecovery !== 'ready' ||
      authoringDiscardRequired
    )
      return;
    const unit = authoringUnit();
    if (!unit || (!replay && (state.authoringPending || state.selected.state === 'archived')))
      return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      csrf = verifiedSessionCsrf;
    const sources = state.authoringSources,
      detail = state.draftDetail;
    const selectedScope = {
      ...scope(),
      customer_id: state.selected.customer_id,
      case_id: state.selected.case_id,
    };
    const row =
      state.drafts.status === 'ready' && state.drafts.items.includes(state.drafts.selected)
        ? state.drafts.selected
        : null;
    const sessionCurrent = () => offlineSession(epoch, caseEpoch);
    const unitCurrent = () => state.subjects.selectedUnit === unit;
    const selectionCurrent = () =>
      unitCurrent() &&
      state.authoringSources === sources &&
      (replay || (state.drafts.selected === row && state.draftDetail === detail));
    let pending = state.authoringPending;
    locked = true;
    emit({
      sending: true,
      error: '',
      message: 'Checking the manual draft…',
      authoringReceipt: null,
    });
    try {
      const copied = copyDraftInput(input);
      if (!authoringOtherLanesReady())
        throw new Error('Resolve other saved commands before saving a draft.');
      const base =
        copied.initial_language === null && detail.status === 'ready' && detail.mode === 'content'
          ? detail.value
          : null;
      let body;
      if (replay) {
        pending = parseDraftSavePending(JSON.stringify(pending), selectedScope);
        if (pending.analysis_unit_id !== unit.analysis_unit_id)
          throw new Error('Select the original analysis unit before replay.');
        if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('The original draft recovery changed.');
        body = await draftSaveBody(pending, unit, sources, base, copied, hashBytes);
      } else {
        if (
          copied.initial_language === null &&
          (!row ||
            row.analysis_unit_id !== unit.analysis_unit_id ||
            !base ||
            base.draft_id !== row.draft_id ||
            base.draft_digest !== row.draft_digest ||
            base.evidence_set_digest !== row.evidence_set_digest ||
            base.analysis_revision_decimal !== row.analysis_revision_decimal)
        )
          throw new Error('Open the exact selected draft content before editing it.');
        if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== null)
          throw new Error('Draft recovery already exists.');
        const prepared = await prepareDraftSave(
          selectedScope,
          unit,
          sources,
          base,
          copied,
          randomUUID,
          hashBytes,
        );
        if (!sessionCurrent()) return;
        if (
          !selectionCurrent() ||
          !authoringOtherLanesReady() ||
          storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== null
        )
          throw new Error('The draft or source selection changed while preparing the save.');
        pending = prepared.pending;
        body = prepared.body;
        emit({ authoringPending: pending });
        if (!sessionCurrent() || !selectionCurrent()) return;
        try {
          storage.setItem(DRAFT_SAVE_STORAGE_KEY, JSON.stringify(pending));
          if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== JSON.stringify(pending))
            throw new Error('Recovery readback failed.');
        } catch {
          emit({ authoringRecovery: 'unavailable' });
          throw new Error('The original draft save intent could not be stored.');
        }
      }
      if (!sessionCurrent()) return;
      if (
        !selectionCurrent() ||
        !authoringOtherLanesReady() ||
        storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== JSON.stringify(pending)
      )
        throw new Error('The original draft or recovery changed before sending.');
      const receipt = await api(draftSavePath(pending), {
        method: 'POST',
        body,
        limit: 65536,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
          'X-Request-ID': pending.request_id,
          'Idempotency-Key': pending.idempotency_key,
        },
        responseParser: (raw) => parseDraftSaveReceipt(raw, pending),
      });
      if (!sessionCurrent()) return;
      if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== JSON.stringify(pending))
        throw new Error('The response arrived but the original recovery changed.');
      storage.removeItem(DRAFT_SAVE_STORAGE_KEY);
      if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== null)
        throw new Error('The response arrived but recovery could not be removed.');
      const sameUnit = unitCurrent();
      emit({
        authoringPending: null,
        authoringRecovery: 'ready',
        authoringReceipt: sameUnit ? { ...receipt, case_id: pending.case_id } : null,
        ...(sameUnit
          ? { authoringEpoch: state.authoringEpoch + 1, draftDetail: emptyDraftDetail() }
          : {}),
        error: '',
        message: 'Draft save confirmed. Open the recorded revision to inspect and submit it.',
      });
      if (sameUnit) await loadDrafts();
    } catch (error) {
      if (!sessionCurrent()) return;
      if (error.status === 401) expired();
      else {
        try {
          if (
            storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== (pending ? JSON.stringify(pending) : null)
          )
            emit({ authoringRecovery: 'unavailable' });
        } catch {
          emit({ authoringRecovery: 'unavailable' });
        }
        const denied = unitCurrent() && [403, 404, 409].includes(error.status);
        emit({
          ...(denied ? clearAuthoringContent() : {}),
          error:
            error.status === 409
              ? 'Draft save conflict. Inspect current revisions before choosing a new action.'
              : error.status === 403 || error.status === 404
                ? 'Draft save is unavailable with current case or source rights.'
                : error.message || 'Unable to confirm the manual draft save.',
          message: state.authoringPending
            ? 'Keep the original inputs. Explicit replay must reconstruct the same draft and request.'
            : '',
        });
      }
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  async function sendReviewAction(operation, input, replay = false) {
    if (
      locked ||
      checkExpiry() ||
      !manualSessionCurrent() ||
      !state.selected ||
      state.reviewRecovery !== 'ready' ||
      reviewDiscardRequired
    )
      return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      operationCsrf = verifiedSessionCsrf;
    const selectedScope = {
      ...scope(),
      customer_id: state.selected.customer_id,
      case_id: state.selected.case_id,
    };
    const current = () =>
      epoch === generation &&
      caseEpoch === caseGeneration &&
      !checkExpiry() &&
      manualSessionCurrent() &&
      state.selected?.case_id === selectedScope.case_id &&
      state.selected?.customer_id === selectedScope.customer_id;
    const row = state.drafts.selected,
      detail = state.draftDetail;
    let pending = state.reviewPending,
      saved = false;
    if (!replay && pending) return;
    locked = true;
    emit({
      sending: true,
      error: '',
      message: 'Checking the selected draft action…',
      reviewReceipt: null,
    });
    try {
      const copied = copyReviewInput(input, replay ? pending?.operation : operation);
      if (!offlineLaneClear() || !reviewOtherLanesReady())
        throw new Error('Resolve other saved commands before a draft action.');
      if (replay) {
        pending = parseReviewPending(JSON.stringify(pending), selectedScope);
        if (storage.getItem(REVIEW_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('Draft action recovery changed. Reconnect before replay.');
      } else {
        if (
          state.selected.state === 'archived' ||
          state.drafts.status !== 'ready' ||
          !state.drafts.items.includes(row) ||
          detail.status !== 'ready' ||
          detail.value?.draft_id !== row?.draft_id ||
          detail.value?.draft_digest !== row.draft_digest ||
          detail.value?.evidence_set_digest !== row.evidence_set_digest ||
          detail.value?.analysis_revision_decimal !== row.analysis_revision_decimal
        )
          throw new Error('Select the exact current guarded draft before acting.');
        if (
          operation === 'submit'
            ? detail.value.state !== 'proposed' || detail.mode !== 'content'
            : detail.value.state !== 'in_review' ||
              (operation === 'accept' && detail.mode !== 'content')
        )
          throw new Error('Refresh and inspect the required draft content/state before acting.');
        if (
          operation !== 'submit' &&
          detail.mode === 'content' &&
          detail.value.contributor_principal_ids.includes(selectedScope.principal_id)
        )
          throw new Error('An independent reviewer is required.');
        if (storage.getItem(REVIEW_STORAGE_KEY) !== null)
          throw new Error('Draft action recovery changed. Reconnect before creating an action.');
        const prepared = await prepareReviewAction(
          selectedScope,
          row,
          operation,
          copied,
          randomUUID,
          hashBytes,
        );
        if (!current()) return;
        if (
          state.drafts.selected !== row ||
          state.draftDetail !== detail ||
          !state.drafts.items.includes(row) ||
          !offlineLaneClear() ||
          !reviewOtherLanesReady()
        )
          throw new Error('Draft selection or recovery changed while preparing the action.');
        if (storage.getItem(REVIEW_STORAGE_KEY) !== null)
          throw new Error('Draft action recovery changed while preparing the action.');
        pending = prepared.pending;
        emit({ reviewPending: pending });
        try {
          storage.setItem(REVIEW_STORAGE_KEY, JSON.stringify(pending));
          if (storage.getItem(REVIEW_STORAGE_KEY) !== JSON.stringify(pending))
            throw new Error('Recovery readback failed.');
        } catch {
          emit({ reviewRecovery: 'unavailable' });
          throw new Error('Draft action was not sent: original intent could not be saved.');
        }
      }
      saved = true;
      const body = await reviewActionBody(pending, copied, hashBytes);
      if (!current()) return;
      if (
        !offlineLaneClear() ||
        !reviewOtherLanesReady() ||
        (!replay && (state.drafts.selected !== row || state.draftDetail !== detail))
      )
        throw new Error('Draft selection or other recovery changed before sending.');
      if (storage.getItem(REVIEW_STORAGE_KEY) !== JSON.stringify(pending))
        throw new Error('Draft action recovery changed before sending.');
      emit({ message: 'Sending the original draft action…' });
      const receipt = await api(reviewActionPath(pending), {
        method: 'POST',
        body,
        limit: 65536,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': operationCsrf,
          'X-Request-ID': pending.request_id,
          'Idempotency-Key': pending.idempotency_key,
        },
        responseParser: (raw) => parseReviewActionReceipt(raw, pending),
      });
      if (!current()) return;
      if (storage.getItem(REVIEW_STORAGE_KEY) !== JSON.stringify(pending))
        throw new Error(
          'The response arrived but the saved intent changed. Keep the original recovery.',
        );
      storage.removeItem(REVIEW_STORAGE_KEY);
      if (storage.getItem(REVIEW_STORAGE_KEY) !== null)
        throw new Error('The response arrived but recovery could not be removed.');
      emit({
        reviewPending: null,
        reviewReceipt: {
          ...receipt,
          operation: pending.operation,
          audience: pending.audience,
          case_id: pending.case_id,
        },
        reviewRecovery: 'ready',
        draftDetail: emptyDraftDetail(),
        message:
          'Draft action confirmed by the server. Refresh the recorded draft before another action.',
        error: '',
      });
      await loadDrafts();
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) expired();
      else {
        try {
          const raw = storage.getItem(REVIEW_STORAGE_KEY);
          if (raw !== (pending ? JSON.stringify(pending) : null))
            emit({ reviewRecovery: 'unavailable' });
        } catch {
          emit({ reviewRecovery: 'unavailable' });
        }
        emit({
          error:
            error.status === 409
              ? 'Draft action conflict. Keep the original pins and request; inspect current state without replacing recovery.'
              : error.status === 403 || error.status === 404
                ? 'This draft action is unavailable with current case, source or independent-review rights.'
                : error.message || 'Unable to confirm the draft action.',
          message:
            saved || state.reviewPending
              ? 'Confirmation is uncertain. Explicit replay uses the original pins, request and exact original reason; discard only removes local recovery.'
              : '',
        });
      }
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }
  async function submitManual(file, input, creating) {
    if (
      locked ||
      checkExpiry() ||
      state.auth !== 'ready' ||
      !manualSessionCurrent() ||
      !state.selected ||
      state.manualRecovery !== 'ready' ||
      manualDiscardRequired ||
      (creating ? state.manualPending || state.selected.state === 'archived' : !state.manualPending)
    )
      return;
    const epoch = generation,
      caseEpoch = caseGeneration,
      operationCsrf = verifiedSessionCsrf;
    const selectedScope = {
      ...scope(),
      customer_id: state.selected.customer_id,
      case_id: state.selected.case_id,
    };
    const current = () =>
      epoch === generation &&
      caseEpoch === caseGeneration &&
      !checkExpiry() &&
      state.auth === 'ready' &&
      manualSessionCurrent() &&
      state.selected?.case_id === selectedScope.case_id &&
      state.selected?.customer_id === selectedScope.customer_id;
    let pending = state.manualPending,
      saved = false;
    locked = true;
    emit({
      sending: true,
      error: '',
      manualReceipt: null,
      reviewReceipt: null,
      message: 'Checking the selected evidence file…',
    });
    try {
      if (!manualOtherLanesReady()) throw new Error('Recheck recovery storage before importing.');
      let preparedInput, selectedBasis, basisSnapshot;
      if (creating) {
        selectedBasis = state.manualBases.selected;
        if (
          state.manualBases.status !== 'ready' ||
          !state.manualBases.items.includes(selectedBasis)
        )
          throw new Error('Select a reviewed legal basis for this case.');
        const blockedReason = manualImportBlockReason(selectedBasis, now());
        if (blockedReason) throw new Error(blockedReason);
        preparedInput = copyManualInput(input);
        basisSnapshot = JSON.stringify(selectedBasis);
        if (storage.getItem(MANUAL_STORAGE_KEY) !== null)
          throw new Error('Recovery storage changed. Reconnect before importing.');
      } else {
        pending = parseManualPending(JSON.stringify(pending), selectedScope);
        if (storage.getItem(MANUAL_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('Recovery storage changed. Reconnect before replay.');
      }
      const command = creating ? preparedInput : JSON.parse(pending.command);
      const identity = await readManualFile(file, command.media_type, hashBytes);
      if (!current()) return;
      if (!manualOtherLanesReady())
        throw new Error('Recovery storage changed during file preparation.');
      if (creating) {
        if (
          state.manualBases.status !== 'ready' ||
          state.manualBases.selected !== selectedBasis ||
          !state.manualBases.items.includes(selectedBasis) ||
          JSON.stringify(selectedBasis) !== basisSnapshot
        )
          throw new Error(
            'Legal-basis selection changed. Review the current terms before importing.',
          );
        const blockedReason = manualImportBlockReason(JSON.parse(basisSnapshot), now());
        if (blockedReason) throw new Error(blockedReason);
        if (storage.getItem(MANUAL_STORAGE_KEY) !== null)
          throw new Error('Recovery storage changed during file preparation.');
        pending = freezeManualPending(
          selectedScope,
          preparedInput,
          JSON.parse(basisSnapshot),
          { sha256: identity.sha256, size_bytes_decimal: identity.size_bytes_decimal },
          randomUUID,
        );
        emit({ manualPending: pending });
        try {
          const raw = JSON.stringify(pending);
          storage.setItem(MANUAL_STORAGE_KEY, raw);
          if (storage.getItem(MANUAL_STORAGE_KEY) !== raw) throw new Error('Recovery changed.');
        } catch {
          emit({ manualRecovery: 'unavailable' });
          throw new Error(
            'Evidence was not sent. Recovery storage could not save the original intent.',
          );
        }
      }
      saved = true;
      if (
        identity.sha256 !== pending.artifact_sha256 ||
        identity.size_bytes_decimal !== pending.artifact_size_bytes_decimal
      )
        throw new Error('Select the exact original file: its SHA-256 and byte size must match.');
      if (storage.getItem(MANUAL_STORAGE_KEY) !== JSON.stringify(pending)) {
        emit({ manualRecovery: 'unavailable' });
        throw new Error('Recovery storage changed after file preparation.');
      }
      const body = manualCaptureBody(pending, identity.bytes);
      if (!current()) return;
      emit({ message: 'Sending the frozen evidence import…' });
      const receipt = await api(pending.path, {
        method: 'POST',
        limit: 65536,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': operationCsrf,
          'X-Request-ID': pending.request_id,
          'Idempotency-Key': pending.idempotency_key,
        },
        body,
        responseParser: (raw) => parseManualCaptureReceipt(raw, pending),
      });
      if (!current()) return;
      // Never remove a record externally replaced during a network await.
      try {
        if (storage.getItem(MANUAL_STORAGE_KEY) !== JSON.stringify(pending))
          throw new Error('Recovery changed.');
        storage.removeItem(MANUAL_STORAGE_KEY);
        if (storage.getItem(MANUAL_STORAGE_KEY) !== null)
          throw new Error('Recovery removal failed.');
      } catch {
        emit({ manualRecovery: 'unavailable' });
        throw new Error(
          'The response arrived but recovery storage changed. Keep the original intent.',
        );
      }
      emit({
        manualPending: null,
        manualReceipt: receipt,
        manualBases: { ...state.manualBases, selected: null },
        message: 'Evidence import confirmed by the server.',
        error: '',
      });
      await loadEvidence();
    } catch (error) {
      if (!current()) return;
      if (error.status === 401) expired();
      else {
        try {
          const raw = storage.getItem(MANUAL_STORAGE_KEY);
          if (pending && raw !== JSON.stringify(pending)) emit({ manualRecovery: 'unavailable' });
          if (!pending && raw !== null) emit({ manualRecovery: 'unavailable' });
        } catch {
          emit({ manualRecovery: 'unavailable' });
        }
        emit({
          error:
            error.status === 409
              ? 'Import conflict. Keep the original file and frozen intent; review current terms without replacing its pins or key.'
              : error.status === 403 || error.status === 404
                ? 'This import is unavailable with current case access or source rights.'
                : error.message || 'Unable to confirm the evidence import.',
          message:
            saved || state.manualPending
              ? 'Confirmation is uncertain. Reselect the exact original file and explicitly retry the saved intent.'
              : 'Evidence was not sent. Check the file, source fields and selected legal basis.',
        });
      }
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }

  async function sendSubject(pending) {
    if (
      locked ||
      checkExpiry() ||
      state.auth !== 'ready' ||
      state.subjectRecovery !== 'ready' ||
      state.manualPending ||
      state.manualRecovery !== 'ready' ||
      manualDiscardRequired ||
      subjectDiscardRequired ||
      clearRecoveryRequired
    )
      return;
    if (!manualLaneClear()) return;
    locked = true;
    const epoch = generation,
      caseEpoch = caseGeneration;
    emit({ sending: true, error: '', message: 'Sending the saved subject command\u2026' });
    try {
      const restored = parseSubjectPending(storage.getItem(SUBJECT_STORAGE_KEY), scope());
      if (JSON.stringify(restored) !== JSON.stringify(pending))
        throw new Error('Recovery storage changed. Recheck storage before sending.');
      const input = JSON.parse(pending.body);
      const raw = await api(pending.path, {
        method: 'POST',
        status: 201,
        limit: 65536,
        headers: {
          'Content-Type': 'application/json',
          'X-Request-ID': pending.request_id,
          'Idempotency-Key': pending.idempotency_key,
        },
        body: pending.body,
      });
      const receipt =
        pending.operation === 'sample'
          ? parseSampleReceipt(raw, input)
          : { ...parseUnitReceipt(raw, input), receipt_confirmed: true };
      if (epoch !== generation || checkExpiry()) return;
      storage.removeItem(SUBJECT_STORAGE_KEY);
      if (storage.getItem(SUBJECT_STORAGE_KEY) !== null)
        throw new Error('Recovery removal failed.');
      const visible = caseEpoch === caseGeneration && state.selected?.case_id === pending.case_id;
      emit({
        subjectPending: null,
        sending: false,
        ...(visible
          ? {
              subjects: {
                ...state.subjects,
                [pending.operation === 'sample' ? 'selectedSample' : 'selectedUnit']: receipt,
              },
            }
          : {}),
        message: 'Subject command confirmed by the server.',
      });
      // Do not auto-refresh away the explicitly confirmed receipt selection.
    } catch (error) {
      if (epoch !== generation || checkExpiry()) return;
      failure(error, { sending: false });
      if (state.auth === 'ready')
        emit({
          message:
            'Confirmation is uncertain. The saved body and keys are unchanged; explicitly replay the original command when ready.',
        });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }
  async function createSubject(operation, input) {
    if (
      locked ||
      checkExpiry() ||
      state.auth !== 'ready' ||
      !state.selected ||
      state.selected.state === 'archived' ||
      state.pending ||
      state.subjectPending ||
      state.manualPending ||
      state.manualRecovery !== 'ready' ||
      state.recovery !== 'ready' ||
      state.subjectRecovery !== 'ready'
    )
      return;
    if (!manualLaneClear()) return;
    // A sample unit must refer to an explicitly selected listed/receipt sample.
    if (
      operation === 'unit' &&
      input.subject_kind === 'sample' &&
      input.primary_sample_id !== state.subjects.selectedSample?.sample_id
    ) {
      emit({ error: 'Select a sample in this case before creating a linked analysis unit.' });
      return;
    }
    let pending;
    try {
      pending = freezeSubjectPending(
        { ...scope(), case_id: state.selected.case_id },
        operation,
        input,
        randomUUID,
      );
    } catch {
      emit({ error: 'Subject was not sent. Check the metadata fields.', message: '' });
      return;
    }
    emit({ subjectPending: pending });
    try {
      const raw = JSON.stringify(pending);
      storage.setItem(SUBJECT_STORAGE_KEY, raw);
      if (storage.getItem(SUBJECT_STORAGE_KEY) !== raw) throw new Error('Recovery changed.');
    } catch {
      emit({
        subjectRecovery: 'unavailable',
        error: 'Subject was not sent. Recovery storage could not save the original command.',
        message: '',
      });
      return;
    }
    return sendSubject(pending);
  }
  async function connect() {
    if (locked) return;
    verifiedSessionCsrf = null;
    stopExpiry();
    const epoch = ++generation;
    serial.cases++;
    serial.profiles++;
    emit({
      auth: 'loading',
      session: null,
      cases: page(),
      profiles: page(),
      selected: null,
      subjects: resetSubjects(),
      evidence: evidencePage(),
      drafts: evidencePage(),
      draftDetail: emptyDraftDetail(),
      manualBases: evidencePage(),
      manualReceipt: null,
      reviewReceipt: null,
      sending: false,
      message: '',
      error: '',
    });
    try {
      const context = parseContext(await api('/workspace/context'));
      if (epoch !== generation) return;
      let sessionCsrf = null;
      try {
        sessionCsrf = csrfCookie(cookie());
      } catch {
        /* GET still determines sign-in state. */
      }
      const session = parseSession(await api('/session'));
      if (epoch !== generation) return;
      if (!sessionCsrf || csrfCookie(cookie()) !== sessionCsrf)
        throw new Error('Session cookies changed. Reconnect before continuing.');
      verifiedSessionCsrf = sessionCsrf;
      const selectedScope = {
        origin,
        workspace_id: context.workspace_id,
        principal_id: session.principal_id,
      };
      let previous = null;
      try {
        if (state.pending) previous = parsePending(JSON.stringify(state.pending), selectedScope);
      } catch {
        /* Different HUMAN never inherits the old command. */
      }
      let pending = previous,
        message = '',
        recovery = 'ready';
      try {
        if (clearRecoveryRequired) {
          clearStored();
          clearRecoveryRequired = false;
        }
        const raw = storage.getItem(STORAGE_KEY);
        if (raw !== null) {
          try {
            pending = parsePending(raw, selectedScope);
          } catch {
            storage.removeItem(STORAGE_KEY);
            if (storage.getItem(STORAGE_KEY) !== null) throw new Error('Recovery removal failed.');
            pending = previous;
            message = 'An invalid command or command belonging to another person was removed.';
          }
        }
        // Preserve a known uncertain command if storage was cleared separately.
        // Re-saving never sends it: only explicit replay can mutate the server.
        if (pending && (raw === null || JSON.stringify(pending) !== raw)) {
          const saved = JSON.stringify(pending);
          storage.setItem(STORAGE_KEY, saved);
          if (storage.getItem(STORAGE_KEY) !== saved) throw new Error('Recovery storage changed.');
        }
      } catch {
        recovery = 'unavailable';
        pending = previous;
        message =
          'Recovery storage is unavailable. Creation and replay remain blocked until reconnect can read it.';
      }
      // Clear-all failure must not allow either record to be restored or sent.
      const recovered = clearRecoveryRequired
        ? { subjectPending: null, subjectRecovery: 'unavailable' }
        : restoreSubject(selectedScope);
      const manualRecovered = clearRecoveryRequired
        ? { manualPending: null, manualRecovery: 'unavailable' }
        : restoreManual(selectedScope);
      const reviewRecovered = clearRecoveryRequired
        ? { reviewPending: null, reviewRecovery: 'unavailable' }
        : restoreReview(selectedScope);
      const offlineRecovered = clearRecoveryRequired
        ? { offlinePending: null, offlineRecovery: 'unavailable' }
        : restoreOffline(selectedScope);
      const authoringRecovered = clearRecoveryRequired
        ? { authoringPending: null, authoringRecovery: 'unavailable' }
        : restoreAuthoring(selectedScope);
      const contextRecovered = clearRecoveryRequired
        ? { reportContextPending: null, reportContextRecovery: 'unavailable' }
        : restoreReportContext(selectedScope);
      const associationRecovered = clearRecoveryRequired
        ? { reportAssociationPending: null, reportAssociationRecovery: 'unavailable' }
        : restoreReportAssociation(selectedScope);
      const bindingRecovered = clearRecoveryRequired
        ? { reportBindingPending: null, reportBindingRecovery: 'unavailable' }
        : restoreReportBinding(selectedScope);
      const candidateRecovered = clearRecoveryRequired
        ? { reportCandidatePending: null, reportCandidateRecovery: 'unavailable' }
        : restoreReportCandidate(selectedScope);
      const exportRecovered = clearRecoveryRequired
        ? { reportExportPending: null, reportExportRecovery: 'unavailable' }
        : restoreReportExport(selectedScope);
      emit({
        context,
        session,
        pending,
        recovery,
        ...recovered,
        ...manualRecovered,
        ...authoringRecovered,
        ...offlineRecovered,
        ...reviewRecovered,
        ...contextRecovered,
        ...associationRecovered,
        ...bindingRecovered,
        ...candidateRecovered,
        ...exportRecovered,
        auth: 'ready',
        message,
        error: '',
      });
      armExpiry();
      if (state.auth !== 'ready') return;
      await Promise.all([load('cases'), load('profiles')]);
    } catch (error) {
      if (epoch === generation) {
        if (error.status === 401) expired();
        else
          emit({
            auth: 'error',
            message: '',
            error: 'Unable to verify this workspace and session. Retry to reconnect.',
          });
      }
    }
  }
  async function login() {
    if (locked) return;
    verifiedSessionCsrf = null;
    locked = true;
    stopExpiry();
    const epoch = ++generation;
    emit({
      auth: 'signing-in',
      cases: page(),
      profiles: page(),
      selected: null,
      subjects: resetSubjects(),
      evidence: evidencePage(),
      drafts: evidencePage(),
      draftDetail: emptyDraftDetail(),
      manualBases: evidencePage(),
      manualReceipt: null,
      reviewReceipt: null,
      session: null,
      message: '',
      error: '',
    });
    try {
      const bootstrap = await api('/auth/bootstrap');
      closed(bootstrap, ['csrf_token']);
      if (
        typeof bootstrap.csrf_token !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(bootstrap.csrf_token)
      )
        throw new Error('Invalid login challenge.');
      if (epoch !== generation) return;
      const response = await api('/auth/login', {
        method: 'POST',
        headers: { 'X-CSRF-Token': bootstrap.csrf_token },
      });
      if (epoch === generation) navigate(authorizationURL(response));
    } catch (error) {
      if (epoch === generation)
        emit({ auth: 'expired', message: '', error: `Sign-in could not start. ${error.message}` });
    } finally {
      locked = false;
    }
  }
  async function send(pending) {
    if (
      locked ||
      checkExpiry() ||
      state.auth !== 'ready' ||
      state.recovery !== 'ready' ||
      state.manualPending ||
      state.manualRecovery !== 'ready' ||
      manualDiscardRequired
    )
      return;
    if (!manualLaneClear()) return;
    locked = true;
    const epoch = generation;
    emit({ sending: true, error: '', message: 'Sending the saved case command\u2026' });
    try {
      const restored = parsePending(storage.getItem(STORAGE_KEY), scope());
      if (JSON.stringify(restored) !== JSON.stringify(pending))
        throw new Error('Recovery storage changed. Reconnect before sending.');
      const selected = parseReceipt(
        await api('/cases', {
          method: 'POST',
          status: 201,
          headers: {
            'Content-Type': 'application/json',
            'X-Request-ID': pending.request_id,
            'Idempotency-Key': pending.idempotency_key,
          },
          body: pending.body,
        }),
        pending,
      );
      if (epoch !== generation || checkExpiry()) return;
      storage.removeItem(STORAGE_KEY);
      if (storage.getItem(STORAGE_KEY) !== null) throw new Error('Recovery removal failed.');
      emit({
        selected,
        subjects: resetSubjects(),
        evidence: evidencePage(),
        drafts: evidencePage(),
        draftDetail: emptyDraftDetail(),
        manualBases: evidencePage(),
        manualReceipt: null,
        reviewReceipt: null,
        pending: null,
        message: 'Case creation confirmed. The returned case is selected.',
      });
      await Promise.all([
        load('cases'),
        loadSubjects('samples'),
        loadSubjects('analysis-units'),
        loadEvidence(),
        loadManualBases(),
        loadDrafts(),
      ]);
    } catch (error) {
      if (epoch !== generation || checkExpiry()) return;
      failure(error, { sending: false });
      if (state.auth === 'ready')
        emit({
          message:
            'Creation is not confirmed. The saved command and key are unchanged. Reconnect if needed, then explicitly replay it.',
        });
    } finally {
      locked = false;
      if (epoch === generation && state.sending) emit({ sending: false });
    }
  }
  return {
    getSnapshot: () => state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    connect,
    login,
    refresh(kind) {
      return load(kind, state[kind].after, state[kind].history);
    },
    next(kind) {
      const p = state[kind];
      if (p.status === 'ready' && p.next_after)
        return load(kind, p.next_after, [...p.history, p.after]);
    },
    previous(kind) {
      const p = state[kind];
      if (p.status === 'ready' && p.history.length)
        return load(kind, p.history.at(-1), p.history.slice(0, -1));
    },
    async select(row) {
      if (locked || checkExpiry() || state.auth !== 'ready' || !state.cases.items.includes(row))
        return;
      emit({
        selected: row,
        subjects: resetSubjects(),
        evidence: evidencePage(),
        drafts: evidencePage(),
        draftDetail: emptyDraftDetail(),
        manualBases: evidencePage(),
        manualReceipt: null,
        reviewReceipt: null,
        message: 'Case selected.',
        error: '',
      });
      await Promise.all([
        loadSubjects('samples'),
        loadSubjects('analysis-units'),
        loadEvidence(),
        loadManualBases(),
        loadDrafts(),
      ]);
    },

    recheckManualStorage() {
      if (locked || checkExpiry() || state.auth !== 'ready') return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreManual(scope()), error: '', message: '' });
    },
    refreshManualBases() {
      return loadManualBases(state.manualBases.after, state.manualBases.history);
    },
    nextManualBases() {
      const value = state.manualBases;
      if (value.status === 'ready' && value.next_after)
        return loadManualBases(value.next_after, [...value.history, value.after].slice(-1000));
    },
    previousManualBases() {
      const value = state.manualBases;
      if (value.status === 'ready' && value.history.length)
        return loadManualBases(value.history.at(-1), value.history.slice(0, -1));
    },
    selectManualBasis(row) {
      if (
        !locked &&
        !checkExpiry() &&
        state.auth === 'ready' &&
        state.selected &&
        state.manualBases.status === 'ready' &&
        state.manualBases.items.includes(row)
      )
        emit({
          manualBases: { ...state.manualBases, selected: row },
          error: '',
          message: 'Legal-basis terms selected for review.',
        });
    },
    createManualEvidence(input, file) {
      return submitManual(file, input, true);
    },
    replayManualEvidence(file) {
      return submitManual(file, undefined, false);
    },
    discardManualEvidence() {
      if (locked || checkExpiry() || state.auth !== 'ready') return;
      manualDiscardRequired = true;
      try {
        storage.removeItem(MANUAL_STORAGE_KEY);
        if (storage.getItem(MANUAL_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        manualDiscardRequired = false;
        emit({
          manualPending: null,
          manualRecovery: 'ready',
          error: '',
          message: 'Local import recovery discarded. This does not undo a committed server import.',
        });
      } catch {
        emit({
          manualRecovery: 'unavailable',
          message: '',
          error: 'Recovery could not be discarded. Reconnect to finish the requested discard.',
        });
      }
    },

    loadAuthoringSource,
    createDraftSave(input) {
      return sendDraftSave(input);
    },
    replayDraftSave(input) {
      if (state.authoringPending) return sendDraftSave(input, true);
    },
    recheckAuthoringStorage() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreAuthoring(scope()), error: '', message: '' });
    },
    discardDraftSave() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      authoringDiscardRequired = true;
      try {
        storage.removeItem(DRAFT_SAVE_STORAGE_KEY);
        if (storage.getItem(DRAFT_SAVE_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        authoringDiscardRequired = false;
        emit({
          authoringPending: null,
          authoringRecovery: 'ready',
          authoringEpoch: state.authoringEpoch + 1,
          error: '',
          message: 'Local draft recovery removed. Committed revisions remain on the server.',
        });
      } catch {
        emit({
          authoringRecovery: 'unavailable',
          error: 'Recovery could not be removed. Recheck storage to finish discarding it.',
        });
      }
    },
    loadOfflinePreview,
    createOfflineSelection(input) {
      return sendOfflineSelection(input);
    },
    replayOfflineSelection(input) {
      if (state.offlinePending) return sendOfflineSelection(input, true);
    },
    recheckOfflineStorage() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreOffline(scope()), error: '', message: '' });
    },
    discardOfflineSelection() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      offlineDiscardRequired = true;
      try {
        storage.removeItem(OFFLINE_STORAGE_KEY);
        if (storage.getItem(OFFLINE_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        offlineDiscardRequired = false;
        emit({
          offlinePending: null,
          offlineRecovery: 'ready',
          offlinePreview: emptyOfflinePreview(),
          error: '',
          message: 'Local selection recovery removed. A committed draft remains on the server.',
        });
      } catch {
        emit({
          offlineRecovery: 'unavailable',
          error: 'Recovery could not be removed. Recheck storage to finish discarding it.',
        });
      }
    },
    createReviewAction(operation, input) {
      return sendReviewAction(operation, input);
    },
    replayReviewAction(input) {
      if (state.reviewPending) return sendReviewAction(state.reviewPending.operation, input, true);
    },
    recheckReviewStorage() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreReview(scope()), error: '', message: '' });
    },
    discardReviewAction() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      reviewDiscardRequired = true;
      try {
        storage.removeItem(REVIEW_STORAGE_KEY);
        if (storage.getItem(REVIEW_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        reviewDiscardRequired = false;
        emit({
          reviewPending: null,
          reviewRecovery: 'ready',
          error: '',
          message:
            'Local draft action recovery removed. This does not undo a committed server action.',
        });
      } catch {
        emit({
          reviewRecovery: 'unavailable',
          error: 'Recovery could not be removed. Recheck storage to finish discard.',
        });
      }
    },
    refreshReportAssociations() {
      const associationPage = state.reportAssociations;
      return loadReportAssociations(associationPage.after, associationPage.history);
    },
    refreshReportTemplates,
    refreshStandalonePacks,
    createStandaloneBinding,
    createStandaloneArtifact,
    loadStandalonePreview,
    acknowledgeStandalonePreview,
    requestStandaloneExport,
    loadStandaloneExportHistory,
    loadStandaloneExportDownload,
    refreshStandaloneExport,
    addReportBindingAssociation,
    removeReportBindingAssociation,
    createReportBinding(input) {
      return sendReportBinding(input);
    },
    replayReportBinding(input) {
      if (state.reportBindingPending) return sendReportBinding(input, true);
    },
    discardReportBinding() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      reportBindingDiscardRequired = true;
      try {
        storage.removeItem(REPORT_BINDING_STORAGE_KEY);
        if (storage.getItem(REPORT_BINDING_STORAGE_KEY) !== null)
          throw new Error('Removal failed.');
        reportBindingDiscardRequired = false;
        emit({
          reportBindingPending: null,
          reportBindingRecovery: 'ready',
          error: '',
          message: 'Local binding recovery discarded. Any committed binding remains on the server.',
        });
      } catch {
        emit({
          reportBindingRecovery: 'unavailable',
          error: 'Binding recovery could not be removed. Recheck storage to finish discarding it.',
        });
      }
    },
    recheckReportBindingStorage() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreReportBinding(scope()), error: '', message: '' });
    },
    nextReportAssociations() {
      const associationPage = state.reportAssociations;
      if (associationPage.status === 'ready' && associationPage.next_after)
        return loadReportAssociations(
          associationPage.next_after,
          [...associationPage.history, associationPage.after].slice(-1000),
        );
    },
    previousReportAssociations() {
      const associationPage = state.reportAssociations;
      if (
        ['ready', 'error', 'unavailable'].includes(associationPage.status) &&
        associationPage.history.length
      )
        return loadReportAssociations(
          associationPage.history.at(-1),
          associationPage.history.slice(0, -1),
        );
    },
    openReportAssociation(row) {
      if (
        state.reportAssociations.status === 'ready' &&
        state.reportAssociations.items.includes(row)
      )
        return readReportAssociation(row);
    },
    closeReportAssociation() {
      if (locked) return;
      emit({
        ...resetReportAssociationDetail(),
        reportAssociations: { ...state.reportAssociations, selected: null },
      });
    },
    openReportAssociationRecovery,
    proposeReportAssociation(input) {
      return sendReportAssociation('propose', input);
    },
    decideReportAssociation(input) {
      return sendReportAssociation('decision', input);
    },
    replayReportAssociation(input) {
      return sendReportAssociation('replay', input);
    },
    discardReportAssociation() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      reportAssociationDiscardRequired = true;
      try {
        storage.removeItem(REPORT_ASSOCIATION_STORAGE_KEY);
        if (storage.getItem(REPORT_ASSOCIATION_STORAGE_KEY) !== null)
          throw new Error('Removal failed.');
        reportAssociationDiscardRequired = false;
        emit({
          reportAssociationPending: null,
          reportAssociationRecovery: 'ready',
          error: '',
          message:
            'Local association recovery discarded. Any committed action remains on the server.',
        });
      } catch {
        emit({
          reportAssociationRecovery: 'unavailable',
          error: 'Recovery could not be removed. Recheck storage to finish discarding it.',
        });
      }
    },
    recheckReportAssociationStorage() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreReportAssociation(scope()), error: '', message: '' });
    },
    refreshReportContexts() {
      const contextPage = state.reportContexts;
      return loadReportContexts(contextPage.after, contextPage.history, true);
    },
    nextReportContexts() {
      const contextPage = state.reportContexts;
      if (contextPage.status === 'ready' && contextPage.next_after)
        return loadReportContexts(
          contextPage.next_after,
          [...contextPage.history, contextPage.after].slice(-1000),
        );
    },
    previousReportContexts() {
      const contextPage = state.reportContexts;
      if (
        ['ready', 'error', 'unavailable'].includes(contextPage.status) &&
        contextPage.history.length
      )
        return loadReportContexts(contextPage.history.at(-1), contextPage.history.slice(0, -1));
    },
    openReportContext(row) {
      if (state.reportContexts.status === 'ready' && state.reportContexts.items.includes(row))
        return readReportContext(row, { row });
    },
    closeReportContext() {
      if (locked) return;
      emit({
        ...clearReportContextDetails(),
        reportContexts: { ...state.reportContexts, selected: null },
      });
    },
    loadReportContextComparison() {
      const base = state.reportContextDetail;
      if (base.status !== 'ready' || state.reportContexts.status !== 'ready') return;
      const current = state.reportContexts.items.find(
        (row) => row.report_context_id === base.value.report_context_id,
      );
      if (current && BigInt(current.revision_decimal) > BigInt(base.value.revision_decimal))
        return readReportContext(current, { comparison: true });
    },
    openReportContextRecovery() {
      const target = reportContextTarget();
      if (!target || state.reportContextRecovery !== 'ready') return;
      try {
        if (!state.reportContextPending && state.reportBindingPending) {
          const binding = parseReportBindingPending(
            JSON.stringify(state.reportBindingPending),
            target.scope,
          );
          return readReportContext({
            report_context_id: binding.report_context_id,
            revision_decimal: binding.context_revision_decimal,
            context_digest: binding.context_digest,
            authority_digest: binding.context_authority_digest,
          });
        }
        if (!state.reportContextPending) return;
        const pending = parseReportContextPending(
          JSON.stringify(state.reportContextPending),
          target.scope,
        );
        const pins = reportContextPendingPins(pending);
        if (pins) return readReportContext(pins);
      } catch {
        emit({
          error: 'Select the original case and approved analysis before opening recovery.',
          message: '',
        });
      }
    },
    openSavedReportContext() {
      if (state.reportContextReceipt) return readReportContext(state.reportContextReceipt);
    },
    createReportContext(input) {
      return sendReportContext('create', input);
    },
    saveReportContext(input) {
      return sendReportContext('save', input);
    },
    replayReportContext(input) {
      return sendReportContext('replay', input);
    },
    discardReportContext() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      reportContextDiscardRequired = true;
      try {
        storage.removeItem(REPORT_CONTEXT_STORAGE_KEY);
        if (storage.getItem(REPORT_CONTEXT_STORAGE_KEY) !== null)
          throw new Error('Removal failed.');
        reportContextDiscardRequired = false;
        emit({
          reportContextPending: null,
          reportContextRecovery: 'ready',
          reportContextEpoch: state.reportContextEpoch + 1,
          error: '',
          message:
            'Local context recovery was discarded. Any committed revision remains on the server.',
        });
      } catch {
        emit({
          reportContextRecovery: 'unavailable',
          error: 'Recovery could not be removed. Recheck storage to finish discarding it.',
        });
      }
    },
    recheckReportContextStorage() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreReportContext(scope()), error: '', message: '' });
    },
    refreshReportExports() {
      return loadReportExports();
    },
    nextReportExports() {
      const value = state.reportExports,
        last = value.items.at(-1);
      if (value.status === 'ready' && value.next_cursor && last)
        return loadReportExports(
          {
            cursor: value.next_cursor,
            as_of: value.as_of,
            created_at: last.created_at,
            export_id: last.export_id,
          },
          [...value.history, value.position ?? null].slice(-100),
        );
    },
    previousReportExports() {
      const { history } = state.reportExports;
      if (history.length) return loadReportExports(history.at(-1), history.slice(0, -1));
    },
    openReportExport: readReportExport,
    refreshReportExportStatus() {
      if (state.reportExports.selected) return readReportExport(state.reportExports.selected);
    },
    closeReportExport() {
      if (!locked) emit({ reportExports: { ...state.reportExports, selected: null } });
    },
    loadReportExportDownload,
    openReportExportRecovery,
    requestReportExport(use) {
      return sendReportExport(use);
    },
    replayReportExport(use) {
      return sendReportExport(use, true);
    },
    discardReportExport() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      reportExportDiscardRequired = true;
      emit(restoreReportExport(scope()));
    },
    recheckReportExportStorage() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      if (clearRecoveryRequired) return connect();
      emit(restoreReportExport(scope()));
    },
    refreshReportBindings() {
      return loadReportBindings(state.reportBindings.after, state.reportBindings.history);
    },
    nextReportBindings() {
      const p = state.reportBindings;
      if (p.status === 'ready' && p.next_after)
        return loadReportBindings(p.next_after, [...p.history, p.after].slice(-1000));
    },
    previousReportBindings() {
      const p = state.reportBindings;
      if (['ready', 'error', 'unavailable'].includes(p.status) && p.history.length)
        return loadReportBindings(p.history.at(-1), p.history.slice(0, -1));
    },
    openReportBinding(row) {
      return readReportBinding(row);
    },
    closeReportBinding() {
      if (locked) return;
      serial.reportBindingDetail++;
      emit({
        reportBindings: { ...state.reportBindings, selected: null },
        reportBindingDetail: emptyApprovedAnalysisDetail(),
      });
    },
    prepareReportCandidate() {
      return sendReportCandidate('register');
    },
    replayReportCandidate(confirmed = false) {
      return sendReportCandidate(state.reportCandidatePending?.operation, true, confirmed);
    },
    acknowledgeReportCandidate(confirmed = false) {
      return sendReportCandidate('ack', false, confirmed);
    },
    refreshReportCandidateMetadata,
    loadReportCandidatePreview,
    openReportCandidateRecovery,
    discardReportCandidate() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      reportCandidateDiscardRequired = true;
      try {
        storage.removeItem(REPORT_CANDIDATE_STORAGE_KEY);
        if (storage.getItem(REPORT_CANDIDATE_STORAGE_KEY) !== null)
          throw new Error('Removal failed.');
        reportCandidateDiscardRequired = false;
        emit({
          reportCandidatePending: null,
          reportCandidateRecovery: 'ready',
          error: '',
          message:
            'Local candidate recovery discarded. Refresh the server state before continuing.',
        });
      } catch {
        emit({
          reportCandidateRecovery: 'unavailable',
          error: 'Candidate recovery could not be removed. Recheck storage.',
        });
      }
    },
    recheckReportCandidateStorage() {
      if (locked || checkExpiry() || !manualSessionCurrent()) return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreReportCandidate(scope()), error: '', message: '' });
    },
    refreshApprovedAnalyses() {
      const page = state.approvedAnalyses;
      return loadApprovedAnalyses(page.after, page.history);
    },
    nextApprovedAnalyses() {
      const page = state.approvedAnalyses;
      if (page.status === 'ready' && page.next_after)
        return loadApprovedAnalyses(page.next_after, [...page.history, page.after].slice(-1000));
    },
    previousApprovedAnalyses() {
      const page = state.approvedAnalyses;
      if (['ready', 'error', 'unavailable'].includes(page.status) && page.history.length)
        return loadApprovedAnalyses(page.history.at(-1), page.history.slice(0, -1));
    },
    openApprovedAnalysis,
    closeApprovedAnalysis() {
      serial.approvedAnalysisDetail++;
      emit({
        approvedAnalyses: { ...state.approvedAnalyses, selected: null },
        approvedAnalysisDetail: emptyApprovedAnalysisDetail(),
      });
    },
    refreshDrafts() {
      return loadDrafts(state.drafts.after, state.drafts.history);
    },
    nextDrafts() {
      const value = state.drafts;
      if (value.status === 'ready' && value.next_after)
        return loadDrafts(value.next_after, [...value.history, value.after].slice(-1000));
    },
    previousDrafts() {
      const value = state.drafts;
      if (
        (value.status === 'ready' || value.status === 'error' || value.status === 'unavailable') &&
        value.history.length
      )
        return loadDrafts(value.history.at(-1), value.history.slice(0, -1));
    },
    selectDraft(row) {
      return loadDraftDetail('metadata', row);
    },
    refreshDraftMetadata() {
      return loadDraftDetail('metadata');
    },
    openDraftContent() {
      return loadDraftDetail('content');
    },
    closeDraftContent() {
      serial.draftDetail++;
      emit({ draftDetail: emptyDraftDetail() });
    },
    refreshEvidence() {
      return loadEvidence(state.evidence.after, state.evidence.history);
    },
    nextEvidence() {
      const value = state.evidence;
      if (value.status === 'ready' && value.next_after)
        return loadEvidence(value.next_after, [...value.history, value.after].slice(-1000));
    },
    previousEvidence() {
      const value = state.evidence;
      if (value.status === 'ready' && value.history.length)
        return loadEvidence(value.history.at(-1), value.history.slice(0, -1));
    },
    selectEvidence(row) {
      if (
        !checkExpiry() &&
        state.auth === 'ready' &&
        state.selected &&
        state.evidence.status === 'ready' &&
        state.evidence.items.includes(row)
      )
        emit({
          evidence: { ...state.evidence, selected: row },
          message: 'Evidence metadata selected.',
          error: '',
        });
    },
    refreshSubjects(kind) {
      const value = state.subjects[subjectKey(kind)];
      return loadSubjects(kind, value.after, value.history);
    },
    nextSubjects(kind) {
      const value = state.subjects[subjectKey(kind)];
      if (value.status === 'ready' && value.next_after)
        return loadSubjects(kind, value.next_after, [...value.history, value.after]);
    },
    previousSubjects(kind) {
      const value = state.subjects[subjectKey(kind)];
      if (value.status === 'ready' && value.history.length)
        return loadSubjects(kind, value.history.at(-1), value.history.slice(0, -1));
    },
    selectSample(row) {
      if (
        !checkExpiry() &&
        state.auth === 'ready' &&
        state.selected &&
        state.subjects.samples.items.includes(row)
      )
        emit({
          subjects: { ...state.subjects, selectedSample: row },
          message: 'Sample selected.',
          error: '',
        });
    },
    selectUnit(row) {
      if (
        !checkExpiry() &&
        state.auth === 'ready' &&
        state.selected &&
        state.subjects.units.items.includes(row)
      )
        emit({
          subjects: { ...state.subjects, selectedUnit: row },
          message: 'Analysis unit selected.',
          error: '',
        });
    },
    registerSample(input) {
      return createSubject('sample', input);
    },
    createUnit(input) {
      return createSubject('unit', input);
    },
    replaySubject() {
      if (state.subjectPending) return sendSubject(state.subjectPending);
    },
    discardSubject() {
      if (locked || checkExpiry() || state.auth !== 'ready') return;
      subjectDiscardRequired = true;
      try {
        storage.removeItem(SUBJECT_STORAGE_KEY);
        if (storage.getItem(SUBJECT_STORAGE_KEY) !== null) throw new Error('Removal failed.');
        subjectDiscardRequired = false;
        emit({
          subjectPending: null,
          subjectRecovery: 'ready',
          message: 'Local recovery removed. This does not undo any committed server operation.',
          error: '',
        });
      } catch {
        emit({
          subjectRecovery: 'unavailable',
          message: '',
          error:
            'Local recovery could not be removed. Recheck storage to finish the requested discard.',
        });
      }
    },
    recheckSubjectStorage() {
      if (locked || checkExpiry() || state.auth !== 'ready') return;
      if (clearRecoveryRequired) return connect();
      emit({ ...restoreSubject(scope()), error: '', message: '' });
    },
    async create(profile, title) {
      if (
        locked ||
        checkExpiry() ||
        state.pending ||
        state.subjectPending ||
        state.manualPending ||
        state.manualRecovery !== 'ready' ||
        state.subjectRecovery !== 'ready' ||
        state.recovery !== 'ready' ||
        state.auth !== 'ready' ||
        !state.profiles.items.includes(profile)
      )
        return;
      if (!manualLaneClear()) return;
      let pending;
      try {
        pending = freezePending(scope(), profile, title, randomUUID);
      } catch (error) {
        emit({ error: `Case was not sent. ${error.message}`, sending: false });
        return;
      }
      try {
        const raw = JSON.stringify(pending);
        storage.setItem(STORAGE_KEY, raw);
        if (storage.getItem(STORAGE_KEY) !== raw)
          throw new Error('Recovery storage did not save the command.');
        emit({ pending });
        return await send(pending);
      } catch (error) {
        emit({
          pending: pending || state.pending,
          recovery: 'unavailable',
          error: `Case was not sent. ${error.message}`,
          sending: false,
        });
      }
    },
    replay() {
      if (state.pending) return send(state.pending);
    },
    async logout() {
      if (locked) return;
      verifiedSessionCsrf = null;
      locked = true;
      stopExpiry();
      const epoch = ++generation;
      serial.cases++;
      serial.profiles++;
      clearRecoveryRequired = true;
      try {
        clearStored();
        clearRecoveryRequired = false;
      } catch {
        /* Retry the explicit discard before any subsequent recovery read. */
      }
      emit({
        auth: 'signing-out',
        session: null,
        cases: page(),
        profiles: page(),
        selected: null,
        subjects: resetSubjects(),
        evidence: evidencePage(),
        drafts: evidencePage(),
        draftDetail: emptyDraftDetail(),
        manualBases: evidencePage(),
        manualReceipt: null,
        reviewReceipt: null,
        subjectPending: null,
        subjectRecovery: 'unknown',
        manualPending: null,
        manualRecovery: 'unknown',
        authoringPending: null,
        authoringRecovery: 'unknown',
        offlinePending: null,
        offlineRecovery: 'unknown',
        reviewPending: null,
        reviewRecovery: 'unknown',
        reportContextPending: null,
        reportContextRecovery: 'unknown',
        reportAssociationPending: null,
        reportAssociationRecovery: 'unknown',
        reportBindingPending: null,
        reportBindingRecovery: 'unknown',
        reportCandidatePending: null,
        reportCandidateRecovery: 'unknown',
        reportExportPending: null,
        reportExportRecovery: 'unknown',
        pending: null,
        recovery: 'unknown',
        message: '',
        error: '',
      });
      try {
        await api('/session/logout', { method: 'POST', empty: true });
        if (epoch === generation)
          emit({
            auth: 'expired',
            message: clearRecoveryRequired
              ? 'Signed out. Recovery storage could not be cleared; reconnect will retry the discard.'
              : 'Signed out. Pending recovery was cleared.',
          });
      } catch (error) {
        if (epoch === generation)
          emit({
            auth: 'expired',
            message: '',
            error: `Sign-out was not confirmed. Retry sign-out before leaving this shared device. ${error.message}`,
          });
      } finally {
        locked = false;
      }
    },
    dispose() {
      verifiedSessionCsrf = null;
      stopExpiry();
      events?.removeEventListener?.('focus', checkSessionEnvironment);
      events?.document?.removeEventListener?.('visibilitychange', checkSessionEnvironment);
      generation++;
      emit({
        auth: 'disposed',
        session: null,
        cases: page(),
        profiles: page(),
        selected: null,
        subjects: resetSubjects(),
        evidence: evidencePage(),
        drafts: evidencePage(),
        draftDetail: emptyDraftDetail(),
        manualBases: evidencePage(),
        manualReceipt: null,
        reviewReceipt: null,
        message: '',
        error: '',
        sending: false,
      });
      listeners.clear();
    },
  };
}
