import { describe, it, expect, vi } from 'vitest';
import { createWorkspaceController } from './controller.js';
import { STORAGE_KEY } from './protocol.js';
import { SUBJECT_STORAGE_KEY } from './subject-protocol.js';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const cases = [10, 11].map((n) => ({
  case_id: id(n),
  customer_id: id(2),
  customer_name: 'Customer',
  title: `Case ${n}`,
  state: 'open',
}));
const item = (n) => ({
  evidence_id: id(n),
  capture_id: id(90),
  artifact_sha256: 'a'.repeat(64),
  envelope_digest: 'b'.repeat(64),
  artifact_size_bytes_decimal: '9223372036854775807',
  media_type: 'application/json',
  source_type: 'manual_import',
  source_name: `Evidence ${n}`,
  manual_origin: 'analyst_file',
  subject_sha256: null,
  recorded_availability: 'available',
  custody_revision_decimal: '1',
  deletion_epoch_decimal: '0',
  expires_at: null,
});
const page = (caseId, items = [item(30)], next_after = null) => ({
  contract_version: 'case-evidence-custody-page-v1',
  scope: { workspace_id: id(3), customer_id: id(2), case_id: caseId },
  items,
  next_after,
});
const response = (data, status = 200) => {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  let done = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: {
      cancel: vi.fn(),
      getReader: () => ({
        read: async () => (done ? { done: true } : ((done = true), { done: false, value: bytes })),
        releaseLock: vi.fn(),
        cancel: vi.fn(),
      }),
    },
  };
};
function harness(options = {}) {
  const data = new Map(),
    storage = {
      getItem: vi.fn((k) => data.get(k) ?? null),
      setItem: vi.fn((k, v) => data.set(k, v)),
      removeItem: vi.fn((k) => data.delete(k)),
    };
  let person = id(5),
    handler = null;
  const fetcher = vi.fn(async (path, init) => {
    if (handler) {
      const result = handler(path, init);
      if (result !== undefined) return result;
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
    if (path.startsWith('/workspace/cases'))
      return response({
        contract_version: 'case-workspace-page-v1',
        kind: 'cases',
        items: cases,
        next_after: null,
      });
    if (path.startsWith('/workspace/case-start-profiles'))
      return response({
        contract_version: 'case-workspace-page-v1',
        kind: 'profiles',
        items: [],
        next_after: null,
      });
    if (path.includes('/subjects/')) {
      const m = /\/cases\/([^/]+)\/subjects\/(samples|analysis-units)/.exec(path);
      return response({
        contract_version: 'case-subject-page-v1',
        scope: { workspace_id: id(3), customer_id: id(2), case_id: m[1] },
        kind: m[2],
        items: [],
        next_after: null,
      });
    }
    if (path.includes('/evidence/custody')) return response(page(path.split('/')[2]));
    if (path === '/session/logout') return response(null, 204);
    throw Error(path);
  });
  const controller = createWorkspaceController({
    fetcher,
    storage,
    cookie: () => `__Host-analysis_csrf=${'a'.repeat(43)}`,
    origin: 'https://workspace.test',
    events: null,
    ...(options.now ? { now: options.now } : {}),
  });
  return {
    controller,
    storage,
    data,
    fetcher,
    handle: (f) => {
      handler = f;
    },
    setPerson: (p) => {
      person = p;
    },
  };
}
async function selected(h, index = 0) {
  await h.controller.connect();
  await h.controller.select(h.controller.getSnapshot().cases.items[index]);
}
describe('case evidence controller', () => {
  it('ignores a delayed case A page after selecting case B', async () => {
    const h = harness();
    await h.controller.connect();
    let finish;
    h.handle((p) =>
      p.startsWith(`/cases/${id(10)}/evidence/custody`)
        ? new Promise((r) => {
            finish = r;
          })
        : undefined,
    );
    const first = h.controller.select(h.controller.getSnapshot().cases.items[0]);
    await h.controller.select(h.controller.getSnapshot().cases.items[1]);
    finish(response(page(id(10), [{ ...item(30), source_name: 'Private A' }])));
    await first;
    expect(h.controller.getSnapshot().selected.case_id).toBe(id(11));
    expect(h.controller.getSnapshot().evidence.items[0].source_name).toBe('Evidence 30');
  });
  it('keeps newer refresh when older response resolves later', async () => {
    const h = harness();
    await selected(h);
    let finish;
    let first = true;
    h.handle((p) => {
      if (!p.includes('/evidence/custody')) return undefined;
      if (first) {
        first = false;
        return new Promise((r) => {
          finish = r;
        });
      }
      return response(page(id(10), [item(31)]));
    });
    const old = h.controller.refreshEvidence();
    await h.controller.refreshEvidence();
    finish(response(page(id(10), [item(30)])));
    await old;
    expect(h.controller.getSnapshot().evidence.items[0].evidence_id).toBe(id(31));
  });
  it('clears selected and old rows on denied refresh and rejects forged row selection', async () => {
    const h = harness();
    await selected(h);
    h.controller.selectEvidence({ ...h.controller.getSnapshot().evidence.items[0] });
    expect(h.controller.getSnapshot().evidence.selected).toBeNull();
    h.controller.selectEvidence(h.controller.getSnapshot().evidence.items[0]);
    expect(h.controller.getSnapshot().evidence.selected).toBeTruthy();
    h.handle((p) => (p.includes('/evidence/custody') ? response({}, 403) : undefined));
    await h.controller.refreshEvidence();
    expect(h.controller.getSnapshot().evidence.selected).toBeNull();
    expect(h.controller.getSnapshot().evidence.items).toEqual([]);
    expect(h.controller.getSnapshot().evidence.status).toBe('error');
  });
  it.each(['success', 'error', '401'])(
    'clears protected evidence on delayed %s at expiry or 401',
    async (mode) => {
      let now = Date.parse('2029-12-31T23:59:59Z');
      const h = harness({ now: () => now });
      await selected(h);
      let finish;
      h.handle((p) =>
        p.includes('/evidence/custody')
          ? new Promise((r) => {
              finish = r;
            })
          : undefined,
      );
      const pending = h.controller.refreshEvidence();
      if (mode !== '401') now += 1000;
      finish(
        mode === 'success' ? response(page(id(10))) : response({}, mode === '401' ? 401 : 503),
      );
      await pending;
      const s = h.controller.getSnapshot();
      expect(s.auth).toBe('expired');
      expect(s.evidence.items).toEqual([]);
      expect(s.evidence.selected).toBeNull();
      expect(s.selected).toBeNull();
      h.controller.dispose();
    },
  );
  it('clears rows on identity reconnect, logout and dispose even when an old read returns', async () => {
    for (const action of ['person', 'logout', 'dispose']) {
      const h = harness();
      await selected(h);
      let finish;
      h.handle((p) =>
        p.includes('/evidence/custody')
          ? new Promise((r) => {
              finish = r;
            })
          : undefined,
      );
      const pending = h.controller.refreshEvidence();
      if (action === 'person') {
        h.setPerson(id(6));
        await h.controller.connect();
      } else if (action === 'logout') await h.controller.logout();
      else h.controller.dispose();
      finish(response(page(id(10))));
      await pending;
      expect(h.controller.getSnapshot().evidence.items).toEqual([]);
      expect(h.controller.getSnapshot().evidence.selected).toBeNull();
    }
  });
  it('pages forward and back and rejects a row at or before the cursor', async () => {
    const h = harness();
    h.handle((p) => {
      if (!p.includes('/evidence/custody')) return undefined;
      return response(
        p.includes('&after=') ? page(id(10), [item(31)]) : page(id(10), [item(30)], id(30)),
      );
    });
    await selected(h);
    await h.controller.nextEvidence();
    expect(h.controller.getSnapshot().evidence.items[0].evidence_id).toBe(id(31));
    await h.controller.previousEvidence();
    expect(h.controller.getSnapshot().evidence.items[0].evidence_id).toBe(id(30));
    h.handle((p) =>
      p.includes('/evidence/custody') ? response(page(id(10), [item(30)])) : undefined,
    );
    await h.controller.nextEvidence();
    expect(h.controller.getSnapshot().evidence.status).toBe('error');
    expect(h.controller.getSnapshot().evidence.items).toEqual([]);
  });
  it('read and selection actions issue no POST or recovery-storage writes', async () => {
    const h = harness();
    await selected(h);
    h.storage.setItem.mockClear();
    h.storage.removeItem.mockClear();
    h.controller.selectEvidence(h.controller.getSnapshot().evidence.items[0]);
    await h.controller.refreshEvidence();
    expect(h.fetcher.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(0);
    expect(h.storage.setItem).not.toHaveBeenCalled();
    expect(h.storage.removeItem).not.toHaveBeenCalled();
    expect(h.storage.getItem(STORAGE_KEY)).toBeNull();
    expect(h.storage.getItem(SUBJECT_STORAGE_KEY)).toBeNull();
  });
});
describe('evidence navigation boundaries', () => {
  it('loads custody on case selection and does not restore selected evidence after reconnect', async () => {
    const h = harness();
    await h.controller.connect();
    expect(h.fetcher.mock.calls.some(([p]) => p.includes('/evidence/custody'))).toBe(false);
    await h.controller.select(h.controller.getSnapshot().cases.items[0]);
    expect(
      h.fetcher.mock.calls.some(([p]) => p.startsWith(`/cases/${id(10)}/evidence/custody?`)),
    ).toBe(true);
    h.controller.selectEvidence(h.controller.getSnapshot().evidence.items[0]);
    expect(h.controller.getSnapshot().evidence.selected).toBeTruthy();
    await h.controller.connect();
    expect(h.controller.getSnapshot().selected).toBeNull();
    expect(h.controller.getSnapshot().evidence.selected).toBeNull();
    expect(h.controller.getSnapshot().evidence.items).toEqual([]);
  });
  it('bounds cursor history to 1000 while preserving forward and most recent previous navigation', async () => {
    const h = harness();
    h.handle((p) => {
      if (!p.includes('/evidence/custody')) return undefined;
      const match = /[?&]after=([^&]+)/.exec(p),
        cursor = match ? Number(match[1].slice(-12)) : 0,
        next = cursor + 1;
      return response(page(id(10), [item(next)], id(next)));
    });
    await selected(h);
    for (let i = 0; i < 1001; i++) await h.controller.nextEvidence();
    let state = h.controller.getSnapshot().evidence;
    expect(state.history).toHaveLength(1000);
    expect(state.after).toBe(id(1001));
    expect(state.items[0].evidence_id).toBe(id(1002));
    await h.controller.previousEvidence();
    state = h.controller.getSnapshot().evidence;
    expect(state.after).toBe(id(1000));
    expect(state.items[0].evidence_id).toBe(id(1001));
    expect(state.history).toHaveLength(999);
    await h.controller.nextEvidence();
    state = h.controller.getSnapshot().evidence;
    expect(state.after).toBe(id(1001));
    expect(state.items[0].evidence_id).toBe(id(1002));
    expect(state.history).toHaveLength(1000);
  });
});
