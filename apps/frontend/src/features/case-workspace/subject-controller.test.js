import { describe, it, expect, vi } from 'vitest';
import { createWorkspaceController } from './controller.js';
import { STORAGE_KEY, freezePending } from './protocol.js';
import { SUBJECT_STORAGE_KEY, freezeSubjectPending } from './subject-protocol.js';

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const cases = [10, 11].map((n) => ({
  case_id: id(n),
  customer_id: id(2),
  customer_name: 'Customer',
  title: `Case ${n}`,
  state: 'open',
}));
const profile = {
  grant_id: id(1),
  customer_id: id(2),
  customer_name: 'Customer',
  profile_id: 'profile',
  profile_version: 1,
  profile_digest: 'a'.repeat(64),
};
const sample = {
  sample_id: id(20),
  sha256: 'b'.repeat(64),
  size_bytes_decimal: '9223372036854775807',
  name: 'Existing',
  identity_status: 'user_asserted',
};
const sampleCommand = { sha256: 'c'.repeat(64), size_bytes: null, name: 'Sample' };
const cookie = () => `__Host-analysis_csrf=${'a'.repeat(43)}`;
const page = (kind, items = []) => ({
  contract_version: 'case-workspace-page-v1',
  kind,
  items,
  next_after: null,
});
const subjectPage = (caseId, kind, items = []) => ({
  contract_version: 'case-subject-page-v1',
  scope: { workspace_id: id(3), customer_id: id(2), case_id: caseId },
  kind,
  items,
  next_after: null,
});
function response(data, status = 200) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  let read = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: {
      cancel: vi.fn(),
      getReader: () => ({
        read: async () => (read ? { done: true } : ((read = true), { done: false, value: bytes })),
        releaseLock: vi.fn(),
        cancel: vi.fn(),
      }),
    },
  };
}
function storage() {
  const data = new Map();
  return {
    getItem: vi.fn((k) => data.get(k) ?? null),
    setItem: vi.fn((k, v) => data.set(k, v)),
    removeItem: vi.fn((k) => data.delete(k)),
    data,
  };
}
function harness(options = {}) {
  const store = storage();
  let person = id(5),
    handle = null,
    sequence = 30;
  const fetcher = vi.fn(async (path, init) => {
    if (handle) {
      const r = handle(path, init);
      if (r !== undefined) return r;
    }
    if (path === '/workspace/context')
      return response({ contract_version: 'report-workspace-ui-context-v1', workspace_id: id(3) });
    if (path === '/session')
      return response({
        principal_id: person,
        session_id: id(4),
        generation: 1,
        authenticated_until: '2030-01-01T00:00:00Z',
      });
    if (path.startsWith('/workspace/cases')) return response(page('cases', cases));
    if (path.startsWith('/workspace/case-start-profiles'))
      return response(page('profiles', [profile]));
    if (path.includes('/evidence/custody'))
      return response({
        contract_version: 'case-evidence-custody-page-v1',
        scope: { workspace_id: id(3), customer_id: id(2), case_id: path.split('/')[2] },
        items: [],
        next_after: null,
      });
    if (path.includes('/subjects/')) {
      const m = /^\/cases\/([^/]+)\/subjects\/(samples|analysis-units)/.exec(path);
      return response(subjectPage(m[1], m[2], m[2] === 'samples' ? [sample] : []));
    }
    if (path === '/session/logout') return response(null, 204);
    if (path.endsWith('/samples') && init.method === 'POST')
      return Promise.reject(Error('lost acknowledgement'));
    if (path.endsWith('/analysis-units') && init.method === 'POST')
      return response({ analysis_unit_id: id(40), ...JSON.parse(init.body) }, 201);
    throw Error(`Unexpected ${path}`);
  });
  const controller = createWorkspaceController({
    fetcher,
    storage: store,
    cookie,
    origin: 'https://workspace.test',
    randomUUID: () => id(sequence++),
    events: null,
    ...(options.now ? { now: options.now } : {}),
  });
  return {
    controller,
    store,
    fetcher,
    setPerson: (v) => {
      person = v;
    },
    handle: (v) => {
      handle = v;
    },
  };
}
async function connectAndSelect(h, index = 0) {
  await h.controller.connect();
  await h.controller.select(h.controller.getSnapshot().cases.items[index]);
}
const mutations = (h) =>
  h.fetcher.mock.calls.filter(([p, i]) => i.method === 'POST' && p.startsWith('/cases/'));

