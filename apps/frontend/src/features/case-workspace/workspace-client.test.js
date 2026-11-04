import { describe, it, expect, vi } from 'vitest';
import {
  strictJSON,
  closed,
  makeAPI,
  authorizationURL,
  STORAGE_KEY,
  uuid,
  parsePage,
} from './protocol.js';
import { createWorkspaceController } from './controller.js';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const profile = {
  grant_id: id(1),
  customer_id: id(2),
  customer_name: 'Customer',
  profile_id: 'profile',
  profile_version: 1,
  profile_digest: 'a'.repeat(64),
};
const row = {
  case_id: id(10),
  customer_id: id(2),
  customer_name: 'Customer',
  title: 'Case',
  state: 'open',
};
const page = (kind, items = []) => ({
  contract_version: 'case-workspace-page-v1',
  kind,
  items,
  next_after: null,
});
const cookie = () => `__Host-analysis_csrf=${'a'.repeat(43)}`;
function response(data, status = 200, chunks) {
  const parts = chunks || [new TextEncoder().encode(JSON.stringify(data))];
  let i = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: {
      cancel: vi.fn(),
      getReader: () => ({
        read: async () => (i < parts.length ? { done: false, value: parts[i++] } : { done: true }),
        cancel: vi.fn(),
        releaseLock: vi.fn(),
      }),
    },
  };
}
function storage() {
  const values = new Map();
  return {
    getItem: vi.fn((key) => values.get(key) ?? null),
    setItem: vi.fn((key, value) => {
      values.set(key, value);
    }),
    removeItem: vi.fn((key) => {
      values.delete(key);
    }),
  };
}
function harness(options = {}) {
  let person = id(5),
    post = options.post || (() => Promise.reject(Error('lost')));
  const store = options.storage || storage();
  const fetcher = vi.fn(async (path, init) => {
    if (path === '/workspace/context')
      return response({ contract_version: 'report-workspace-ui-context-v1', workspace_id: id(3) });
    if (path === '/session')
      return response({
        principal_id: person,
        session_id: id(4),
        generation: 1,
        authenticated_until: '2030-01-01T00:00:00Z',
      });
    if (path.startsWith('/workspace/case-start-profiles'))
      return response(page('profiles', [profile]));
    if (path.startsWith('/workspace/cases')) return response(page('cases', [row]));
    if (path === '/cases') return post(path, init);
    if (path === '/session/logout') return response(null, 204);
    throw Error(path);
  });
  const controller = createWorkspaceController({
    fetcher,
    storage: store,
    cookie,
    origin: 'https://workspace.test',
    randomUUID: vi.fn().mockReturnValueOnce(id(6)).mockReturnValueOnce(id(7)),
  });
  return {
    controller,
    fetcher,
    store,
    setPerson: (p) => {
      person = p;
    },
    setPost: (p) => {
      post = p;
    },
  };
}
describe('workspace protocol', () => {
  it('rejects duplicate decoded keys, depth, byte overflow, nonfinite numbers and extra fields', () => {
    expect(() => strictJSON('{"a":1,"\\u0061":2}', 100)).toThrow();
    expect(() => strictJSON('['.repeat(22) + '0' + ']'.repeat(22), 100)).toThrow();
    expect(() => strictJSON('"é"', 3)).toThrow();
    expect(() => strictJSON('1e999', 100)).toThrow();
    expect(() => closed({ a: 1, extra: 2 }, ['a'])).toThrow();
  });
  it('cancels HTTP errors and limits streamed bodies', async () => {
    const missing = response({}, 404),
      unauthorized = response({}, 401);
    const request = makeAPI(
      vi
        .fn()
        .mockResolvedValueOnce(missing)
        .mockResolvedValueOnce(unauthorized)
        .mockResolvedValueOnce(response({}, 200, [new Uint8Array(5), new Uint8Array(5)])),
      cookie,
    );
    await expect(request('/missing')).rejects.toMatchObject({ status: 404 });
    await expect(request('/session')).rejects.toMatchObject({ status: 401 });
    expect(missing.body.cancel).toHaveBeenCalled();
    expect(unauthorized.body.cancel).toHaveBeenCalled();
    await expect(request('/large', { limit: 9 })).rejects.toThrow();
  });
  it('uses same-origin credentials and CSRF without bearer authorization', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ ok: true }));
    await makeAPI(fetcher, cookie)('/cases', { method: 'POST', body: '{}' });
    const [, init] = fetcher.mock.calls[0];
    expect(init.credentials).toBe('same-origin');
    expect(init.headers['X-CSRF-Token']).toBe('a'.repeat(43));
    expect(Object.keys(init.headers).some((k) => k.toLowerCase() === 'authorization')).toBe(false);
    expect(init.redirect).toBe('error');
  });
  it('accepts only safe HTTPS authorization URLs', () => {
    expect(authorizationURL({ authorization_url: 'https://login.example/authorize?state=x' })).toBe(
      'https://login.example/authorize?state=x',
    );
    for (const url of [
      'javascript:alert(1)',
      'http://example.com/',
      'https://user:pass@example.com/',
      'https://example.com/#fragment',
      'https://example.com/\\evil',
    ])
      expect(() => authorizationURL({ authorization_url: url })).toThrow();
  });
});
describe('controller recovery', () => {
  it('does not POST if recovery storage is blocked', async () => {
    const store = storage();
    store.setItem.mockImplementation(() => {
      throw Error('blocked');
    });
    const h = harness({ storage: store });
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Title');
    expect(h.fetcher.mock.calls.filter(([path]) => path === '/cases')).toHaveLength(0);
    expect(h.controller.getSnapshot().error).toMatch(/not sent/i);
  });
  it('sends once on double click and replays identical frozen bytes and keys only explicitly', async () => {
    let reject;
    const h = harness({
      post: () =>
        new Promise((_, r) => {
          reject = r;
        }),
    });
    await h.controller.connect();
    const first = h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Title'),
      second = h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Title');
    expect(h.fetcher.mock.calls.filter(([p]) => p === '/cases')).toHaveLength(1);
    reject(Error('lost'));
    await Promise.all([first, second]);
    expect(h.controller.getSnapshot().pending).toBeTruthy();
    expect(h.fetcher.mock.calls.filter(([p]) => p === '/cases')).toHaveLength(1);
    h.setPost(() => Promise.reject(Error('lost again')));
    await h.controller.replay();
    const calls = h.fetcher.mock.calls.filter(([p]) => p === '/cases');
    expect(calls).toHaveLength(2);
    expect(calls[1][1].body).toBe(calls[0][1].body);
    expect(calls[1][1].headers['Idempotency-Key']).toBe(calls[0][1].headers['Idempotency-Key']);
    expect(calls[1][1].headers['X-Request-ID']).toBe(calls[0][1].headers['X-Request-ID']);
  });
  it('clears rows on 401, restores pending for same human, clears it for another', async () => {
    const h = harness({ post: () => Promise.resolve(response({}, 401)) });
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Title');
    expect(h.controller.getSnapshot().auth).toBe('expired');
    expect(h.controller.getSnapshot().cases.items).toEqual([]);
    expect(h.controller.getSnapshot().profiles.items).toEqual([]);
    expect(h.store.getItem(STORAGE_KEY)).toBeTruthy();
    await h.controller.connect();
    expect(h.controller.getSnapshot().pending).toBeTruthy();
    h.setPerson(id(9));
    await h.controller.connect();
    expect(h.controller.getSnapshot().pending).toBeNull();
    expect(h.store.getItem(STORAGE_KEY)).toBeNull();
  });
  it('clears stored recovery on logout', async () => {
    const h = harness();
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Title');
    await h.controller.logout();
    expect(h.store.getItem(STORAGE_KEY)).toBeNull();
    expect(h.controller.getSnapshot().pending).toBeNull();
  });
});

