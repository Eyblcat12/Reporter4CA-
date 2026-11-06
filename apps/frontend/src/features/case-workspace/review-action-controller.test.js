import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceController } from './controller.js';
import { REVIEW_STORAGE_KEY } from './review-action-protocol.js';

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const workspace = id(3),
  customer = id(2);
const cases = [10, 11].map((n) => ({
  case_id: id(n),
  customer_id: customer,
  customer_name: 'Customer',
  title: `Case ${n}`,
  state: 'open',
}));
const source = JSON.parse(
  readFileSync('../../tests/fixtures/malware_analysis/draft_content_v1.json', 'utf8'),
);
function canonical(value) {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return JSON.stringify(value.normalize('NFC'));
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${canonical(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
const sha256 = (value) => createHash('sha256').update(canonical(value)).digest('hex');

function fixture(n = 30, caseId = id(10)) {
  const content = structuredClone(source);
  Object.assign(content, {
    workspace_id: workspace,
    customer_id: customer,
    case_id: caseId,
    analysis_unit_id: id(50),
    primary_sample_id: id(51),
  });
  content.citations.forEach((citation) =>
    Object.assign(citation, { workspace_id: workspace, customer_id: customer, case_id: caseId }),
  );
  content.summary.text = `Private draft ${n} narrative`;
  const draft_digest = sha256(content),
    evidence_set_digest = sha256([...content.citations].sort((a, b) => a.id.localeCompare(b.id)));
  const row = {
    draft_id: id(n),
    analysis_unit_id: id(50),
    analysis_revision_decimal: '1',
    draft_digest,
    evidence_set_digest,
    recorded_state: 'proposed',
    created_at: '2027-01-01T00:00:00Z',
  };
  const metadata = {
    draft_id: id(n),
    analysis_revision: 1,
    draft_digest,
    evidence_set_digest,
    state: 'proposed',
  };
  const view = {
    ...metadata,
    content,
    author_principal_id: id(5),
    contributor_principal_ids: [id(5)],
    created_at: row.created_at,
  };
  return { row, metadata, view };
}
const page = (
  caseId,
  items = [fixture(30, caseId).row, fixture(31, caseId).row],
  next_after = null,
) => ({
  contract_version: 'case-draft-index-page-v1',
  scope: { workspace_id: workspace, customer_id: customer, case_id: caseId },
  items,
  next_after,
});
function response(data, status = 200, raw) {
  const parts =
    raw instanceof Uint8Array ? [raw] : [new TextEncoder().encode(raw ?? JSON.stringify(data))];
  let index = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: {
      cancel: vi.fn(),
      getReader: () => ({
        read: async () =>
          index < parts.length ? { done: false, value: parts[index++] } : { done: true },
        releaseLock: vi.fn(),
      }),
    },
  };
}
const active = [];
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => {
  active.splice(0).forEach((c) => c.dispose());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function harness(options = {}) {
  const data = new Map(),
    storage = {
      getItem: vi.fn((k) => data.get(k) ?? null),
      setItem: vi.fn((k, v) => data.set(k, v)),
      removeItem: vi.fn((k) => data.delete(k)),
    };
  let handler,
    person = id(5),
    csrf = 'a'.repeat(43),
    clock = Date.parse('2027-01-01T00:00:00Z');
  const fetcher = vi.fn(async (path, init) => {
    if (handler) {
      const result = handler(path, init);
      if (result !== undefined) return result;
    }
    if (path === '/workspace/context')
      return response({
        contract_version: 'report-workspace-ui-context-v1',
        workspace_id: workspace,
      });
    if (path === '/session')
      return response({
        principal_id: person,
        session_id: id(4),
        generation: 1,
        authenticated_until: '2028-01-01T00:00:00Z',
      });
    if (path.startsWith('/workspace/'))
      return response({
        contract_version: 'case-workspace-page-v1',
        kind: path.includes('case-start-profiles') ? 'profiles' : 'cases',
        items: path.includes('case-start-profiles') ? [] : cases,
        next_after: null,
      });
    const caseId = path.split('/')[2],
      scope = { workspace_id: workspace, customer_id: customer, case_id: caseId };
    if (path.includes('/drafts/index')) return response(page(caseId));
    const detail = new RegExp(`^/cases/([^/]+)/drafts/([^/]+)(/metadata)?$`).exec(path);
    if (detail) {
      const f = fixture(Number(detail[2].slice(-12)), detail[1]);
      return response(detail[3] ? f.metadata : f.view);
    }
    if (path.includes('/subjects/'))
      return response({
        contract_version: 'case-subject-page-v1',
        scope,
        kind: path.includes('/samples') ? 'samples' : 'analysis-units',
        items: [],
        next_after: null,
      });
    if (path.includes('/evidence/custody'))
      return response({
        contract_version: 'case-evidence-custody-page-v1',
        scope,
        items: [],
        next_after: null,
      });
    if (path.includes('/evidence/manual-bases'))
      return response({
        contract_version: 'case-manual-bases-page-v1',
        scope,
        items: [],
        next_after: null,
      });
    if (path === '/session/logout') return response(null, 204);
    throw Error(`Unexpected request ${path}`);
  });
  const controller = createWorkspaceController({
    fetcher,
    storage,
    origin: 'https://workspace.test',
    cookie: () => `__Host-analysis_csrf=${csrf}`,
    now: () => clock,
    events: options.events ?? null,
    ...(options.hashBytes ? { hashBytes: options.hashBytes } : {}),
  });
  active.push(controller);
  return {
    controller,
    fetcher,
    storage,
    data,
    handle: (fn) => {
      handler = fn;
    },
    setPerson: (p) => {
      person = p;
    },
    setCsrf: (v) => {
      csrf = v;
    },
    setTime: (v) => {
      clock = v;
    },
  };
}
async function selected(h, index = 0) {
  await h.controller.connect();
  await h.controller.select(h.controller.getSnapshot().cases.items[index]);
}
const currentRow = (h, index = 0) => h.controller.getSnapshot().drafts.items[index];
async function open(h, index = 0) {
  await h.controller.selectDraft(currentRow(h, index));
  await h.controller.openDraftContent();
}
const confirm = (audience = null, reason = null) => ({ audience, reason, confirmed: true });
const posts = (h) => h.fetcher.mock.calls.filter(([, init]) => init.method === 'POST');
async function actionable(h, state = 'proposed') {
  const f = fixture();
  f.view.state = state;
  f.metadata.state = state;
  f.view.author_principal_id = id(6);
  f.view.contributor_principal_ids = [id(6)];
  h.handle((p) =>
    p.endsWith('/metadata')
      ? response(f.metadata)
      : p === `/cases/${id(10)}/drafts/${id(30)}`
        ? response(f.view)
        : undefined,
  );
  await selected(h);
  await open(h);
  return f;
}
describe('explicit frozen draft mutation lane', () => {
  it('submits the exact pins only after content selection and explicit confirmation', async () => {
    const h = harness(),
      f = await actionable(h);
    h.handle((p, init) =>
      p.endsWith('/submissions') && init.method === 'POST'
        ? response({ ...f.metadata, state: 'in_review' })
        : undefined,
    );
    await h.controller.createReviewAction('submit', { ...confirm(), confirmed: false });
    expect(posts(h)).toHaveLength(0);
    await h.controller.createReviewAction('submit', confirm());
    const [[path, init]] = posts(h);
    expect(path).toContain('/submissions');
    expect(JSON.parse(init.body)).toEqual({
      draft_id: f.row.draft_id,
      analysis_revision: 1,
      draft_digest: f.row.draft_digest,
      evidence_set_digest: f.row.evidence_set_digest,
    });
    expect(h.controller.getSnapshot().reviewReceipt.state).toBe('in_review');
    expect(h.controller.getSnapshot().reviewPending).toBeNull();
    expect(h.data.has(REVIEW_STORAGE_KEY)).toBe(false);
  });
  it('recovers a lost submit response with the same body, request ID and idempotency key after reconnect', async () => {
    const h = harness(),
      f = await actionable(h);
    let attempts = 0;
    h.handle((p, init) => {
      if (p.endsWith('/submissions') && init.method === 'POST') {
        if (++attempts === 1) throw Error('Lost acknowledgment');
        return response({ ...f.metadata, state: 'in_review' });
      }
      return undefined;
    });
    await h.controller.createReviewAction('submit', confirm());
    const pending = h.controller.getSnapshot().reviewPending;
    expect(pending).toBeTruthy();
    expect(h.data.get(REVIEW_STORAGE_KEY)).not.toContain('content');
    await h.controller.connect();
    expect(attempts).toBe(1);
    await h.controller.select(h.controller.getSnapshot().cases.items[0]);
    await h.controller.replayReviewAction(confirm());
    expect(attempts).toBe(2);
    const calls = posts(h);
    expect(calls[0][1].body).toBe(calls[1][1].body);
    for (const key of ['Idempotency-Key', 'X-Request-ID'])
      expect(calls[0][1].headers[key]).toBe(calls[1][1].headers[key]);
    expect(h.controller.getSnapshot().reviewPending).toBeNull();
  });
  it.each(['accept', 'reject'])(
    'sends explicit independent %s and displays only server publication identity',
    async (op) => {
      const h = harness(),
        f = await actionable(h, 'in_review');
      const receipt = {
        approval_id: id(70),
        draft_id: f.row.draft_id,
        decision: op === 'accept' ? 'accepted' : 'rejected',
        snapshot_id: op === 'accept' ? id(71) : null,
        content_digest: op === 'accept' ? 'c'.repeat(64) : null,
      };
      h.handle((p, init) =>
        p.endsWith('/decisions') && init.method === 'POST' ? response(receipt) : undefined,
      );
      await h.controller.createReviewAction(
        op,
        confirm('customer', op === 'reject' ? 'Insufficient source support' : null),
      );
      expect(posts(h)).toHaveLength(1);
      expect(h.controller.getSnapshot().reviewReceipt).toMatchObject(receipt);
      expect(h.controller.getSnapshot().reviewReceipt).not.toHaveProperty('can_export');
    },
  );
  it('preserves a lost rejection without storing the reason and refuses a changed reason before replay', async () => {
    const h = harness(),
      f = await actionable(h, 'in_review');
    let calls = 0;
    h.handle((p, init) => {
      if (p.endsWith('/decisions') && init.method === 'POST') {
        if (++calls === 1) throw Error('Lost response');
        return response({
          approval_id: id(70),
          draft_id: f.row.draft_id,
          decision: 'rejected',
          snapshot_id: null,
          content_digest: null,
        });
      }
      return undefined;
    });
    await h.controller.createReviewAction('reject', confirm('internal', 'PRIVATE_REASON_CANARY'));
    expect(h.data.get(REVIEW_STORAGE_KEY)).not.toContain('PRIVATE_REASON_CANARY');
    await h.controller.replayReviewAction(confirm('internal', 'Different reason'));
    expect(calls).toBe(1);
    await h.controller.replayReviewAction(confirm('internal', 'PRIVATE_REASON_CANARY'));
    expect(calls).toBe(2);
    expect(h.controller.getSnapshot().reviewPending).toBeNull();
  });
  it('blocks known contributor self-review and accept from metadata, but permits source-denied rejection via metadata', async () => {
    const h = harness();
    await selected(h);
    await open(h);
    // Current fixture HUMAN is the author; review state alone cannot grant independence.
    const f = fixture();
    f.view.state = 'in_review';
    f.metadata.state = 'in_review';
    h.handle((p) =>
      p.endsWith('/metadata')
        ? response(f.metadata)
        : p === `/cases/${id(10)}/drafts/${id(30)}`
          ? response(f.view)
          : undefined,
    );
    await open(h);
    await h.controller.createReviewAction('accept', confirm('customer'));
    expect(posts(h)).toHaveLength(0);
    await h.controller.refreshDraftMetadata();
    await h.controller.createReviewAction('accept', confirm('customer'));
    expect(posts(h)).toHaveLength(0);
    h.handle((p, init) =>
      p.endsWith('/decisions') && init.method === 'POST'
        ? response({
            approval_id: id(70),
            draft_id: f.row.draft_id,
            decision: 'rejected',
            snapshot_id: null,
            content_digest: null,
          })
        : undefined,
    );
    await h.controller.createReviewAction('reject', confirm('customer', 'Expired source'));
    expect(posts(h)).toHaveLength(1);
  });
  it('preserves a replaced storage record after a committed response and keeps original uncertain recovery', async () => {
    const h = harness(),
      f = await actionable(h);
    let release;
    const wait = new Promise((r) => {
      release = r;
    });
    h.handle((p, init) =>
      p.endsWith('/submissions') && init.method === 'POST' ? wait : undefined,
    );
    const work = h.controller.createReviewAction('submit', confirm());
    await vi.waitFor(() => expect(posts(h)).toHaveLength(1));
    const original = h.controller.getSnapshot().reviewPending;
    const replacement = JSON.stringify({ ...original, request_id: id(99) });
    h.data.set(REVIEW_STORAGE_KEY, replacement);
    release(response({ ...f.metadata, state: 'in_review' }));
    await work;
    expect(h.data.get(REVIEW_STORAGE_KEY)).toBe(replacement);
    expect(h.controller.getSnapshot().reviewPending).toEqual(original);
    expect(h.controller.getSnapshot().reviewRecovery).toBe('unavailable');
    expect(h.controller.getSnapshot().reviewReceipt).toBeNull();
  });
  it('clears visible state and withholds a late response after actual cookie rotation', async () => {
    const h = harness(),
      f = await actionable(h);
    let release;
    const wait = new Promise((r) => {
      release = r;
    });
    h.handle((p, init) =>
      p.endsWith('/submissions') && init.method === 'POST' ? wait : undefined,
    );
    const work = h.controller.createReviewAction('submit', confirm());
    await vi.waitFor(() => expect(posts(h)).toHaveLength(1));
    h.setCsrf('b'.repeat(43));
    h.setPerson(id(9));
    release(response({ ...f.metadata, state: 'in_review' }));
    await work;
    expect(h.controller.getSnapshot().auth).toBe('expired');
    expect(h.controller.getSnapshot().reviewReceipt).toBeNull();
    expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
  });
  it('does not let pending review cross into sample or manual mutation lanes and requires explicit discard', async () => {
    const h = harness();
    await actionable(h);
    h.handle((p, init) => {
      if (p.endsWith('/submissions') && init.method === 'POST') throw Error('Uncertain');
      return undefined;
    });
    await h.controller.createReviewAction('submit', confirm());
    const before = posts(h).length;
    await h.controller.registerSample({
      sha256: 'c'.repeat(64),
      size_bytes: 1,
      name: 'Should not send',
    });
    expect(posts(h)).toHaveLength(before);
    h.controller.discardReviewAction();
    expect(h.controller.getSnapshot().reviewPending).toBeNull();
    expect(h.data.has(REVIEW_STORAGE_KEY)).toBe(false);
  });
});
const realHash = async (bytes) => createHash('sha256').update(bytes).digest('hex');
describe('review action async/storage boundaries', () => {
  it('refuses POST when initial recovery write fails and restores the same frozen intent before explicit replay', async () => {
    const h = harness(),
      f = await actionable(h);
    let fail = true;
    h.storage.setItem.mockImplementation((key, value) => {
      if (key === REVIEW_STORAGE_KEY && fail) throw Error('Denied storage');
      h.data.set(key, value);
    });
    h.handle((p, init) =>
      p.endsWith('/submissions') && init.method === 'POST'
        ? response({ ...f.metadata, state: 'in_review' })
        : undefined,
    );
    await h.controller.createReviewAction('submit', confirm());
    expect(posts(h)).toHaveLength(0);
    const original = h.controller.getSnapshot().reviewPending;
    expect(original).toBeTruthy();
    expect(h.controller.getSnapshot().reviewRecovery).toBe('unavailable');
    fail = false;
    h.controller.recheckReviewStorage();
    expect(h.controller.getSnapshot().reviewPending).toEqual(original);
    expect(posts(h)).toHaveLength(0);
    await h.controller.replayReviewAction(confirm());
    expect(posts(h)).toHaveLength(1);
  });
  it('does not create or send an action if selected guarded detail changes during asynchronous hashing', async () => {
    let release;
    const wait = new Promise((r) => {
      release = r;
    });
    const h = harness({
      hashBytes: async (bytes) => {
        await wait;
        return realHash(bytes);
      },
    });
    await actionable(h);
    const work = h.controller.createReviewAction('submit', confirm());
    await Promise.resolve();
    await h.controller.selectDraft(currentRow(h, 1));
    release();
    await work;
    expect(posts(h)).toHaveLength(0);
    expect(h.controller.getSnapshot().reviewPending).toBeNull();
  });
  it('pins the original CSRF and refuses a newly prepared POST after cookies rotate during the second hash', async () => {
    let release;
    const wait = new Promise((r) => {
      release = r;
    });
    let hashCalls = 0;
    const h = harness({
      hashBytes: async (bytes) => {
        if (++hashCalls === 2) await wait;
        return realHash(bytes);
      },
    });
    await actionable(h);
    const work = h.controller.createReviewAction('submit', confirm());
    await vi.waitFor(() => expect(hashCalls).toBe(2));
    h.setCsrf('b'.repeat(43));
    h.setPerson(id(9));
    release();
    await work;
    expect(posts(h)).toHaveLength(0);
    expect(h.controller.getSnapshot().auth).toBe('expired');
    expect(h.controller.getSnapshot().reviewPending).toBeTruthy();
  });
  it('refuses a replaced recovery intent during hashing without removing the replacement', async () => {
    let release;
    const wait = new Promise((r) => {
      release = r;
    });
    let hashCalls = 0;
    const h = harness({
      hashBytes: async (bytes) => {
        if (++hashCalls === 2) await wait;
        return realHash(bytes);
      },
    });
    await actionable(h);
    const work = h.controller.createReviewAction('submit', confirm());
    await vi.waitFor(() => expect(hashCalls).toBe(2));
    const original = h.controller.getSnapshot().reviewPending;
    const changed = JSON.stringify({ ...original, idempotency_key: id(999) });
    h.data.set(REVIEW_STORAGE_KEY, changed);
    release();
    await work;
    expect(posts(h)).toHaveLength(0);
    expect(h.data.get(REVIEW_STORAGE_KEY)).toBe(changed);
    expect(h.controller.getSnapshot().reviewPending).toEqual(original);
    expect(h.controller.getSnapshot().reviewRecovery).toBe('unavailable');
  });
  it.each([403, 409, 503])(
    'keeps the exact uncertain action after server %s without automatic retry',
    async (status) => {
      const h = harness();
      await actionable(h);
      h.handle((p, init) =>
        p.endsWith('/submissions') && init.method === 'POST' ? response({}, status) : undefined,
      );
      await h.controller.createReviewAction('submit', confirm());
      expect(posts(h)).toHaveLength(1);
      const pending = h.controller.getSnapshot().reviewPending;
      expect(pending).toBeTruthy();
      expect(h.data.get(REVIEW_STORAGE_KEY)).toBe(JSON.stringify(pending));
      expect(h.controller.getSnapshot().reviewReceipt).toBeNull();
    },
  );
  it('does not restore another HUMAN intent or expose its receipt after reconnect', async () => {
    const h = harness();
    await actionable(h);
    h.handle((p, init) => {
      if (p.endsWith('/submissions') && init.method === 'POST') throw Error('Uncertain');
      return undefined;
    });
    await h.controller.createReviewAction('submit', confirm());
    expect(h.data.has(REVIEW_STORAGE_KEY)).toBe(true);
    h.setCsrf('b'.repeat(43));
    h.setPerson(id(9));
    await h.controller.connect();
    expect(h.controller.getSnapshot().reviewPending).toBeNull();
    expect(h.controller.getSnapshot().reviewReceipt).toBeNull();
    expect(h.data.has(REVIEW_STORAGE_KEY)).toBe(false);
  });
});