describe('subject controller integration', () => {
  it('retains a lost sample command and explicitly replays identical path, body and keys without chaining a unit', async () => {
    const h = harness();
    await connectAndSelect(h);
    await h.controller.registerSample(sampleCommand);
    const pending = h.controller.getSnapshot().subjectPending;
    expect(pending).toBeTruthy();
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBeTruthy();
    expect(mutations(h)).toHaveLength(1);
    h.handle((path, init) =>
      path.endsWith('/samples') && init.method === 'POST'
        ? response(
            { sample_id: id(21), ...JSON.parse(init.body), identity_status: 'user_asserted' },
            201,
          )
        : undefined,
    );
    await h.controller.replaySubject();
    const calls = mutations(h);
    expect(calls).toHaveLength(2);
    expect(calls[1][0]).toBe(calls[0][0]);
    expect(calls[1][1].body).toBe(calls[0][1].body);
    for (const key of ['Idempotency-Key', 'X-Request-ID'])
      expect(calls[1][1].headers[key]).toBe(calls[0][1].headers[key]);
    expect(calls.some(([p]) => p.endsWith('/analysis-units'))).toBe(false);
    expect(h.controller.getSnapshot().subjectPending).toBeNull();
  });
  it('does not expose rows for a response claiming a different scope', async () => {
    const h = harness();
    h.handle((path) =>
      path.includes('/subjects/samples')
        ? response(subjectPage(id(11), 'samples', [sample]))
        : undefined,
    );
    await connectAndSelect(h);
    expect(h.controller.getSnapshot().subjects.samples.items).toEqual([]);
    expect(h.controller.getSnapshot().subjects.samples.status).toBe('error');
  });
  it('ignores a delayed first case page after switching cases', async () => {
    const h = harness();
    await h.controller.connect();
    let resolve;
    h.handle((path) =>
      path.startsWith(`/cases/${id(10)}/subjects/samples`)
        ? new Promise((r) => {
            resolve = r;
          })
        : undefined,
    );
    const first = h.controller.select(h.controller.getSnapshot().cases.items[0]);
    await h.controller.select(h.controller.getSnapshot().cases.items[1]);
    resolve(response(subjectPage(id(10), 'samples', [{ ...sample, name: 'Old private case' }])));
    await first;
    const state = h.controller.getSnapshot();
    expect(state.selected.case_id).toBe(id(11));
    expect(state.subjects.samples.items.some((s) => s.name === 'Old private case')).toBe(false);
  });
  it('keeps a pending command across case switches, replays the original case and restores only the same human', async () => {
    const h = harness();
    await connectAndSelect(h);
    await h.controller.registerSample(sampleCommand);
    const saved = h.store.getItem(SUBJECT_STORAGE_KEY);
    await h.controller.select(h.controller.getSnapshot().cases.items[1]);
    expect(h.controller.getSnapshot().subjectPending.case_id).toBe(id(10));
    await h.controller.replaySubject();
    expect(mutations(h).at(-1)[0]).toBe(`/cases/${id(10)}/samples`);
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBe(saved);
    await h.controller.connect();
    expect(h.controller.getSnapshot().subjectPending).toBeTruthy();
    h.setPerson(id(6));
    await h.controller.connect();
    expect(h.controller.getSnapshot().subjectPending).toBeNull();
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBeNull();
  });
  it('blocks case creation while subject recovery is pending and preserves both independent keys', async () => {
    const h = harness();
    await connectAndSelect(h);
    await h.controller.registerSample(sampleCommand);
    const pending = h.store.getItem(SUBJECT_STORAGE_KEY);
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Case title');
    expect(
      h.fetcher.mock.calls.filter(([p, i]) => p === '/cases' && i.method === 'POST'),
    ).toHaveLength(0);
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBe(pending);
    expect(h.store.getItem(STORAGE_KEY)).toBeNull();
  });
  it('retains discard intent after removal failure and clears on recheck before restoring', async () => {
    const h = harness();
    await connectAndSelect(h);
    await h.controller.registerSample(sampleCommand);
    const remove = h.store.removeItem.getMockImplementation();
    h.store.removeItem.mockImplementationOnce((k) => {
      if (k === SUBJECT_STORAGE_KEY) throw Error('blocked');
      return remove(k);
    });
    await h.controller.discardSubject();
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBeTruthy();
    await h.controller.recheckSubjectStorage();
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBeNull();
    expect(h.controller.getSnapshot().subjectPending).toBeNull();
  });
  it('clears both recovery keys on logout and retries failed subject removal before reconnect', async () => {
    const h = harness();
    await connectAndSelect(h);
    await h.controller.registerSample(sampleCommand);
    const remove = h.store.removeItem.getMockImplementation();
    let fail = true;
    h.store.removeItem.mockImplementation((k) => {
      if (k === SUBJECT_STORAGE_KEY && fail) {
        fail = false;
        throw Error('blocked');
      }
      return remove(k);
    });
    await h.controller.logout();
    expect(h.controller.getSnapshot().subjectPending).toBeNull();
    await h.controller.connect();
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBeNull();
    expect(h.store.getItem(STORAGE_KEY)).toBeNull();
    expect(h.controller.getSnapshot().subjectPending).toBeNull();
  });
});
describe('subject authorization and pagination', () => {
  it('blocks subject mutations while a case creation command is uncertain', async () => {
    const h = harness();
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Uncertain case');
    expect(h.store.getItem(STORAGE_KEY)).toBeTruthy();
    await h.controller.select(h.controller.getSnapshot().cases.items[0]);
    await h.controller.registerSample(sampleCommand);
    expect(mutations(h)).toHaveLength(0);
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBeNull();
  });
  it('clears protected subjects on 401 and retains the same human pending command', async () => {
    const h = harness();
    await connectAndSelect(h);
    await h.controller.registerSample(sampleCommand);
    expect(h.controller.getSnapshot().subjectPending).toBeTruthy();
    h.handle((path) => (path.includes('/subjects/samples') ? response({}, 401) : undefined));
    await h.controller.refreshSubjects('samples');
    const state = h.controller.getSnapshot();
    expect(state.auth).toBe('expired');
    expect(state.subjects.samples.items).toEqual([]);
    expect(state.subjects.units.items).toEqual([]);
    expect(state.subjects.selectedSample).toBeNull();
    expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBeTruthy();
  });
  it('uses each page cursor and history without crossing subject kinds', async () => {
    const h = harness();
    h.handle((path) => {
      const m = /^\/cases\/([^/]+)\/subjects\/(samples|analysis-units)/.exec(path);
      if (!m) return undefined;
      if (m[2] === 'analysis-units') return response(subjectPage(m[1], m[2], []));
      return response(
        path.includes('&after=')
          ? subjectPage(m[1], m[2], [])
          : { ...subjectPage(m[1], m[2], [sample]), next_after: sample.sample_id },
      );
    });
    await connectAndSelect(h);
    await h.controller.nextSubjects('samples');
    expect(h.controller.getSnapshot().subjects.samples.items).toEqual([]);
    expect(h.controller.getSnapshot().subjects.units.items).toEqual([]);
    await h.controller.previousSubjects('samples');
    expect(h.controller.getSnapshot().subjects.samples.items).toEqual([sample]);
  });
});
describe('explicit subject actions', () => {
  it('sends one sample for concurrent clicks and selects the confirmed asserted receipt', async () => {
    const h = harness();
    await connectAndSelect(h);
    let finish;
    h.handle((path, init) =>
      path.endsWith('/samples') && init.method === 'POST'
        ? new Promise((r) => {
            finish = () =>
              r(
                response(
                  { sample_id: id(21), ...JSON.parse(init.body), identity_status: 'user_asserted' },
                  201,
                ),
              );
          })
        : undefined,
    );
    const first = h.controller.registerSample(sampleCommand);
    const second = h.controller.registerSample(sampleCommand);
    expect(mutations(h)).toHaveLength(1);
    finish();
    await Promise.all([first, second]);
    expect(h.controller.getSnapshot().subjects.selectedSample).toMatchObject({
      sample_id: id(21),
      identity_status: 'user_asserted',
      size_bytes_decimal: null,
    });
    expect(h.controller.getSnapshot().subjectPending).toBeNull();
  });
  it('requires explicit sample selection and then creates one linked unit without inventing sample metadata', async () => {
    const h = harness();
    await connectAndSelect(h);
    const cmd = { subject_kind: 'sample', primary_sample_id: sample.sample_id };
    await h.controller.createUnit(cmd);
    expect(mutations(h)).toHaveLength(0);
    h.controller.selectSample(h.controller.getSnapshot().subjects.samples.items[0]);
    await h.controller.createUnit(cmd);
    expect(mutations(h)).toHaveLength(1);
    expect(h.controller.getSnapshot().subjects.selectedUnit).toEqual({
      analysis_unit_id: id(40),
      ...cmd,
      receipt_confirmed: true,
    });
  });
  it('hides subject rows at the session deadline without another request', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2029-12-31T23:59:59Z'));
    try {
      const h = harness();
      await connectAndSelect(h);
      expect(h.controller.getSnapshot().subjects.samples.items).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      const state = h.controller.getSnapshot();
      expect(state.auth).toBe('expired');
      expect(state.subjects.samples.items).toEqual([]);
      expect(state.subjects.selectedSample).toBeNull();
      h.controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

function caseReceipt(init) {
  const body = JSON.parse(init.body);
  return response(
    {
      contract_version: 'case-bootstrap-receipt-v1',
      workspace_id: id(3),
      customer_id: body.customer_id,
      case_id: id(44),
      origin_id: id(45),
      creator_principal_id: id(5),
      grant_id: profile.grant_id,
      profile_id: body.profile_id,
      profile_version: body.profile_version,
      profile_digest: body.profile_digest,
      revision: 1,
      sources: [{ slot: 's', policy_id: 'p', controls_id: 'c' }],
    },
    201,
  );
}
describe('case and subject cleanup and deadlines', () => {
  it.each([[STORAGE_KEY], [SUBJECT_STORAGE_KEY], [STORAGE_KEY, SUBJECT_STORAGE_KEY]])(
    'does not restore recovery after logout if removal silently fails for %s',
    async (...blocked) => {
      const h = harness();
      const auth = { origin: 'https://workspace.test', workspace_id: id(3), principal_id: id(5) };
      const ids = vi.fn().mockReturnValueOnce(id(60)).mockReturnValueOnce(id(61));
      const savedCase = freezePending(auth, profile, 'Pending case', ids);
      const savedSubject = freezeSubjectPending(
        { ...auth, case_id: id(10) },
        'sample',
        sampleCommand,
        vi.fn().mockReturnValueOnce(id(62)).mockReturnValueOnce(id(63)),
      );
      h.store.data.set(STORAGE_KEY, JSON.stringify(savedCase));
      h.store.data.set(SUBJECT_STORAGE_KEY, JSON.stringify(savedSubject));
      await h.controller.connect();
      const remove = h.store.removeItem.getMockImplementation();
      let failures = true;
      h.store.removeItem.mockImplementation((key) =>
        failures && blocked.includes(key) ? undefined : remove(key),
      );
      await h.controller.logout();
      await h.controller.connect();
      let state = h.controller.getSnapshot();
      expect(state.pending).toBeNull();
      expect(state.subjectPending).toBeNull();
      expect(state.recovery).toBe('unavailable');
      expect(state.subjectRecovery).toBe('unavailable');
      await h.controller.create(state.profiles.items[0], 'Must not send');
      expect(
        h.fetcher.mock.calls.filter(([p, i]) => p === '/cases' && i.method === 'POST'),
      ).toHaveLength(0);
      failures = false;
      await h.controller.connect();
      state = h.controller.getSnapshot();
      expect(state.pending).toBeNull();
      expect(state.subjectPending).toBeNull();
      expect(h.store.getItem(STORAGE_KEY)).toBeNull();
      expect(h.store.getItem(SUBJECT_STORAGE_KEY)).toBeNull();
    },
  );
  it('does not expose a case receipt arriving after the session deadline without timer firing', async () => {
    let now = Date.parse('2029-12-31T23:59:59Z');
    const h = harness({ now: () => now });
    await h.controller.connect();
    let finish;
    h.handle((p, i) =>
      p === '/cases' && i.method === 'POST'
        ? new Promise((r) => {
            finish = () => r(caseReceipt(i));
          })
        : undefined,
    );
    const pending = h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Private');
    now += 1000;
    finish();
    await pending;
    const state = h.controller.getSnapshot();
    expect(state.auth).toBe('expired');
    expect(state.selected).toBeNull();
    expect(state.cases.items).toEqual([]);
    expect(state.profiles.items).toEqual([]);
    expect(state.pending).toBeTruthy();
    expect(h.store.getItem(STORAGE_KEY)).toBeTruthy();
    h.controller.dispose();
  });
  it.each(['cases', 'profiles'])(
    'does not show a delayed %s page after session deadline',
    async (kind) => {
      let now = Date.parse('2029-12-31T23:59:59Z');
      const h = harness({ now: () => now });
      await h.controller.connect();
      let finish;
      const prefix = kind === 'cases' ? '/workspace/cases' : '/workspace/case-start-profiles';
      h.handle((p) =>
        p.startsWith(prefix)
          ? new Promise((r) => {
              finish = () => r(response(page(kind, kind === 'cases' ? cases : [profile])));
            })
          : undefined,
      );
      const loading = h.controller.refresh(kind);
      now += 1000;
      finish();
      await loading;
      const state = h.controller.getSnapshot();
      expect(state.auth).toBe('expired');
      expect(state.cases.items).toEqual([]);
      expect(state.profiles.items).toEqual([]);
      h.controller.dispose();
    },
  );
  it('clears private status messages on a case mutation 401', async () => {
    const h = harness();
    await h.controller.connect();
    h.handle((p, i) => (p === '/cases' && i.method === 'POST' ? response({}, 401) : undefined));
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Private');
    expect(h.controller.getSnapshot().auth).toBe('expired');
    expect(h.controller.getSnapshot().message).toBe('');
    expect(h.store.getItem(STORAGE_KEY)).toBeTruthy();
  });
  it('does not confirm a case or accept another mutation when recovery removal silently fails', async () => {
    const h = harness();
    await h.controller.connect();
    h.handle((p, i) => (p === '/cases' && i.method === 'POST' ? caseReceipt(i) : undefined));
    const remove = h.store.removeItem.getMockImplementation();
    h.store.removeItem.mockImplementation((k) => (k === STORAGE_KEY ? undefined : remove(k)));
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Case title');
    const state = h.controller.getSnapshot();
    expect(state.pending).toBeTruthy();
    expect(state.selected).toBeNull();
    expect(state.message).not.toMatch(/creation confirmed/i);
    expect(h.store.getItem(STORAGE_KEY)).toBeTruthy();
    await h.controller.create(state.profiles.items[0], 'Second');
    expect(
      h.fetcher.mock.calls.filter(([p, i]) => p === '/cases' && i.method === 'POST'),
    ).toHaveLength(1);
  });
});
describe('in-flight lock and delayed failures', () => {
  it('keeps case creation marked as sending until all post-receipt refreshes finish', async () => {
    const h = harness();
    await h.controller.connect();
    const waits = [];
    h.handle((path, init) => {
      if (path === '/cases' && init.method === 'POST') return caseReceipt(init);
      if (
        path.startsWith('/workspace/cases') ||
        path.includes('/subjects/') ||
        path.includes('/evidence/custody')
      )
        return new Promise((resolve) => waits.push({ path, resolve }));
      return undefined;
    });
    const creation = h.controller.create(h.controller.getSnapshot().profiles.items[0], 'New case');
    await vi.waitFor(() => expect(waits).toHaveLength(4));
    expect(h.controller.getSnapshot().sending).toBe(true);
    for (const entry of waits) {
      if (entry.path.startsWith('/workspace/cases')) entry.resolve(response(page('cases', cases)));
      else if (entry.path.includes('/evidence/custody'))
        entry.resolve(
          response({
            contract_version: 'case-evidence-custody-page-v1',
            scope: { workspace_id: id(3), customer_id: id(2), case_id: id(44) },
            items: [],
            next_after: null,
          }),
        );
      else {
        const kind = entry.path.includes('/subjects/samples') ? 'samples' : 'analysis-units';
        entry.resolve(response(subjectPage(id(44), kind, [])));
      }
    }
    await creation;
    expect(h.controller.getSnapshot().sending).toBe(false);
    h.handle(null);
    await h.controller.select(h.controller.getSnapshot().cases.items[0]);
    expect(h.controller.getSnapshot().selected.case_id).toBe(id(10));
  });
  it.each(['subject-read', 'subject-post', 'case-post'])(
    'expires and clears protected data when delayed %s fails after the deadline',
    async (operation) => {
      let now = Date.parse('2029-12-31T23:59:59Z');
      const h = harness({ now: () => now });
      await connectAndSelect(h);
      let reject;
      h.handle((path, init) => {
        const matches =
          operation === 'subject-read'
            ? path.includes('/subjects/samples')
            : operation === 'subject-post'
              ? path.endsWith('/samples') && init.method === 'POST'
              : path === '/cases' && init.method === 'POST';
        return matches
          ? new Promise((_, r) => {
              reject = r;
            })
          : undefined;
      });
      const attempt =
        operation === 'subject-read'
          ? h.controller.refreshSubjects('samples')
          : operation === 'subject-post'
            ? h.controller.registerSample(sampleCommand)
            : h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Late case');
      now += 1000;
      reject(Error('late network failure'));
      await attempt;
      const state = h.controller.getSnapshot();
      expect(state.auth).toBe('expired');
      expect(state.message).toBe('');
      expect(state.selected).toBeNull();
      expect(state.cases.items).toEqual([]);
      expect(state.profiles.items).toEqual([]);
      expect(state.subjects.samples.items).toEqual([]);
      h.controller.dispose();
    },
  );
});
