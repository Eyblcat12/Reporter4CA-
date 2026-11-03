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

const page = () => ({
  items: [],
  next_after: null,
  after: null,
  history: [],
  status: 'idle',
  error: '',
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
    pending: null,
    recovery: 'unknown',
    sending: false,
    message: '',
    error: '',
  };
  let generation = 0,
    serial = { cases: 0, profiles: 0 },
    locked = false,
    expiryTimer = null;
  let clearRecoveryRequired = false;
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
              ? 'The server refused this command because its key conflicts. Keep the pending command and contact your workspace owner.'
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
      if (epoch !== generation || seq !== serial[kind]) return;
      emit({ [kind]: { ...result, after, history, status: 'ready', error: '' } });
    } catch (error) {
      if (epoch !== generation || seq !== serial[kind]) return;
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
            clearStored();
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
      emit({ context, session, pending, recovery, auth: 'ready', message, error: '' });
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
    emit({ sending: true, error: '', message: 'Sending the saved case command…' });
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
      if (epoch !== generation) return;
      clearStored();
      emit({
        selected,
        pending: null,
        message: 'Case creation confirmed. The returned case is selected.',
        sending: false,
      });
      await load('cases');
    } catch (error) {
      if (epoch !== generation) return;
      failure(error, { sending: false });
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
    select(row) {
      if (!checkExpiry() && state.auth === 'ready' && state.cases.items.includes(row))
        emit({ selected: row, message: 'Case selected.' });
    },
    async create(profile, title) {
      if (
        locked ||
        checkExpiry() ||
        state.pending ||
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
      listeners.clear();
    },
  };
}