describe('controller regression cases', () => {
  it('retains the saved command on a 503 and does not retry automatically', async () => {
    const h = harness({ post: () => Promise.resolve(response({}, 503)) });
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Title');
    expect(h.controller.getSnapshot().pending).toBeTruthy();
    expect(h.store.getItem(STORAGE_KEY)).toBeTruthy();
    expect(h.fetcher.mock.calls.filter(([p]) => p === '/cases')).toHaveLength(1);
  });
  it('blocks creation when recovery storage cannot be read on connect', async () => {
    const store = storage();
    store.getItem.mockImplementation(() => {
      throw Error('temporarily blocked');
    });
    const h = harness({ storage: store });
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'New title');
    expect(store.setItem).not.toHaveBeenCalled();
    expect(h.fetcher.mock.calls.filter(([p]) => p === '/cases')).toHaveLength(0);
  });
  it('does not reconnect while logout is pending', async () => {
    const h = harness();
    await h.controller.connect();
    const original = h.fetcher.getMockImplementation();
    let finish;
    h.fetcher.mockImplementation((p, i) =>
      p === '/session/logout'
        ? new Promise((r) => {
            finish = r;
          })
        : original(p, i),
    );
    const out = h.controller.logout();
    await h.controller.connect();
    expect(h.controller.getSnapshot().auth).toBe('signing-out');
    finish(response(null, 204));
    await out;
    expect(h.controller.getSnapshot().auth).toBe('expired');
  });
  it('clears the private selected title from messages when the session expires', async () => {
    const h = harness();
    await h.controller.connect();
    h.controller.select(h.controller.getSnapshot().cases.items[0]);
    expect(h.controller.getSnapshot().message).toContain('Case');
    const original = h.fetcher.getMockImplementation();
    h.fetcher.mockImplementation((p, i) =>
      p.startsWith('/workspace/cases') ? Promise.resolve(response({}, 401)) : original(p, i),
    );
    await h.controller.refresh('cases');
    expect(h.controller.getSnapshot().message).not.toContain('Case');
    expect(h.controller.getSnapshot().selected).toBeNull();
  });
  it('ignores a stale connect response after a newer connection', async () => {
    const h = harness();
    const original = h.fetcher.getMockImplementation();
    let finish,
      first = true;
    h.fetcher.mockImplementation((p, i) => {
      if (p === '/workspace/context' && first) {
        first = false;
        return new Promise((r) => {
          finish = r;
        });
      }
      return original(p, i);
    });
    const old = h.controller.connect();
    await h.controller.connect();
    finish(response({}, 404));
    await old;
    expect(h.controller.getSnapshot().auth).toBe('ready');
    expect(h.controller.getSnapshot().cases.items).toHaveLength(1);
  });
  it('moves both profile and case pages forward and back using cursors', async () => {
    const h = harness();
    const original = h.fetcher.getMockImplementation();
    h.fetcher.mockImplementation((p, i) => {
      const kind = p.startsWith('/workspace/case-start-profiles')
        ? 'profiles'
        : p.startsWith('/workspace/cases')
          ? 'cases'
          : null;
      if (!kind) return original(p, i);
      const item = kind === 'profiles' ? profile : row;
      return Promise.resolve(
        response(
          p.includes('&after=')
            ? page(kind, [])
            : {
                ...page(kind, [item]),
                next_after: kind === 'profiles' ? item.grant_id : item.case_id,
              },
        ),
      );
    });
    await h.controller.connect();
    for (const kind of ['cases', 'profiles']) {
      await h.controller.next(kind);
      expect(h.controller.getSnapshot()[kind].items).toEqual([]);
      expect(h.controller.getSnapshot()[kind].history).toHaveLength(1);
      await h.controller.previous(kind);
      expect(h.controller.getSnapshot()[kind].items).toHaveLength(1);
      expect(h.controller.getSnapshot()[kind].history).toHaveLength(0);
    }
  });
});
describe('session lifetime and successful creation', () => {
  it('expires visible data at the known session deadline without another request', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2029-12-31T23:59:59Z'));
    try {
      const h = harness();
      await h.controller.connect();
      expect(h.controller.getSnapshot().cases.items).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(h.controller.getSnapshot().auth).toBe('expired');
      expect(h.controller.getSnapshot().cases.items).toEqual([]);
      expect(h.controller.getSnapshot().profiles.items).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
  it('selects the validated 201 receipt and clears saved recovery', async () => {
    const h = harness({
      post: (p, init) => {
        const body = JSON.parse(init.body);
        return Promise.resolve(
          response(
            {
              contract_version: 'case-bootstrap-receipt-v1',
              workspace_id: id(3),
              customer_id: body.customer_id,
              case_id: id(8),
              origin_id: id(9),
              creator_principal_id: id(5),
              grant_id: profile.grant_id,
              profile_id: body.profile_id,
              profile_version: body.profile_version,
              profile_digest: body.profile_digest,
              revision: 1,
              sources: [{ slot: 'one', policy_id: 'p', controls_id: 'c' }],
            },
            201,
          ),
        );
      },
    });
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Created title');
    expect(h.controller.getSnapshot().selected).toMatchObject({
      case_id: id(8),
      title: 'Created title',
      created: true,
    });
    expect(h.controller.getSnapshot().pending).toBeNull();
    expect(h.store.getItem(STORAGE_KEY)).toBeNull();
  });
});
describe('recovery privacy regressions', () => {
  it('preserves known pending bytes across temporary storage read failure for same human', async () => {
    const h = harness();
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Secret title');
    const pending = h.controller.getSnapshot().pending;
    expect(pending).toBeTruthy();
    h.store.getItem.mockImplementationOnce(() => {
      throw Error('temporarily unavailable');
    });
    await h.controller.connect();
    expect(h.controller.getSnapshot().pending).toEqual(pending);
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Overwrite');
    expect(h.fetcher.mock.calls.filter(([p]) => p === '/cases')).toHaveLength(1);
  });
  it('removes private selected title from messages during logout', async () => {
    const h = harness();
    await h.controller.connect();
    h.controller.select(h.controller.getSnapshot().cases.items[0]);
    await h.controller.logout();
    expect(h.controller.getSnapshot().message).not.toContain('Case');
    expect(h.controller.getSnapshot().selected).toBeNull();
  });
});
describe('bounded failures', () => {
  it('cancels bodies rejected for content type or declared length', async () => {
    const wrongType = response({});
    wrongType.headers.set('content-type', 'text/plain');
    const oversized = response({});
    oversized.headers.set('content-length', '100');
    const fetcher = vi.fn().mockResolvedValueOnce(wrongType).mockResolvedValueOnce(oversized);
    const request = makeAPI(fetcher, cookie);
    await expect(request('/wrong')).rejects.toThrow();
    await expect(request('/large', { limit: 10 })).rejects.toThrow();
    expect(wrongType.body.cancel).toHaveBeenCalledOnce();
    expect(oversized.body.cancel).toHaveBeenCalledOnce();
  });
  it('retains the frozen command if readback fails after writing and blocks a new key', async () => {
    const h = harness();
    await h.controller.connect();
    const read = h.store.getItem.getMockImplementation();
    let failReadback = true;
    h.store.getItem.mockImplementation((key) => {
      if (key === STORAGE_KEY && failReadback) {
        failReadback = false;
        throw Error('readback unavailable');
      }
      return read(key);
    });
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'First');
    const frozen = h.controller.getSnapshot().pending;
    expect(frozen).toBeTruthy();
    expect(h.store.getItem(STORAGE_KEY)).toBe(JSON.stringify(frozen));
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Second');
    expect(h.controller.getSnapshot().pending).toEqual(frozen);
    expect(h.store.setItem).toHaveBeenCalledOnce();
    expect(h.fetcher.mock.calls.filter(([p]) => p === '/cases')).toHaveLength(0);
  });
});
describe('additional recovery regressions', () => {
  it('retries a failed explicit logout discard before reconnecting as the same human', async () => {
    const h = harness();
    await h.controller.connect();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Old title');
    expect(h.store.getItem(STORAGE_KEY)).toBeTruthy();
    h.store.removeItem.mockImplementationOnce(() => {
      throw Error('temporarily unavailable');
    });
    await h.controller.logout();
    await h.controller.connect();
    expect(h.store.getItem(STORAGE_KEY)).toBeNull();
    expect(h.controller.getSnapshot().pending).toBeNull();
    expect(h.controller.getSnapshot().auth).toBe('ready');
  });
  it('allows correcting an invalid title without making recovery unavailable', async () => {
    const h = harness();
    await h.controller.connect();
    const loaded = h.controller.getSnapshot().profiles.items[0];
    await h.controller.create(loaded, '   ');
    expect(h.controller.getSnapshot().recovery).toBe('ready');
    expect(h.controller.getSnapshot().pending).toBeNull();
    expect(h.store.setItem).not.toHaveBeenCalled();
    await h.controller.create(loaded, 'Corrected title');
    expect(h.fetcher.mock.calls.filter(([p]) => p === '/cases')).toHaveLength(1);
    expect(h.controller.getSnapshot().pending).toBeTruthy();
  });
});

it('does not accept line terminators in canonical UUID, profile ID or digest fields', () => {
  for (const suffix of ['\n', '\r', '\u2028', '\u2029']) {
    expect(uuid(id(5) + suffix)).toBe(false);
    expect(() =>
      parsePage(
        page('profiles', [{ ...profile, profile_id: profile.profile_id + suffix }]),
        'profiles',
      ),
    ).toThrow();
    expect(() =>
      parsePage(
        page('profiles', [{ ...profile, profile_digest: profile.profile_digest + suffix }]),
        'profiles',
      ),
    ).toThrow();
  }
});
