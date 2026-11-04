import {
  STORAGE_KEY,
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

const page = () => ({
  items: [],
  next_after: null,
  after: null,
  history: [],
  status: 'idle',
  error: '',
});
const evidencePage = () => ({ ...page(), selected: null });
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
    subjectPending: null,
    subjectRecovery: 'unknown',
    pending: null,
    recovery: 'unknown',
    sending: false,
    message: '',
    error: '',
  };
  let generation = 0,
    serial = { cases: 0, profiles: 0, samples: 0, units: 0, evidence: 0 },
    caseGeneration = 0,
    locked = false,
    expiryTimer = null;
  let clearRecoveryRequired = false,
    subjectDiscardRequired = false;
  const emit = (patch) => {
    state = { ...state, ...patch };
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
    if (storage.getItem(STORAGE_KEY) !== null || storage.getItem(SUBJECT_STORAGE_KEY) !== null)
      throw new Error('Recovery storage could not be cleared.');
  }
  function resetSubjects() {
    caseGeneration++;
    serial.samples++;
    serial.units++;
    serial.evidence++;
    return emptySubjects();
  }
  function expired() {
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
        if (epoch === generation && !checkExpiry()) armExpiry();
      },
      Math.min(2147483647, Math.max(0, Date.parse(state.session.authenticated_until) - now())),
    );
    expiryTimer?.unref?.();
  }
  events?.addEventListener?.('focus', checkExpiry);
  events?.document?.addEventListener?.('visibilitychange', checkExpiry);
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
  async function sendSubject(pending) {
    if (
      locked ||
      checkExpiry() ||
      state.auth !== 'ready' ||
      state.subjectRecovery !== 'ready' ||
      subjectDiscardRequired ||
      clearRecoveryRequired
    )
      return;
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
      state.recovery !== 'ready' ||
      state.subjectRecovery !== 'ready'
    )
      return;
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
      sending: false,
      message: '',
      error: '',
    });
    try {
      const context = parseContext(await api('/workspace/context'));
      if (epoch !== generation) return;
      const session = parseSession(await api('/session'));
      if (epoch !== generation) return;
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
      emit({
        context,
        session,
        pending,
        recovery,
        ...recovered,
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
    if (locked || checkExpiry() || state.auth !== 'ready' || state.recovery !== 'ready') return;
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
        pending: null,
        message: 'Case creation confirmed. The returned case is selected.',
      });
      await Promise.all([
        load('cases'),
        loadSubjects('samples'),
        loadSubjects('analysis-units'),
        loadEvidence(),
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
        message: 'Case selected.',
        error: '',
      });
      await Promise.all([loadSubjects('samples'), loadSubjects('analysis-units'), loadEvidence()]);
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
        state.subjectRecovery !== 'ready' ||
        state.recovery !== 'ready' ||
        state.auth !== 'ready' ||
        !state.profiles.items.includes(profile)
      )
        return;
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
        subjectPending: null,
        subjectRecovery: 'unknown',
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
      stopExpiry();
      events?.removeEventListener?.('focus', checkExpiry);
      events?.document?.removeEventListener?.('visibilitychange', checkExpiry);
      generation++;
      emit({
        auth: 'disposed',
        session: null,
        cases: page(),
        profiles: page(),
        selected: null,
        subjects: resetSubjects(),
        evidence: evidencePage(),
        message: '',
        error: '',
        sending: false,
      });
      listeners.clear();
    },
  };
}
