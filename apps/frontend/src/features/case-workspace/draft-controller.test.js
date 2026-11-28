import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceController } from './controller.js';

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
const exactJSON = (value) =>
  JSON.stringify(value, (_, item) => (typeof item === 'bigint' ? `$int64:${item}` : item)).replace(
    /"\$int64:([0-9]+)"/g,
    '$1',
  );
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
  let fixtureId = 9000;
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
    randomUUID: () => id(fixtureId++),
    events: options.events ?? null,
    hashBytes: options.hashBytes,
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
const details = (h) =>
  h.fetcher.mock.calls.filter(([p]) => /\/drafts\/[0-9a-f-]{36}(?:\/metadata)?$/.test(p));
const contentCalls = (h) => details(h).filter(([p]) => !p.endsWith('/metadata'));
const currentRow = (h, index = 0) => h.controller.getSnapshot().drafts.items[index];
async function open(h, index = 0) {
  await h.controller.selectDraft(currentRow(h, index));
  await h.controller.openDraftContent();
}
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('recorded drafts and explicit guarded reads', () => {
  it('clears visible prose on the local heartbeat after cookie rotation without focus or another network read', async () => {
    vi.useFakeTimers();
    const h = harness();
    await selected(h);
    await open(h);
    expect(h.controller.getSnapshot().draftDetail.value.content.summary.text).toContain(
      'Private draft',
    );
    const calls = h.fetcher.mock.calls.length;
    h.setPerson(id(9));
    h.setCsrf('b'.repeat(43));
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.fetcher.mock.calls).toHaveLength(calls);
    expect(h.controller.getSnapshot().auth).toBe('expired');
    expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
    expect(h.controller.getSnapshot().drafts.items).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('local heartbeat retains a valid session without polling the network and stops on dispose', async () => {
    vi.useFakeTimers();
    const h = harness();
    await selected(h);
    await open(h);
    const value = h.controller.getSnapshot().draftDetail.value,
      calls = h.fetcher.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(h.controller.getSnapshot().draftDetail.value).toBe(value);
    expect(h.fetcher.mock.calls).toHaveLength(calls);
    expect(vi.getTimerCount()).toBe(1);
    h.controller.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['focus', 'visibilitychange'])(
    'clears already-visible prose when %s observes account-cookie rotation without a read',
    async (type) => {
      const events = new EventTarget();
      events.document = new EventTarget();
      const h = harness({ events });
      await selected(h);
      await open(h);
      expect(h.controller.getSnapshot().draftDetail.value.content.summary.text).toContain(
        'Private draft',
      );
      const calls = h.fetcher.mock.calls.length;
      h.setPerson(id(9));
      h.setCsrf('b'.repeat(43));
      (type === 'focus' ? events : events.document).dispatchEvent(new Event(type));
      expect(h.fetcher.mock.calls).toHaveLength(calls);
      expect(h.controller.getSnapshot().auth).toBe('expired');
      expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
      expect(h.controller.getSnapshot().drafts.items).toEqual([]);
      expect(JSON.stringify(h.controller.getSnapshot())).not.toContain('Private draft');
    },
  );
  it('keeps valid-session content on focus and removes the exact session event handlers on dispose', async () => {
    const events = new EventTarget();
    events.document = new EventTarget();
    const focusAdd = vi.spyOn(events, 'addEventListener'),
      visibilityAdd = vi.spyOn(events.document, 'addEventListener');
    const focusRemove = vi.spyOn(events, 'removeEventListener'),
      visibilityRemove = vi.spyOn(events.document, 'removeEventListener');
    const h = harness({ events });
    await selected(h);
    await open(h);
    const value = h.controller.getSnapshot().draftDetail.value;
    events.dispatchEvent(new Event('focus'));
    events.document.dispatchEvent(new Event('visibilitychange'));
    expect(h.controller.getSnapshot().draftDetail.value).toBe(value);
    h.controller.dispose();
    expect(focusRemove).toHaveBeenCalledWith(
      'focus',
      focusAdd.mock.calls.find(([name]) => name === 'focus')[1],
    );
    expect(visibilityRemove).toHaveBeenCalledWith(
      'visibilitychange',
      visibilityAdd.mock.calls.find(([name]) => name === 'visibilitychange')[1],
    );
  });

  it('loads the recorded index on case selection without auto-selecting or fetching any draft body', async () => {
    const h = harness();
    await h.controller.connect();
    expect(h.fetcher.mock.calls.some(([p]) => p.includes('/drafts/'))).toBe(false);
    await h.controller.select(h.controller.getSnapshot().cases.items[0]);
    expect(h.controller.getSnapshot().drafts.items).toHaveLength(2);
    expect(h.controller.getSnapshot().drafts.selected).toBeNull();
    expect(h.controller.getSnapshot().draftDetail).toMatchObject({
      status: 'idle',
      mode: null,
      value: null,
    });
    expect(details(h)).toHaveLength(0);
  });

  it('requires actual ready-page row identity, fetches only metadata on selection and opens content only explicitly', async () => {
    const h = harness();
    await selected(h);
    await h.controller.selectDraft({ ...currentRow(h) });
    expect(details(h)).toHaveLength(0);
    const row = currentRow(h);
    await h.controller.selectDraft(row);
    expect(h.controller.getSnapshot().drafts.selected).toBe(row);
    expect(h.controller.getSnapshot().draftDetail).toMatchObject({
      status: 'ready',
      mode: 'metadata',
      value: { draft_id: row.draft_id, analysis_revision_decimal: '1' },
    });
    expect(contentCalls(h)).toHaveLength(0);
    await h.controller.openDraftContent();
    expect(h.controller.getSnapshot().draftDetail).toMatchObject({
      status: 'ready',
      mode: 'content',
    });
    expect(h.controller.getSnapshot().draftDetail.value.content.summary.text).toBe(
      'Private draft 30 narrative',
    );
    expect(contentCalls(h)).toHaveLength(1);
  });

  it.each(['scope', 'order', 'duplicate', 'oversize', 'unknown'])(
    'rejects malformed %s pages instead of retaining private prior content',
    async (variant) => {
      const h = harness();
      await selected(h);
      await open(h);
      const malformed = page(id(10));
      if (variant === 'scope') malformed.scope.case_id = id(11);
      if (variant === 'order') malformed.items.reverse();
      if (variant === 'duplicate') malformed.items.push(malformed.items[0]);
      if (variant === 'oversize')
        malformed.items = Array.from({ length: 26 }, (_, i) => fixture(i + 30).row);
      if (variant === 'unknown') malformed.can_approve = true;
      h.handle((p) => (p.includes('/drafts/index') ? response(malformed) : undefined));
      await h.controller.refreshDrafts();
      expect(h.controller.getSnapshot().drafts).toMatchObject({
        status: 'error',
        items: [],
        selected: null,
      });
      expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
    },
  );

  it('pages forward/back with UUID boundaries and refuses a stale row at or before after', async () => {
    const h = harness();
    h.handle((p) =>
      p.includes('/drafts/index')
        ? response(
            p.includes('&after=')
              ? page(id(10), [fixture(31).row])
              : page(id(10), [fixture(30).row], id(30)),
          )
        : undefined,
    );
    await selected(h);
    await h.controller.selectDraft(currentRow(h));
    await h.controller.nextDrafts();
    expect(h.controller.getSnapshot().drafts.after).toBe(id(30));
    expect(currentRow(h).draft_id).toBe(id(31));
    expect(h.controller.getSnapshot().drafts.selected).toBeNull();
    expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
    await h.controller.previousDrafts();
    expect(currentRow(h).draft_id).toBe(id(30));
    h.handle((p) =>
      p.includes('/drafts/index') ? response(page(id(10), [fixture(30).row])) : undefined,
    );
    await h.controller.nextDrafts();
    expect(h.controller.getSnapshot().drafts.status).toBe('error');
    expect(h.controller.getSnapshot().drafts.items).toEqual([]);
  });

  it('ignores delayed case A index after selecting case B', async () => {
    const h = harness(),
      wait = deferred();
    await h.controller.connect();
    h.handle((p) => (p.startsWith(`/cases/${id(10)}/drafts/index`) ? wait.promise : undefined));
    const old = h.controller.select(h.controller.getSnapshot().cases.items[0]);
    await h.controller.select(h.controller.getSnapshot().cases.items[1]);
    wait.resolve(response(page(id(10))));
    await old;
    expect(h.controller.getSnapshot().selected.case_id).toBe(id(11));
    expect(h.controller.getSnapshot().drafts.items[0]).toEqual(fixture(30, id(11)).row);
    expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
  });

  it('preserves the newer refresh when an older index request completes last', async () => {
    const h = harness(),
      wait = deferred();
    await selected(h);
    let old = true;
    h.handle((p) => {
      if (!p.includes('/drafts/index')) return undefined;
      if (old) {
        old = false;
        return wait.promise;
      }
      return response(page(id(10), [fixture(32).row]));
    });
    const pending = h.controller.refreshDrafts();
    await h.controller.refreshDrafts();
    wait.resolve(response(page(id(10))));
    await pending;
    expect(currentRow(h).draft_id).toBe(id(32));
  });

  it('rejects prior-page row selection after refresh and ignores its late metadata', async () => {
    const h = harness(),
      wait = deferred();
    await selected(h);
    const prior = currentRow(h);
    h.handle((p) => (p.endsWith(`/${id(30)}/metadata`) ? wait.promise : undefined));
    const pending = h.controller.selectDraft(prior);
    await h.controller.refreshDrafts();
    await h.controller.selectDraft(prior);
    wait.resolve(response(fixture().metadata));
    await pending;
    expect(h.controller.getSnapshot().drafts.selected).toBeNull();
    expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
    expect(details(h)).toHaveLength(1);
  });

  it('keeps B metadata when A selection completes late', async () => {
    const h = harness(),
      wait = deferred();
    await selected(h);
    h.handle((p) => (p.endsWith(`/${id(30)}/metadata`) ? wait.promise : undefined));
    const pending = h.controller.selectDraft(currentRow(h));
    await h.controller.selectDraft(currentRow(h, 1));
    wait.resolve(response(fixture().metadata));
    await pending;
    expect(h.controller.getSnapshot().drafts.selected.draft_id).toBe(id(31));
    expect(h.controller.getSnapshot().draftDetail.value.draft_id).toBe(id(31));
  });

  it.each(['metadata', 'close', 'refresh', 'case'])(
    'invalidates delayed content when %s replaces its view',
    async (action) => {
      const h = harness(),
        wait = deferred();
      await selected(h);
      await h.controller.selectDraft(currentRow(h));
      h.handle((p) => (p === `/cases/${id(10)}/drafts/${id(30)}` ? wait.promise : undefined));
      const pending = h.controller.openDraftContent();
      if (action === 'metadata') await h.controller.refreshDraftMetadata();
      if (action === 'close') h.controller.closeDraftContent();
      if (action === 'refresh') await h.controller.refreshDrafts();
      if (action === 'case') await h.controller.select(h.controller.getSnapshot().cases.items[1]);
      wait.resolve(response(fixture().view));
      await pending;
      expect(h.controller.getSnapshot().draftDetail.mode).not.toBe('content');
      expect(JSON.stringify(h.controller.getSnapshot())).not.toContain(
        'Private draft 30 narrative',
      );
      if (action === 'metadata')
        expect(h.controller.getSnapshot().draftDetail.value.draft_id).toBe(id(30));
      if (action === 'close')
        expect(h.controller.getSnapshot().drafts.selected.draft_id).toBe(id(30));
    },
  );

  it('content denial clears old narrative and preserves only the recorded selected row', async () => {
    const h = harness();
    await selected(h);
    await open(h);
    const recorded = h.controller.getSnapshot().drafts.selected;
    h.handle((p) => (p === `/cases/${id(10)}/drafts/${id(30)}` ? response({}, 403) : undefined));
    await h.controller.openDraftContent();
    expect(h.controller.getSnapshot().drafts.selected).toBe(recorded);
    expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
    expect(h.controller.getSnapshot().draftDetail.status).toBe('unavailable');
    expect(JSON.stringify(h.controller.getSnapshot())).not.toContain('Private draft 30 narrative');
    expect(h.controller.getSnapshot().draftDetail.error).not.toMatch(/benign|approved|safe file/i);
    await h.controller.refreshDraftMetadata();
    expect(h.controller.getSnapshot().draftDetail).toMatchObject({
      status: 'ready',
      mode: 'metadata',
    });
  });

  it.each(['expiry', '401', 'logout', 'dispose', 'reconnect', 'person', 'cookie'])(
    'clears private details across %s and rejects delayed reads',
    async (action) => {
      const h = harness(),
        wait = deferred();
      await selected(h);
      await open(h);
      h.handle((p) => (p === `/cases/${id(10)}/drafts/${id(30)}` ? wait.promise : undefined));
      const pending = h.controller.openDraftContent();
      if (action === 'expiry') h.setTime(Date.parse('2028-01-01T00:00:01Z'));
      if (action === 'logout') await h.controller.logout();
      if (action === 'dispose') h.controller.dispose();
      if (action === 'reconnect') await h.controller.connect();
      if (action === 'person') {
        h.setPerson(id(9));
        h.setCsrf('b'.repeat(43));
        await h.controller.connect();
      }
      if (action === 'cookie') {
        h.setPerson(id(9));
        h.setCsrf('b'.repeat(43));
      }
      wait.resolve(action === '401' ? response({}, 401) : response(fixture().view));
      await pending;
      expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
      expect(h.controller.getSnapshot().drafts.selected).toBeNull();
      expect(JSON.stringify(h.controller.getSnapshot())).not.toContain(
        'Private draft 30 narrative',
      );
      if (action !== 'reconnect' && action !== 'person')
        expect(h.controller.getSnapshot().auth).not.toBe('ready');
    },
  );

  it('does not send any new read using cached HUMAN A after shared cookies rotate', async () => {
    const h = harness();
    await selected(h);
    h.setPerson(id(9));
    h.setCsrf('b'.repeat(43));
    const before = h.fetcher.mock.calls.length;
    await h.controller.selectDraft(currentRow(h));
    await h.controller.openDraftContent();
    expect(h.fetcher.mock.calls).toHaveLength(before);
    expect(h.controller.getSnapshot().drafts.selected).toBeNull();
    expect(h.controller.getSnapshot().auth).not.toBe('ready');
  });

  it.each(['index', 'metadata', 'content'])(
    'refuses over-limit %s delivery and clears private prior data',
    async (kind) => {
      const h = harness();
      await selected(h);
      await open(h);
      const huge = new Uint8Array(3 * 1024 * 1024 + 1).fill(32);
      h.handle((p) => {
        if (
          (kind === 'index' && p.includes('/drafts/index')) ||
          (kind === 'metadata' && p.endsWith('/metadata')) ||
          (kind === 'content' && p === `/cases/${id(10)}/drafts/${id(30)}`)
        )
          return response(null, 200, huge);
        return undefined;
      });
      if (kind === 'index') await h.controller.refreshDrafts();
      if (kind === 'metadata') await h.controller.refreshDraftMetadata();
      if (kind === 'content') await h.controller.openDraftContent();
      expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
      expect(JSON.stringify(h.controller.getSnapshot())).not.toContain(
        'Private draft 30 narrative',
      );
    },
  );

  it('preserves numeric int64 revision lexemes across index and metadata reads', async () => {
    const h = harness(),
      f = fixture();
    f.row.analysis_revision_decimal = '9223372036854775807';
    h.handle((p) => {
      if (p.includes('/drafts/index')) return response(page(id(10), [f.row]));
      if (p.endsWith('/metadata'))
        return response(
          null,
          200,
          JSON.stringify(f.metadata).replace(
            '"analysis_revision":1',
            '"analysis_revision":9223372036854775807',
          ),
        );
      return undefined;
    });
    await selected(h);
    await h.controller.selectDraft(currentRow(h));
    expect(currentRow(h).analysis_revision_decimal).toBe('9223372036854775807');
    expect(h.controller.getSnapshot().draftDetail.value.analysis_revision_decimal).toBe(
      '9223372036854775807',
    );
  });

  it('keeps full-view int64 revision, sample size and source policy versions exact without numeric rounding', async () => {
    const h = harness(),
      f = fixture();
    f.view.content.analysis_revision = 9223372036854775807n;
    f.view.content.sample.size_bytes = 9007199254740993n;
    f.view.content.citations[0].rights_policy_ref.version = 9007199254740993n;
    const digest = sha256(f.view.content),
      evidence = sha256(f.view.content.citations);
    Object.assign(f.row, {
      analysis_revision_decimal: '9223372036854775807',
      draft_digest: digest,
      evidence_set_digest: evidence,
    });
    for (const value of [f.metadata, f.view])
      Object.assign(value, {
        analysis_revision: 9223372036854775807n,
        draft_digest: digest,
        evidence_set_digest: evidence,
      });
    h.handle((p) => {
      if (p.includes('/drafts/index')) return response(page(id(10), [f.row]));
      if (p.endsWith('/metadata')) return response(null, 200, exactJSON(f.metadata));
      if (p === `/cases/${id(10)}/drafts/${id(30)}`) return response(null, 200, exactJSON(f.view));
      return undefined;
    });
    await selected(h);
    await open(h);
    const value = h.controller.getSnapshot().draftDetail.value;
    expect(value.analysis_revision_decimal).toBe('9223372036854775807');
    expect(value.content.analysis_revision).toBe('9223372036854775807');
    expect(value.content.sample.size_bytes).toBe('9007199254740993');
    expect(value.content.citations[0].rights_policy_ref.version).toBe('9007199254740993');
  });

  it('keeps recorded state distinct when current guarded metadata reports a later transition', async () => {
    const h = harness();
    await selected(h);
    h.handle((p) =>
      p.endsWith('/metadata') ? response({ ...fixture().metadata, state: 'in_review' }) : undefined,
    );
    await h.controller.selectDraft(currentRow(h));
    expect(h.controller.getSnapshot().drafts.selected.recorded_state).toBe('proposed');
    expect(h.controller.getSnapshot().draftDetail.value.state).toBe('in_review');
  });

  it('rejects metadata for a different draft identity or changed digest instead of adopting it', async () => {
    for (const changes of [
      { draft_id: id(31) },
      { draft_digest: 'f'.repeat(64) },
      { analysis_revision: 2 },
    ]) {
      const h = harness();
      await selected(h);
      h.handle((p) =>
        p.endsWith('/metadata') ? response({ ...fixture().metadata, ...changes }) : undefined,
      );
      await h.controller.selectDraft(currentRow(h));
      expect(h.controller.getSnapshot().draftDetail.value).toBeNull();
      expect(h.controller.getSnapshot().draftDetail.status).toBe('error');
    }
  });

  it('never writes narrative or selection recovery, submits review, approves or exports while browsing', async () => {
    const h = harness();
    await selected(h);
    h.storage.setItem.mockClear();
    h.storage.removeItem.mockClear();
    await open(h);
    await h.controller.refreshDraftMetadata();
    h.controller.closeDraftContent();
    await h.controller.refreshDrafts();
    await h.controller.nextDrafts();
    await h.controller.previousDrafts();
    expect(h.fetcher.mock.calls.filter(([, init]) => init.method === 'POST')).toEqual([]);
    expect(h.storage.setItem).not.toHaveBeenCalled();
    expect(h.storage.removeItem).not.toHaveBeenCalled();
    expect(h.data.size).toBe(0);
    expect(h.fetcher.mock.calls.some(([p]) => /submissions|decisions|export/.test(p))).toBe(false);
  });
});

function approvedFixture(n = 40, caseId = id(10), recordedStatus = 'active') {
  const content = fixture(n, caseId).view.content;
  content.analysis_revision = 9007199254740993n;
  content.summary.text = `Approved narrative ${n}`;
  const created_at = '2027-01-01T00:00:00.000000Z';
  const body = {
    ...content,
    snapshot_id: id(n),
    created_at: '2027-01-01T00:00:00Z',
    review: {
      approval_id: id(n + 100),
      reviewer_id: id(6),
      approved_at: '2027-01-01T00:00:00Z',
      draft_digest: sha256(content),
      evidence_set_digest: sha256([...content.citations].sort((a, b) => a.id.localeCompare(b.id))),
      policy_version: 1,
      contributor_principal_ids: [id(5)],
    },
  };
  return {
    body,
    row: {
      snapshot_id: body.snapshot_id,
      analysis_unit_id: body.analysis_unit_id,
      primary_sample_id: body.primary_sample_id,
      schema_version: body.schema_version,
      content_digest: sha256(body),
      approval_id: body.review.approval_id,
      approved_draft_id: id(n + 200),
      analysis_revision_decimal: String(body.analysis_revision),
      recorded_status: recordedStatus,
      status_revision_decimal: '1',
      created_at,
    },
  };
}
function approvedPage(items, next_after = null, case_id = id(10)) {
  return {
    contract_version: 'case-approved-analysis-index-page-v1',
    scope: { workspace_id: workspace, customer_id: customer, case_id },
    items,
    next_after,
  };
}
const approvedList = (caseId = id(10)) => `/cases/${caseId}/reporting/approved-analyses?limit=25`;
const approvedDetail = (f, caseId = id(10)) =>
  `/cases/${caseId}/reporting/approved-analyses/${f.row.snapshot_id}?content_digest=${f.row.content_digest}`;
const approvedRow = (h, index = 0) => h.controller.getSnapshot().approvedAnalyses.items[index];
const approvedState = (h) => h.controller.getSnapshot().approvedAnalysisDetail;

describe('approved analyses in the report workspace', () => {
  it('opens only a listed active snapshot by exact digest and reads no alternate revision', async () => {
    const h = harness(),
      active = approvedFixture(),
      revoked = approvedFixture(41, id(10), 'revoked');
    h.handle((p) => {
      if (p === approvedList()) return response(approvedPage([active.row, revoked.row]));
      if (p === approvedDetail(active)) return response(null, 200, exactJSON(active.body));
      return undefined;
    });
    await selected(h);
    expect(h.fetcher.mock.calls.some(([p]) => p.includes('/reporting/'))).toBe(false);
    await h.controller.refreshApprovedAnalyses();
    expect(approvedState(h).status).toBe('idle');
    await h.controller.openApprovedAnalysis(revoked.row);
    await h.controller.openApprovedAnalysis(approvedRow(h, 1));
    await h.controller.openApprovedAnalysis({ ...approvedRow(h) });
    expect(h.fetcher.mock.calls.filter(([p]) => p.includes('content_digest='))).toHaveLength(0);
    await h.controller.openApprovedAnalysis(approvedRow(h));
    expect(approvedState(h)).toMatchObject({
      status: 'ready',
      value: {
        snapshot_id: active.row.snapshot_id,
        content_digest: active.row.content_digest,
        content: {
          analysis_revision: '9007199254740993',
          summary: { text: 'Approved narrative 40' },
        },
      },
    });
    expect(
      h.fetcher.mock.calls.filter(([p]) => p.includes('content_digest=')).map(([p]) => p),
    ).toEqual([approvedDetail(active)]);
    expect(h.fetcher.mock.calls.every(([, init]) => init.method === 'GET')).toBe(true);
    expect(h.storage.setItem).not.toHaveBeenCalled();
    expect(h.data.size).toBe(0);
  });

  it('clears content on paging and refuses a server page that does not advance', async () => {
    const h = harness(),
      f = approvedFixture();
    const first = Array.from({ length: 25 }, (_, i) => approvedFixture(16 + i).row);
    h.handle((p) => {
      if (p === approvedList()) return response(approvedPage(first, f.row.snapshot_id));
      if (p.startsWith(approvedList() + '&after=')) return response(approvedPage([f.row]));
      if (p === approvedDetail(f)) return response(null, 200, exactJSON(f.body));
      return undefined;
    });
    await selected(h);
    await h.controller.refreshApprovedAnalyses();
    await h.controller.openApprovedAnalysis(approvedRow(h, 24));
    expect(approvedState(h).status).toBe('ready');
    const move = h.controller.nextApprovedAnalyses();
    expect(approvedState(h).value).toBeNull();
    await move;
    expect(h.controller.getSnapshot().approvedAnalyses.status).toBe('error');
    await h.controller.previousApprovedAnalyses();
    expect(h.controller.getSnapshot().approvedAnalyses.items).toHaveLength(25);
    expect(h.controller.getSnapshot().approvedAnalyses.selected).toBeNull();
  });

  it.each([403, 404, 409, 503])(
    'drops content after a %s refusal and keeps recorded metadata',
    async (status) => {
      const h = harness(),
        f = approvedFixture();
      let refused = false;
      h.handle((p) => {
        if (p === approvedList()) return response(approvedPage([f.row]));
        if (p === approvedDetail(f))
          return refused
            ? response({ error: 'PRIVATE_SERVER_TEXT' }, status)
            : response(null, 200, exactJSON(f.body));
        return undefined;
      });
      await selected(h);
      await h.controller.refreshApprovedAnalyses();
      const row = approvedRow(h);
      await h.controller.openApprovedAnalysis(row);
      expect(approvedState(h).status).toBe('ready');
      refused = true;
      await h.controller.openApprovedAnalysis(row);
      expect(approvedState(h).value).toBeNull();
      expect(approvedState(h).status).toBe(
        status === 409 ? 'conflict' : status === 503 ? 'error' : 'unavailable',
      );
      expect(approvedState(h).error).not.toContain('PRIVATE_SERVER_TEXT');
      expect(approvedRow(h)).toBe(row);
    },
  );

  it.each(['close', 'case', 'logout', 'dispose'])(
    'ignores an in-flight detail after %s',
    async (change) => {
      const h = harness(),
        f = approvedFixture(),
        delayed = deferred();
      h.handle((p) => {
        if (p === approvedList()) return response(approvedPage([f.row]));
        if (p === approvedDetail(f)) return delayed.promise;
        return undefined;
      });
      await selected(h);
      await h.controller.refreshApprovedAnalyses();
      const pending = h.controller.openApprovedAnalysis(approvedRow(h));
      expect(approvedState(h).status).toBe('loading');
      if (change === 'close') h.controller.closeApprovedAnalysis();
      if (change === 'case') await h.controller.select(h.controller.getSnapshot().cases.items[1]);
      if (change === 'logout') await h.controller.logout();
      if (change === 'dispose') h.controller.dispose();
      delayed.resolve(response(null, 200, exactJSON(f.body)));
      await pending;
      expect(approvedState(h).value).toBeNull();
      expect(approvedState(h).status).toBe('idle');
      expect(h.controller.getSnapshot().approvedAnalyses.selected).toBeNull();
    },
  );
});

function reportContextFixture(revision = 1, os = 'Windows Server 2022') {
  const display = {
    title: 'Private incident context',
    organization: 'Example SOC',
    assessment_date: '2027-01-01',
  };
  const row = {
    asset_id: id(87),
    workspace_id: workspace,
    customer_id: customer,
    type: 'server',
    hostname: 'Private asset alpha',
    ip: '192.0.2.10',
    os,
    legacy_payload_json: '{"label":"original","score":1.25}',
  };
  const context = {
    report_context_id: id(86),
    revision,
    workspace_id: workspace,
    customer_id: customer,
    report_type: 'full',
    rows: [row],
  };
  const context_digest = sha256(context);
  const authority_digest = sha256({ context, display });
  const header = {
    report_context_id: context.report_context_id,
    revision_decimal: String(revision),
    context_digest,
    authority_digest,
    asset_count: 1,
    created_at: '2027-01-01T00:00:00.000000Z',
  };
  return {
    header,
    detail: {
      contract_version: 'case-report-context-detail-v1',
      scope: { workspace_id: workspace, customer_id: customer, case_id: id(10) },
      report_context_id: context.report_context_id,
      revision_decimal: String(revision),
      current_revision_decimal: String(revision),
      context_digest,
      authority_digest,
      display,
      assets: [row],
    },
  };
}
const contextPage = (items) => ({
  contract_version: 'case-report-context-index-page-v1',
  scope: { workspace_id: workspace, customer_id: customer, case_id: id(10) },
  items,
  next_after: null,
});
const contextIndexPath = `/cases/${id(10)}/reporting/report-contexts?limit=25`;
const contextCreatePath = `/cases/${id(10)}/integrated-contexts`;
const contextViewPath = (f) =>
  `/cases/${id(10)}/reporting/report-contexts/${f.header.report_context_id}?revision=${f.header.revision_decimal}&authority_digest=${f.header.authority_digest}`;
const contextSavePath = (f) =>
  `/cases/${id(10)}/integrated-contexts/${f.header.report_context_id}/revisions`;
const contextInput = (f, os = f.detail.assets[0].os, create = false) => ({
  display: { ...f.detail.display },
  rows: f.detail.assets.map(({ asset_id, type, hostname, ip }) => ({
    asset_id: create ? null : asset_id,
    type,
    hostname,
    ip,
    os,
  })),
});
const contextReceipt = (submitted, options = {}) => {
  const actual = JSON.parse(submitted);
  const identity = actual.report_context_id || id(90);
  const revision = (actual.base_revision || 0) + 1;
  const asset_mapping = actual.rows.map((row, n) => ({
    client_row_key: row.client_row_key,
    asset_id: row.asset_id || id(91 + n),
  }));
  const rows = actual.rows.map((row, n) => ({
    asset_id: asset_mapping[n].asset_id,
    workspace_id: workspace,
    customer_id: customer,
    type: row.type,
    hostname: row.hostname,
    ip: row.ip,
    os: row.os,
    legacy_payload_json: row.legacy_payload_json,
  }));
  const context = {
    report_context_id: identity,
    revision,
    workspace_id: workspace,
    customer_id: customer,
    report_type: 'full',
    rows,
  };
  return {
    report_context_id: identity,
    revision,
    context_digest: sha256(context),
    authority_digest: sha256({ context, display: actual.display }),
    asset_mapping,
    ...options,
  };
};
function useApprovedFixtures(h, handler, snapshots = [approvedFixture()]) {
  h.handle((path, init) => {
    if (path === approvedList()) return response(approvedPage(snapshots.map(({ row }) => row)));
    const active = snapshots.find((f) => path === approvedDetail(f));
    if (active) return response(null, 200, exactJSON(active.body));
    return handler(path, init);
  });
}
async function openForContext(h, index = 0) {
  await h.controller.refreshApprovedAnalyses();
  await h.controller.openApprovedAnalysis(approvedRow(h, index));
}
const contextState = (h) => h.controller.getSnapshot();
const listedContext = (h) => contextState(h).reportContexts.items[0];

describe('report-context workspace', () => {
  it('compares separately pinned revisions without silently replacing the edit basis', async () => {
    const h = harness(),
      old = reportContextFixture(),
      current = reportContextFixture(2, 'Windows Server 2025');
    let advanced = false;
    const posts = [];
    useApprovedFixtures(h, (path, init) => {
      if (path === contextIndexPath)
        return response(contextPage([(advanced ? current : old).header]));
      if (path === contextViewPath(old))
        return response({ ...old.detail, current_revision_decimal: advanced ? '2' : '1' });
      if (path === contextViewPath(current)) return response(current.detail);
      if (path === contextSavePath(current)) {
        posts.push(init.body);
        return response(contextReceipt(init.body));
      }
      return undefined;
    });
    await selected(h);
    await h.controller.refreshReportContexts();
    expect(h.fetcher.mock.calls.map(([path]) => path)).not.toContain(contextIndexPath);
    await openForContext(h);
    await h.controller.refreshReportContexts();
    await h.controller.openReportContext(listedContext(h));
    expect(contextState(h).reportContextDetail.value).toMatchObject(old.detail);
    advanced = true;
    await h.controller.refreshReportContexts();
    await h.controller.loadReportContextComparison();
    expect(contextState(h).reportContextDetail.value.revision_decimal).toBe('1');
    expect(contextState(h).reportContextComparison.value).toMatchObject(current.detail);
    await h.controller.saveReportContext(contextInput(old, 'Missed revision'));
    expect(posts).toHaveLength(0);
    await h.controller.openReportContext(listedContext(h));
    await h.controller.saveReportContext(contextInput(current, 'Modified'));
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0])).toMatchObject({
      report_context_id: current.header.report_context_id,
      base_revision: 2,
      expected_authority_digest: current.header.authority_digest,
      rows: [
        { asset_id: id(87), legacy_payload_json: current.detail.assets[0].legacy_payload_json },
      ],
    });
    expect(contextState(h).reportContextReceipt.revision_decimal).toBe('3');
    expect(approvedState(h).value.snapshot_id).toBe(id(40));
  });

  it('retains a bodyless create recovery across reconnect and replays only exact original content', async () => {
    const h = harness(),
      f = reportContextFixture(),
      input = contextInput(f, 'Context fixture OS', true),
      sent = [];
    useApprovedFixtures(h, (path, init) => {
      if (path === contextIndexPath) return response(contextPage([]));
      if (path !== contextCreatePath) return undefined;
      sent.push({ body: init.body, headers: init.headers });
      if (sent.length === 1) throw Error('Response disconnected after persistence');
      return response(contextReceipt(init.body));
    });
    await selected(h);
    await openForContext(h);
    await h.controller.createReportContext(input);
    expect(sent).toHaveLength(1);
    const pending = contextState(h).reportContextPending;
    expect(pending).toMatchObject({ operation: 'create', case_id: id(10), snapshot_id: id(40) });
    const raw = [...h.data.values()].join('\n');
    expect(raw).not.toMatch(
      /Private incident|Private asset|192\.0\.2\.10|legacy_payload_json|Context fixture OS/,
    );
    const prior = sent[0];
    await selected(h);
    await openForContext(h);
    expect(contextState(h).reportContextPending).toEqual(pending);
    await h.controller.replayReportContext(contextInput(f, 'Changed form', true));
    expect(sent).toHaveLength(1);
    await h.controller.replayReportContext(input);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(prior);
    expect(contextState(h).reportContextPending).toBeNull();
    expect(contextState(h).reportContextReceipt).toMatchObject({
      revision_decimal: '1',
      asset_mapping: [{ asset_id: id(91) }],
    });
    expect(h.data.size).toBe(0);
  });

  it('recovers an original historical edit base after a commited response is lost', async () => {
    const h = harness(),
      f = reportContextFixture(),
      input = contextInput(f, 'Updated OS'),
      sent = [];
    const next = reportContextFixture(2, 'Updated OS');
    useApprovedFixtures(h, (path, init) => {
      if (path === contextIndexPath)
        return response(contextPage([sent.length ? next.header : f.header]));
      if (path === contextViewPath(f))
        return response({ ...f.detail, current_revision_decimal: sent.length ? '2' : '1' });
      if (path === contextSavePath(f)) {
        sent.push({ body: init.body, headers: init.headers });
        if (sent.length === 1) throw Error('Response disconnected after persistence');
        return response(contextReceipt(init.body));
      }
      return undefined;
    });
    await selected(h);
    await openForContext(h);
    await h.controller.refreshReportContexts();
    await h.controller.openReportContext(listedContext(h));
    await h.controller.saveReportContext(input);
    expect(sent).toHaveLength(1);
    await selected(h);
    await openForContext(h);
    await h.controller.openReportContextRecovery();
    expect(contextState(h).reportContextDetail.value).toMatchObject({
      revision_decimal: '1',
      current_revision_decimal: '2',
      assets: [{ asset_id: id(87), legacy_payload_json: f.detail.assets[0].legacy_payload_json }],
    });
    await h.controller.replayReportContext(input);
    expect(sent).toEqual([sent[0], sent[0]]);
    expect(contextState(h).reportContextPending).toBeNull();
    expect(contextState(h).reportContextReceipt.revision_decimal).toBe('2');
  });

  it('ignores a delayed context detail when the operator selects another snapshot in the same case', async () => {
    const h = harness(),
      f = reportContextFixture(),
      wait = deferred();
    useApprovedFixtures(
      h,
      (path) => {
        if (path === contextIndexPath) return response(contextPage([f.header]));
        if (path === contextViewPath(f)) return wait.promise;
        return undefined;
      },
      [approvedFixture(), approvedFixture(41)],
    );
    await selected(h);
    await openForContext(h);
    await h.controller.refreshReportContexts();
    const pending = h.controller.openReportContext(listedContext(h));
    expect(contextState(h).reportContextDetail.status).toBe('loading');
    await h.controller.openApprovedAnalysis(approvedRow(h, 1));
    wait.resolve(response(f.detail));
    await pending;
    expect(approvedState(h).value.snapshot_id).toBe(id(41));
    expect(contextState(h).reportContextDetail.value).toBeNull();
    expect(contextState(h).reportContexts.items).toEqual([]);
  });
});

function associationFixture(snapshot = approvedFixture(), decision = 'pending') {
  const context = reportContextFixture();
  const asset = context.detail.assets[0];
  const supporting_citation_ids = [snapshot.body.citations[0].id];
  const body = {
    ...context.detail.scope,
    report_context_id: context.header.report_context_id,
    context_revision: 1,
    context_digest: context.header.context_digest,
    context_authority_digest: context.header.authority_digest,
    snapshot_id: snapshot.row.snapshot_id,
    snapshot_content_digest: snapshot.row.content_digest,
    asset_id: asset.asset_id,
    asset_kind: asset.type,
    relation: 'relevant_to',
    supporting_citation_ids,
    created_by: id(5),
  };
  const receipt = {
    proposal_id: snapshot.row.snapshot_id === id(40) ? id(94) : id(93),
    proposal_digest: sha256(body),
    citation_set_digest: sha256(supporting_citation_ids),
  };
  const reviewed = decision !== 'pending';
  const header = {
    ...receipt,
    report_context_id: body.report_context_id,
    context_revision_decimal: '1',
    snapshot_id: body.snapshot_id,
    snapshot_content_digest: body.snapshot_content_digest,
    asset_id: body.asset_id,
    asset_kind: body.asset_kind,
    relation: body.relation,
    created_at: '2027-01-01T00:00:00.000000Z',
    association_decision_id: reviewed ? id(95) : null,
    recorded_decision: decision,
    recorded_status: decision === 'accepted' ? 'active' : decision,
    status_revision_decimal: decision === 'accepted' ? '1' : null,
  };
  return {
    header,
    receipt,
    detail: {
      contract_version: 'case-association-proposal-detail-v1',
      scope: context.detail.scope,
      header,
      context_digest: body.context_digest,
      context_authority_digest: body.context_authority_digest,
      asset: {
        asset_id: asset.asset_id,
        asset_kind: asset.type,
        hostname: asset.hostname,
        ip: asset.ip,
        os: asset.os,
      },
      supporting_citation_ids,
    },
    proposalInput: { asset_id: asset.asset_id, relation: body.relation, supporting_citation_ids },
  };
}

const associationIndex = `/cases/${id(10)}/reporting/association-proposals?limit=25`;
const associationDetail = ({ header }) =>
  `/cases/${id(10)}/reporting/association-proposals/${header.proposal_id}?proposal_digest=${header.proposal_digest}&citation_set_digest=${header.citation_set_digest}`;
const associationCreate = `${contextCreatePath}/${id(86)}/association-proposals`;
const associationDecide = `/cases/${id(10)}/integrated-association-proposals/${id(94)}/decisions`;
const associationPage = (items, next_after = null) => ({
  contract_version: 'case-association-proposal-index-page-v1',
  scope: reportContextFixture().detail.scope,
  items,
  next_after,
});
const listedAssociation = (h) => contextState(h).reportAssociations.items[0];
const openAssociationContext = async (h) => {
  await h.controller.refreshReportContexts();
  await h.controller.openReportContext(listedContext(h));
};

describe('report asset association', () => {
  it('proposes the exact current asset and blocks competing context writes after a lost response', async () => {
    const h = harness(),
      f = reportContextFixture(),
      a = associationFixture();
    const posts = [];
    useApprovedFixtures(h, (path, init) => {
      if (path === contextIndexPath) return response(contextPage([f.header]));
      if (path === contextViewPath(f)) return response(f.detail);
      if (path === associationCreate) {
        posts.push({ body: init.body, headers: init.headers });
        if (posts.length === 1) throw new Error('Synthetic response loss');
        return response(a.receipt);
      }
      return undefined;
    });
    await selected(h);
    await openForContext(h);
    await h.controller.proposeReportAssociation(a.proposalInput);
    expect(posts).toHaveLength(0);
    await openAssociationContext(h);
    await h.controller.proposeReportAssociation(a.proposalInput);
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body)).toMatchObject({
      report_context_id: f.header.report_context_id,
      context_revision: 1,
      expected_authority_digest: f.header.authority_digest,
      snapshot_id: id(40),
      expected_content_digest: approvedFixture().row.content_digest,
      ...a.proposalInput,
    });
    await h.controller.saveReportContext(contextInput(f, 'Competing context edit'));
    expect(h.fetcher.mock.calls.map(([path]) => path)).not.toContain(contextSavePath(f));
    expect([...h.data.values()].join('\n')).not.toContain(
      a.proposalInput.supporting_citation_ids[0],
    );
    await h.controller.replayReportAssociation({ ...a.proposalInput, relation: 'suspected_on' });
    expect(posts).toHaveLength(1);
    await h.controller.replayReportAssociation(a.proposalInput);
    expect(posts).toEqual([posts[0], posts[0]]);
    expect(contextState(h).reportAssociationReceipt).toMatchObject(a.receipt);
    expect(contextState(h).reportAssociationPending).toBeNull();
    expect(contextState(h).reportContextDetail.value).toMatchObject(f.detail);
    expect(approvedState(h).value.snapshot_id).toBe(id(40));
  });

  it('recovers an independent decision without owner context and replays a committed decision by its original pins', async () => {
    const h = harness(),
      a = associationFixture(),
      accepted = associationFixture(approvedFixture(), 'accepted');
    const command = {
      decision: 'accepted',
      reason: 'Private reason fixture',
      audience: 'internal',
    };
    const posts = [];
    h.setPerson(id(6));
    useApprovedFixtures(h, (path, init) => {
      if (path === associationIndex) return response(associationPage([a.header]));
      if (path === associationDetail(a)) return response((posts.length ? accepted : a).detail);
      if (path === associationDecide) {
        posts.push({ body: init.body, headers: init.headers });
        if (posts.length === 1) throw new Error('Synthetic response loss');
        return response({
          ...a.receipt,
          association_decision_id: posts.length === 2 ? id(96) : id(95),
          decision: 'accepted',
        });
      }
      return undefined;
    });
    await selected(h);
    await openForContext(h);
    await h.controller.refreshReportAssociations();
    await h.controller.openReportAssociation(listedAssociation(h));
    expect(contextState(h).reportAssociationDetail.value).toMatchObject(a.detail);
    await h.controller.decideReportAssociation(command);
    expect(posts).toHaveLength(1);
    expect([...h.data.values()].join('\n')).not.toContain(command.reason);
    await selected(h);
    await openForContext(h);
    await h.controller.openReportAssociationRecovery();
    expect(contextState(h).reportAssociationDetail.value).toMatchObject(accepted.detail);
    await h.controller.replayReportAssociation({ ...command, reason: 'Edited reason' });
    expect(posts).toHaveLength(1);
    await h.controller.replayReportAssociation(command);
    expect(posts).toEqual([posts[0], posts[0]]);
    expect(contextState(h).reportAssociationReceipt).toBeNull();
    expect(contextState(h).reportAssociationPending).not.toBeNull();
    await h.controller.replayReportAssociation(command);
    expect(posts).toEqual([posts[0], posts[0], posts[0]]);
    expect(contextState(h).reportAssociationReceipt).toMatchObject({
      ...a.receipt,
      association_decision_id: id(95),
      decision: 'accepted',
    });
    expect(contextState(h).reportAssociationPending).toBeNull();
    expect(contextState(h).reportContextDetail.value).toBeNull();
    expect(approvedState(h).value.snapshot_id).toBe(id(40));
  });

  it('keeps bounded pagination across other snapshots and discards a stale detail completion', async () => {
    const h = harness(),
      snapshot = approvedFixture(),
      other = approvedFixture(41);
    const active = associationFixture(snapshot),
      foreign = associationFixture(other),
      wait = deferred();
    useApprovedFixtures(
      h,
      (path) => {
        if (path === associationIndex)
          return response(associationPage([foreign.header], foreign.header.proposal_id));
        if (path === `${associationIndex}&after=${foreign.header.proposal_id}`)
          return response(associationPage([active.header]));
        if (path === associationDetail(active)) return wait.promise;
        return undefined;
      },
      [snapshot, other],
    );
    await selected(h);
    await openForContext(h);
    await h.controller.refreshReportAssociations();
    expect(contextState(h).reportAssociations.items).toEqual([]);
    expect(contextState(h).reportAssociations.next_after).toBe(foreign.header.proposal_id);
    await h.controller.nextReportAssociations();
    const reading = h.controller.openReportAssociation(listedAssociation(h));
    expect(contextState(h).reportAssociationDetail.status).toBe('loading');
    await h.controller.openApprovedAnalysis(approvedRow(h, 1));
    wait.resolve(response(active.detail));
    await reading;
    expect(contextState(h).reportAssociations.items).toEqual([]);
    expect(contextState(h).reportAssociationDetail.value).toBeNull();
    expect(approvedState(h).value.snapshot_id).toBe(other.row.snapshot_id);
  });
});

function bindingSnapshotFixture() {
  const result = approvedFixture();
  result.body.schema_version = '1.1';
  result.body.canonicalization_profile = 'analysis-nfc-capsules-v1';
  result.row.schema_version = '1.1';
  result.body.indicators = [];
  const { snapshot_id, created_at, review, ...content } = result.body;
  review.draft_digest = sha256(content);
  review.evidence_set_digest = sha256(
    [...content.citations].sort((a, b) => a.id.localeCompare(b.id)),
  );
  result.row.content_digest = sha256(result.body);
  expect(snapshot_id).toBe(result.row.snapshot_id);
  expect(created_at).toBeTruthy();
  return result;
}
const bindingCatalog = () => ({
  contract_version: 'case-integrated-template-catalog-v1',
  scope: reportContextFixture().detail.scope,
  items: ['full', 'server_only', 'client_only'].map((report_type) => ({
    report_type,
    template_identity: {
      kind: 'default',
      template_key: 'integrated-exact-' + report_type + '-v2',
      template_sha256: sha256(report_type),
      pack_id: null,
      pack_version: null,
      renderer_version: 'integrated-exact-v2',
    },
  })),
});
const bindingTemplatePath = `/cases/${id(10)}/reporting/integrated-templates`;
const bindingPostPath = `${contextCreatePath}/${id(86)}/bindings`;
const bindingInput = {
  report_type: 'full',
  audience: 'internal',
  language: source.language,
  variant_omission_reason: 'Explicit full approved content selected',
};
const bindingReceipt = {
  binding_id: id(120),
  report_context_id: id(86),
  binding_digest: 'f'.repeat(64),
  revision: 1,
  status: 'proposed',
};

async function selectBindingInputs(h) {
  await selected(h);
  await openForContext(h);
  await openAssociationContext(h);
  await h.controller.refreshReportTemplates();
  await h.controller.refreshReportAssociations();
  await h.controller.openReportAssociation(listedAssociation(h));
  h.controller.addReportBindingAssociation();
}
describe('report binding workspace', () => {
  it('creates a pinned full binding with all approved content and preserves the open snapshot', async () => {
    const h = harness(),
      snapshot = bindingSnapshotFixture(),
      context = reportContextFixture();
    const association = associationFixture(snapshot, 'accepted'),
      posts = [];
    useApprovedFixtures(
      h,
      (path, init) => {
        if (path === contextIndexPath) return response(contextPage([context.header]));
        if (path === contextViewPath(context)) return response(context.detail);
        if (path === bindingTemplatePath) return response(bindingCatalog());
        if (path === associationIndex) return response(associationPage([association.header]));
        if (path === associationDetail(association)) return response(association.detail);
        if (path === bindingPostPath) {
          posts.push(init);
          return response(bindingReceipt);
        }
        return undefined;
      },
      [snapshot],
    );
    await selectBindingInputs(h);
    expect(contextState(h).reportBindingAssociations).toHaveLength(1);
    await h.controller.createReportBinding(bindingInput);
    expect(posts).toHaveLength(1);
    const command = JSON.parse(posts[0].body);
    expect(command).toMatchObject({
      contract_version: 'binding.integrated.create.v2',
      report_context_id: id(86),
      context_revision: 1,
      expected_authority_digest: context.header.authority_digest,
      snapshot_id: id(40),
      expected_content_digest: snapshot.row.content_digest,
      association_decision_ids: [id(95)],
      report_type: 'full',
      requested_template_identity: bindingCatalog().items[0].template_identity,
      selection: {
        snapshot_id: id(40),
        selected_claim_ids: snapshot.body.claims.map((v) => v.id),
        selected_indicator_ids: [],
        selected_citation_ids: snapshot.body.citations.map((v) => v.id),
      },
    });
    expect(contextState(h).reportBindingPending).toBeNull();
    expect(contextState(h).reportBindingReceipt).toMatchObject({
      binding_id: id(120),
      revision_decimal: '1',
    });
    expect(approvedState(h).value.snapshot_id).toBe(id(40));
    expect(contextState(h).reportContextDetail.value.report_context_id).toBe(id(86));
  });
  it('retains original binding recovery through reconnect and blocks other mutations until exact replay', async () => {
    const h = harness(),
      snapshot = bindingSnapshotFixture(),
      context = reportContextFixture();
    const association = associationFixture(snapshot, 'accepted'),
      posts = [];
    useApprovedFixtures(
      h,
      (path, init) => {
        if (path === contextIndexPath) return response(contextPage([context.header]));
        if (path === contextViewPath(context)) return response(context.detail);
        if (path === bindingTemplatePath) return response(bindingCatalog());
        if (path === associationIndex) return response(associationPage([association.header]));
        if (path === associationDetail(association)) return response(association.detail);
        if (path === bindingPostPath) {
          posts.push({ body: init.body, headers: init.headers });
          if (posts.length === 1) throw Error('Lost successful binding response');
          return response(bindingReceipt);
        }
        return undefined;
      },
      [snapshot],
    );
    await selectBindingInputs(h);
    await h.controller.createReportBinding(bindingInput);
    expect(posts).toHaveLength(1);
    expect(contextState(h).reportBindingPending).not.toBeNull();
    expect([...h.data.values()].join('\n')).not.toContain(bindingInput.variant_omission_reason);
    await h.controller.saveReportContext(contextInput(context));
    expect(h.fetcher.mock.calls.map(([path]) => path)).not.toContain(contextSavePath(context));
    await selectBindingInputs(h);
    await h.controller.replayReportBinding({ ...bindingInput, audience: 'customer' });
    expect(posts).toHaveLength(1);
    await h.controller.replayReportBinding(bindingInput);
    expect(posts).toEqual([posts[0], posts[0]]);
    expect(contextState(h).reportBindingPending).toBeNull();
    expect(contextState(h).reportBindingReceipt.binding_id).toBe(id(120));
  });
  it('reuses the exact standalone binding command and withholds a mismatched preview', async () => {
    let denyPreview = true;
    const ackPosts = [];
    const exportPosts = [];
    let statusReads = 0;
    const downloads = [];
    let downloadMode = 'lost-then-ok';
    const previewDigest = createHash('sha256').update(new Uint8Array(512).fill(4)).digest('hex');
    const h = harness();
    const snapshot = bindingSnapshotFixture();
    const posts = [];
    const base = `/cases/${id(10)}`;
    const pack = {
      kind: 'pack',
      pack_id: 'sample',
      pack_version: '1.0.0',
      renderer_version: 'malware-analysis-v2',
      template_key: `rptpack:sample:1.0.0:${'a'.repeat(64)}`,
      template_sha256: 'b'.repeat(64),
    };
    useApprovedFixtures(
      h,
      (path, init) => {
        if (path === base + '/reporting/standalone-packs') {
          return response({
            contract_version: 'case-standalone-pack-catalog-v1',
            scope: { workspace_id: workspace, customer_id: customer, case_id: id(10) },
            items: [pack],
          });
        }
        if (path === base + '/native-artifacts/' + id(180) + '/preview') {
          expect(init.headers.Range).toBe('bytes=0-511');
          expect(init.headers['If-Match']).toBe(`"native-v1.2.${previewDigest}"`);
          const bytes = new Uint8Array(512).fill(denyPreview ? 5 : 4);
          const result = response(null, 206, bytes);
          result.headers.set('etag', init.headers['If-Match']);
          result.headers.set('cache-control', 'no-store');
          result.headers.set('content-range', 'bytes 0-511/512');
          result.headers.set(
            'content-type',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          );
          return result;
        }
        if (path === base + '/native-artifacts/' + id(180) + '/preview-acknowledgements') {
          ackPosts.push(init);
          const command = JSON.parse(init.body);
          const rejected = ackPosts.length === 1;
          const result = response({
            acknowledgement_id: id(181),
            scope: { workspace_id: workspace, customer_id: customer, case_id: id(10) },
            principal_id: id(5),
            artifact_id: command.artifact_id,
            artifact_revision: command.expected_revision,
            artifact_sha256: rejected ? '0'.repeat(64) : command.expected_artifact_sha256,
            artifact_size_bytes: 512,
            manifest_digest: command.expected_manifest_digest,
            binding_id: command.expected_binding_id,
            binding_digest: command.expected_binding_digest,
            report_context_id: command.expected_report_context_id,
            context_revision: command.expected_context_revision,
            snapshot_id: command.expected_snapshot_id,
            snapshot_content_digest: command.expected_snapshot_content_digest,
            pack_archive_sha256: command.expected_pack_archive_sha256,
            template_sha256: command.expected_template_sha256,
            request_id: init.headers['X-Request-ID'],
            acknowledged_at: '2026-10-20T00:00:00.000000Z',
            contract_version: 'artifact.native.preview_ack.v2',
            statement: command.statement,
            candidate_only: true,
            release_certified: false,
          });
          result.headers.set('etag', init.headers['If-Match']);
          result.headers.set('cache-control', 'no-store');
          return result;
        }
        if (path === base + '/native-artifacts/' + id(180) + '/export-requests') {
          exportPosts.push(init);
          if (exportPosts.length === 1) return Promise.reject(new Error('Lost export response'));
          const result = response(
            {
              export_id: id(182),
              acknowledgement_id: id(181),
              artifact_id: id(180),
              artifact_sha256: previewDigest,
              approval_id: id(183),
            },
            202,
          );
          result.headers.set('cache-control', 'no-store');
          result.headers.set('x-request-id', init.headers['X-Request-ID']);
          return result;
        }
        if (path === base + '/native-exports/' + id(182) + '/download') {
          downloads.push(init);
          expect(init.headers.Range).toBe('bytes=0-65535');
          expect(init.headers['If-Match']).toBe(`"standalone-export-v1.${previewDigest}"`);
          if (downloadMode === 'lost-then-ok' && downloads.length === 1)
            return Promise.reject(new Error('Lost download response'));
          if (downloadMode === 'revoked') return response({ code: 'EXPORT_DOWNLOAD_REVOKED' }, 410);
          const bytes = new Uint8Array(512).fill(downloadMode === 'corrupt' ? 9 : 4);
          const result = response(null, 206, bytes);
          result.headers.set('etag', init.headers['If-Match']);
          result.headers.set('cache-control', 'no-store');
          result.headers.set('content-range', 'bytes 0-511/512');
          result.headers.set('content-length', '512');
          result.headers.set(
            'content-type',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          );
          return result;
        }
        if (
          path === base + '/native-exports' ||
          path === base + '/native-exports?after=' + id(182)
        ) {
          const item = {
            export_id: id(182),
            artifact_id: id(180),
            artifact_sha256: previewDigest,
            status: 'completed',
            completed_at: '2026-10-20T00:01:00Z',
            queued_at: '2026-10-20T00:00:00Z',
            audience: 'internal',
          };
          const nextPage = path.includes('?');
          const result = response({
            scope: { workspace_id: workspace, customer_id: customer, case_id: id(10) },
            items: nextPage ? [] : [item],
            next_after: nextPage ? null : id(182),
          });
          result.headers.set('cache-control', 'no-store');
          return result;
        }
        if (path === base + '/native-exports/' + id(182) + '/metadata') {
          statusReads++;
          const result = response({
            export_id: id(182),
            artifact_id: id(180),
            artifact_sha256: statusReads === 1 ? '0'.repeat(64) : previewDigest,
            status: 'completed',
            completed_at: '2026-10-20T00:01:00.000000Z',
          });
          result.headers.set('cache-control', 'no-store');
          return result;
        }
        if (path === base + '/standalone-artifacts') {
          const sha = previewDigest;
          const result = response({
            scope: { workspace_id: workspace, customer_id: customer, case_id: id(10) },
            requester_id: id(5),
            artifact_id: id(180),
            binding_id: bindingReceipt.binding_id,
            binding_digest: bindingReceipt.binding_digest,
            report_context_id: bindingReceipt.report_context_id,
            context_revision: 1,
            snapshot_id: snapshot.row.snapshot_id,
            snapshot_content_digest: snapshot.row.content_digest,
            pack_archive_sha256: 'a'.repeat(64),
            template_sha256: pack.template_sha256,
            manifest_digest: 'd'.repeat(64),
            artifact_sha256: sha,
            artifact_size_bytes: 512,
            created_at: '2026-10-20T00:00:00.000000Z',
            revision: 2,
            status: 'available',
            integrity_outcome: 'verified',
            cancel_generation: 0,
            deletion_epoch: 0,
            expires_at: null,
            candidate_only: true,
            release_certified: false,
          });
          result.headers.set('etag', `"native-v1.2.${sha}"`);
          result.headers.set('cache-control', 'no-store');
          return result;
        }
        if (path === base + '/standalone-bindings') {
          posts.push(init);
          if (posts.length === 1) return Promise.reject(new Error('Lost response'));
          return response(bindingReceipt);
        }
        return undefined;
      },
      [snapshot, approvedFixture(41)],
    );
    await selected(h);
    await openForContext(h);
    await h.controller.refreshStandalonePacks();
    await h.controller.createStandaloneBinding('internal');
    expect(contextState(h).standaloneBindingError).toContain('Retry');
    await h.controller.createStandaloneBinding('internal');
    expect(posts).toHaveLength(2);
    expect(posts[1].body).toBe(posts[0].body);
    expect(posts[1].headers['Idempotency-Key']).toBe(posts[0].headers['Idempotency-Key']);
    expect(JSON.parse(posts[0].body)).toMatchObject({
      snapshot_id: snapshot.row.snapshot_id,
      expected_content_digest: snapshot.row.content_digest,
      requested_template_identity: pack,
      audience: 'internal',
    });
    expect(contextState(h).standaloneBindingReceipt.binding_id).toBe(bindingReceipt.binding_id);
    await h.controller.createStandaloneArtifact();
    expect(contextState(h).standaloneArtifact.value.artifact_id).toBe(id(180));
    await h.controller.loadStandalonePreview();
    expect(contextState(h).standalonePreview.status).toBe('error');
    expect(contextState(h).standalonePreview.value).toBeNull();
    denyPreview = false;
    await h.controller.loadStandalonePreview();
    expect(contextState(h).standalonePreview.value.bytes).toEqual(new Uint8Array(512).fill(4));
    await h.controller.requestStandaloneExport('Incident report');
    expect(exportPosts).toHaveLength(0);
    await h.controller.acknowledgeStandalonePreview(false);
    expect(ackPosts).toHaveLength(0);
    await h.controller.acknowledgeStandalonePreview(true);
    expect(contextState(h).standaloneAck.status).toBe('error');
    await h.controller.acknowledgeStandalonePreview(true);
    expect(ackPosts).toHaveLength(2);
    expect(ackPosts[1].body).toBe(ackPosts[0].body);
    expect(ackPosts[1].headers['Idempotency-Key']).toBe(ackPosts[0].headers['Idempotency-Key']);
    expect(contextState(h).standaloneAck.value.acknowledgement_id).toBe(id(181));
    await h.controller.requestStandaloneExport('Incident report');
    expect(contextState(h).standaloneExport.status).toBe('error');
    await h.controller.requestStandaloneExport('Incident report');
    expect(exportPosts).toHaveLength(2);
    expect(exportPosts[1].body).toBe(exportPosts[0].body);
    expect(exportPosts[1].headers['Idempotency-Key']).toBe(
      exportPosts[0].headers['Idempotency-Key'],
    );
    expect(JSON.parse(exportPosts[1].body)).toMatchObject({
      acknowledgement_id: id(181),
      artifact_id: id(180),
      artifact_revision: 2,
      artifact_sha256: previewDigest,
      audience: 'internal',
      purpose: 'Incident report',
    });
    expect(contextState(h).standaloneExport.value.receipt.export_id).toBe(id(182));
    await h.controller.refreshStandaloneExport();
    expect(contextState(h).standaloneExport.status).toBe('error');
    expect(contextState(h).standaloneExport.value.detail).toBeNull();
    await h.controller.refreshStandaloneExport();
    expect(contextState(h).standaloneExport.value.detail.status).toBe('completed');
    await h.controller.openApprovedAnalysis(approvedRow(h, 1));
    expect(contextState(h).standaloneBindingReceipt).toBeNull();
    expect(contextState(h).standaloneArtifact.value).toBeNull();
    expect(contextState(h).standalonePreview.value).toBeNull();
    expect(contextState(h).standaloneExport.value).toBeNull();
    await h.controller.loadStandaloneExportHistory();
    expect(contextState(h).standaloneExportHistory.value.items[0]).toMatchObject({
      export_id: id(182),
      status: 'completed',
    });
    // A lost range response is re-read once with a fresh request.
    await h.controller.loadStandaloneExportDownload(id(182));
    expect(downloads).toHaveLength(2);
    expect(contextState(h).standaloneExportDownload).toMatchObject({
      status: 'ready',
      value: { export_id: id(182), artifact_sha256: previewDigest, verified: true },
    });
    expect(contextState(h).standaloneExportDownload.value.bytes).toEqual(
      new Uint8Array(512).fill(4),
    );
    // Bytes that do not match the completed SHA-256 are never released.
    downloadMode = 'corrupt';
    await h.controller.loadStandaloneExportDownload(id(182));
    expect(contextState(h).standaloneExportDownload.status).toBe('error');
    expect(contextState(h).standaloneExportDownload.value.bytes).toBeUndefined();
    // Pack withdrawal or a retention/source change is a final refusal, not retried.
    downloadMode = 'revoked';
    const before = downloads.length;
    await h.controller.loadStandaloneExportDownload(id(182));
    expect(downloads).toHaveLength(before + 1);
    expect(contextState(h).standaloneExportDownload.error).toContain('no longer available');
    // Unknown or queued exports never issue a download request.
    await h.controller.loadStandaloneExportDownload(id(199));
    expect(downloads).toHaveLength(before + 1);
    await h.controller.loadStandaloneExportHistory(true);
    expect(contextState(h).standaloneExportHistory.value.items).toEqual([]);
  });

  it('ignores a standalone Pack catalog response after opening another approved analysis', async () => {
    const h = harness();
    const snapshot = bindingSnapshotFixture();
    const wait = deferred();
    const path = `/cases/${id(10)}/reporting/standalone-packs`;
    useApprovedFixtures(h, (request) => (request === path ? wait.promise : undefined), [
      snapshot,
      approvedFixture(41),
    ]);
    await selected(h);
    await openForContext(h);
    const reading = h.controller.refreshStandalonePacks();
    expect(contextState(h).standalonePacks.status).toBe('loading');
    await h.controller.openApprovedAnalysis(approvedRow(h, 1));
    wait.resolve(
      response({
        contract_version: 'case-standalone-pack-catalog-v1',
        scope: { workspace_id: workspace, customer_id: customer, case_id: id(10) },
        items: [],
      }),
    );
    await reading;
    expect(contextState(h).standalonePacks.status).toBe('idle');
  });

  it('discards binding choices and ignores an old catalog response when approved selection changes', async () => {
    const h = harness(),
      snapshot = bindingSnapshotFixture(),
      context = reportContextFixture(),
      wait = deferred();
    const association = associationFixture(snapshot, 'accepted');
    let delay = false;
    useApprovedFixtures(
      h,
      (path) => {
        if (path === contextIndexPath) return response(contextPage([context.header]));
        if (path === contextViewPath(context)) return response(context.detail);
        if (path === bindingTemplatePath) return delay ? wait.promise : response(bindingCatalog());
        if (path === associationIndex) return response(associationPage([association.header]));
        if (path === associationDetail(association)) return response(association.detail);
        return undefined;
      },
      [snapshot, approvedFixture(41)],
    );
    await selectBindingInputs(h);
    expect(contextState(h).reportBindingAssociations).toHaveLength(1);
    delay = true;
    const reading = h.controller.refreshReportTemplates();
    await h.controller.openApprovedAnalysis(approvedRow(h, 1));
    wait.resolve(response(bindingCatalog()));
    await reading;
    expect(contextState(h).reportBindingAssociations).toEqual([]);
    expect(contextState(h).reportTemplates.value).toBeNull();
    expect(approvedState(h).value.snapshot_id).toBe(id(41));
  });
});

const bindingRecoveryRecord = () => ({
  contract_version: 'report-binding-pending-v1',
  origin: 'https://workspace.test',
  workspace_id: workspace,
  principal_id: id(5),
  customer_id: customer,
  case_id: id(10),
  snapshot_id: id(40),
  snapshot_content_digest: approvedFixture().row.content_digest,
  report_context_id: id(86),
  context_revision_decimal: '1',
  context_digest: reportContextFixture().header.context_digest,
  context_authority_digest: reportContextFixture().header.authority_digest,
  decision_set_sha256: 'a'.repeat(64),
  report_type: 'full',
  template_identity_sha256: 'b'.repeat(64),
  request_id: id(121),
  idempotency_key: id(122),
  body_sha256: 'c'.repeat(64),
});
describe('association and binding recovery lane', () => {
  it('blocks association replay when binding recovery appeared after the first submission', async () => {
    const h = harness(),
      f = reportContextFixture(),
      a = associationFixture(),
      posts = [];
    useApprovedFixtures(h, (path, init) => {
      if (path === contextIndexPath) return response(contextPage([f.header]));
      if (path === contextViewPath(f)) return response(f.detail);
      if (path === associationCreate) {
        posts.push(init.body);
        throw Error('Synthetic response loss');
      }
      return undefined;
    });
    await selected(h);
    await openForContext(h);
    await openAssociationContext(h);
    await h.controller.proposeReportAssociation(a.proposalInput);
    expect(posts).toHaveLength(1);
    h.data.set('report-binding-pending-v1', JSON.stringify(bindingRecoveryRecord()));
    await h.controller.replayReportAssociation(a.proposalInput);
    expect(posts).toHaveLength(1);
    expect(contextState(h).reportAssociationPending).not.toBeNull();
    expect(contextState(h).reportBindingPending).not.toBeNull();
  });
  it('rechecks the binding recovery slot after asynchronous association preparation', async () => {
    let inject = false,
      h;
    h = harness({
      hashBytes: async (value) => {
        if (inject) {
          h.data.set('report-binding-pending-v1', JSON.stringify(bindingRecoveryRecord()));
          inject = false;
        }
        return createHash('sha256').update(value).digest('hex');
      },
    });
    const f = reportContextFixture(),
      a = associationFixture(),
      posts = [];
    useApprovedFixtures(h, (path, init) => {
      if (path === contextIndexPath) return response(contextPage([f.header]));
      if (path === contextViewPath(f)) return response(f.detail);
      if (path === associationCreate) {
        posts.push(init.body);
        return response(a.receipt);
      }
      return undefined;
    });
    await selected(h);
    await openForContext(h);
    await openAssociationContext(h);
    inject = true;
    await h.controller.proposeReportAssociation(a.proposalInput);
    expect(posts).toHaveLength(0);
    expect(contextState(h).reportBindingPending).not.toBeNull();
  });
});

function candidateControllerFixture() {
  const snapshot = bindingSnapshotFixture(),
    context = reportContextFixture();
  const association = associationFixture(snapshot, 'accepted');
  const binding = {
    schema_version: '1.1',
    binding_id: id(120),
    workspace_id: workspace,
    customer_id: customer,
    report_context_id: id(86),
    report_context_revision: 1,
    snapshot_refs: [
      {
        snapshot_id: snapshot.row.snapshot_id,
        case_id: id(10),
        content_digest: snapshot.row.content_digest,
      },
    ],
    output_mode: 'integrated',
    audience: 'internal',
    report_type: 'full',
    asset_links: [
      {
        snapshot_id: snapshot.row.snapshot_id,
        asset_id: id(87),
        relation: 'relevant_to',
        supporting_citation_ids: association.detail.supporting_citation_ids,
        reviewer_id: id(6),
        association_decision_id: id(95),
      },
    ],
    selection: [
      {
        snapshot_id: snapshot.row.snapshot_id,
        selected_claim_ids: snapshot.body.claims.map((v) => v.id),
        selected_indicator_ids: [],
        selected_citation_ids: snapshot.body.citations.map((v) => v.id),
        narrative_variant_id: null,
        omissions: snapshot.body.narrative_variants.map((v) => ({
          kind: 'variant',
          id: v.variant_id,
          reason: 'Explicit omission for this view',
        })),
      },
    ],
    include_case_appendix: false,
    template_identity: bindingCatalog().items[0].template_identity,
    renderer_contract_version: '1.1',
    language: snapshot.body.language,
    attribution_policy_refs: [],
    context_narratives: [],
    context_approval: null,
    binding_contract_version: 'integrated-exact-binding-v2',
    inventory_context_digest: context.header.context_digest,
    authority_digest: context.header.authority_digest,
  };
  const header = {
    binding_id: id(120),
    report_context_id: id(86),
    revision_decimal: '1',
    report_context_revision_decimal: '1',
    current_context_revision_decimal: '1',
    binding_digest: sha256(binding),
    recorded_status: 'proposed',
    snapshot_id: snapshot.row.snapshot_id,
    content_digest: snapshot.row.content_digest,
    schema_version: '1.1',
    binding_contract_version: 'integrated-exact-binding-v2',
    report_type: 'full',
  };
  // Binary transport fixture only; document rendering has separate integration coverage.
  const payload = new Uint8Array([0x50, 0x4b, 0, 0xff, 13, 10]);
  const metadata = {
    artifact_id: id(130),
    requester_id: id(5),
    binding_id: id(120),
    binding_digest: header.binding_digest,
    report_context_id: id(86),
    context_revision: 1,
    inventory_context_digest: binding.inventory_context_digest,
    authority_digest: binding.authority_digest,
    snapshot_id: snapshot.row.snapshot_id,
    snapshot_content_digest: snapshot.row.content_digest,
    report_type: 'full',
    template_identity: binding.template_identity,
    artifact_sha256: createHash('sha256').update(payload).digest('hex'),
    artifact_size_bytes: payload.length,
    manifest_digest: 'a'.repeat(64),
    render_request_digest: 'b'.repeat(64),
    projection_digest: 'c'.repeat(64),
    candidate_only: true,
    release_certified: false,
    scope: context.detail.scope,
    created_at: '2027-01-01T00:00:00Z',
    status: 'available',
    revision: 1,
    cancel_generation: 0,
    deletion_epoch: 0,
    integrity_outcome: 'verified',
    expires_at: '2028-01-01T00:00:00Z',
  };
  const etag = '"integrated-exact-v2.1.' + metadata.artifact_sha256 + '"';
  const indexPath = '/cases/' + id(10) + '/reporting/report-bindings?limit=25';
  const detailPath =
    '/cases/' +
    id(10) +
    '/reporting/report-bindings/' +
    id(120) +
    '?binding_digest=' +
    header.binding_digest;
  const artifactPath = '/cases/' + id(10) + '/integrated-exact-artifacts/' + id(130);
  const registerPath = '/cases/' + id(10) + '/integrated-exact-artifacts';
  const privateResponse = () => {
    const r = response(metadata);
    r.headers.set('cache-control', 'no-store');
    r.headers.set('etag', etag);
    return r;
  };
  const chunk = () => {
    const r = response(null, 206, payload);
    r.headers = new Headers({
      'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'cache-control': 'no-store',
      etag,
      'content-range': 'bytes 0-5/6',
      'content-length': '6',
    });
    return r;
  };
  const ack = (requestId) => {
    const {
      requester_id,
      created_at,
      status,
      revision,
      cancel_generation,
      deletion_epoch,
      integrity_outcome,
      expires_at,
      ...pins
    } = metadata;
    void requester_id;
    void created_at;
    void status;
    void cancel_generation;
    void deletion_epoch;
    void integrity_outcome;
    void expires_at;
    return {
      ...pins,
      acknowledgement_id: id(131),
      principal_id: id(5),
      artifact_revision: revision,
      request_id: requestId,
      acknowledged_at: '2027-01-01T00:00:00Z',
      authorization_deadline: '2027-01-01T01:00:00Z',
      policy_epoch: 1,
      contract_version: 'artifact.integrated_exact.preview_ack.v2',
      statement: 'acknowledge-exact-integrated-candidate-v2',
    };
  };
  const route = (path) => {
    if (path === indexPath)
      return response({
        contract_version: 'case-report-binding-index-page-v1',
        scope: context.detail.scope,
        items: [header],
        next_after: null,
      });
    if (path === detailPath)
      return response({
        contract_version: 'case-report-binding-detail-v1',
        scope: context.detail.scope,
        header,
        binding,
      });
    if (path === artifactPath + '/metadata') return privateResponse();
    if (path === artifactPath + '/preview') return chunk();
    return undefined;
  };
  return {
    snapshot,
    context,
    header,
    binding,
    payload,
    metadata,
    etag,
    indexPath,
    detailPath,
    artifactPath,
    registerPath,
    privateResponse,
    chunk,
    ack,
    route,
  };
}
async function openCandidateBinding(h) {
  await selected(h);
  await openForContext(h);
  await h.controller.refreshReportBindings();
  const row = contextState(h).reportBindings.items[0];
  expect(row).toBeDefined();
  await h.controller.openReportBinding(row);
  expect(contextState(h).reportBindingDetail.status).toBe('ready');
}
describe('exact report candidate controller', () => {
  it('registers only explicitly, verifies binary bytes, and requires inspection before ACK including a historical receipt', async () => {
    const h = harness(),
      f = candidateControllerFixture(),
      posts = [];
    useApprovedFixtures(
      h,
      (path, init) => {
        if (init.method === 'POST') {
          posts.push({ path, body: init.body, headers: init.headers });
          if (path === f.registerPath) return response(f.metadata);
          if (path === f.artifactPath + '/preview-acknowledgements')
            return response(f.ack(id(999)));
        }
        return f.route(path);
      },
      [f.snapshot],
    );
    await openCandidateBinding(h);
    expect(posts).toHaveLength(0);
    expect(contextState(h).reportCandidateRecovery).toBe('ready');
    await h.controller.prepareReportCandidate();
    expect(posts).toHaveLength(1);
    expect(contextState(h).reportCandidatePending).toBeNull();
    expect(contextState(h).reportCandidateMetadata.status).toBe('ready');
    await h.controller.acknowledgeReportCandidate(true);
    expect(posts).toHaveLength(1);
    await h.controller.refreshReportCandidateMetadata();
    await h.controller.loadReportCandidatePreview();
    expect(contextState(h).reportCandidatePreview.value.bytes).toEqual(f.payload);
    expect(contextState(h).reportCandidatePreview.value.verified).toBe(true);
    const read = h.fetcher.mock.calls.find(([path]) => path === f.artifactPath + '/preview');
    expect(read[1].headers.Range).toBe('bytes=0-5');
    expect(read[1].headers['If-Match']).toBe(f.etag);
    await h.controller.acknowledgeReportCandidate(false);
    expect(posts).toHaveLength(1);
    await h.controller.acknowledgeReportCandidate(true);
    expect(posts).toHaveLength(2);
    expect(contextState(h).error).toBe('');
    expect(contextState(h).reportCandidatePending).toBeNull();
    expect(contextState(h).reportCandidateAcknowledgement.request_id).toBe(id(999));
    for (const post of posts) {
      expect(post.headers['Idempotency-Key']).toBe(post.headers['X-Request-ID']);
      if (post.path === f.registerPath)
        expect(JSON.parse(post.body).request_id).toBe(post.headers['X-Request-ID']);
    }
    expect(h.data.has('report-candidate-pending-v1')).toBe(false);
  });
  it('recovers a lost registration with exact body and key and keeps its slot when binding recovery is discarded', async () => {
    const h = harness(),
      f = candidateControllerFixture(),
      posts = [];
    useApprovedFixtures(
      h,
      (path, init) => {
        if (path === f.registerPath) {
          posts.push(init);
          if (posts.length === 1) throw Error('Synthetic response loss');
          return response(f.metadata);
        }
        return f.route(path);
      },
      [f.snapshot],
    );
    await openCandidateBinding(h);
    await h.controller.prepareReportCandidate();
    const saved = h.data.get('report-candidate-pending-v1');
    expect(saved).toBeTruthy();
    expect(saved).not.toContain('asset_links');
    h.controller.discardReportBinding();
    expect(h.data.get('report-candidate-pending-v1')).toBe(saved);
    await h.controller.connect();
    expect(JSON.stringify(contextState(h).reportCandidatePending)).toBe(saved);
    await h.controller.select(contextState(h).cases.items[0]);
    await openForContext(h);
    await h.controller.openReportCandidateRecovery();
    expect(contextState(h).reportBindingDetail.status).toBe('ready');
    await h.controller.prepareReportCandidate();
    expect(posts).toHaveLength(1);
    await h.controller.replayReportCandidate();
    expect(posts).toHaveLength(2);
    expect(posts[1].body).toBe(posts[0].body);
    expect(posts[1].headers['Idempotency-Key']).toBe(posts[0].headers['Idempotency-Key']);
    expect(contextState(h).reportCandidatePending).toBeNull();
  });
  it('ignores a late preview after changing the approved snapshot and clears ACK and bytes after metadata denial', async () => {
    const h = harness(),
      f = candidateControllerFixture(),
      waiting = deferred();
    let late = false,
      deny = false;
    useApprovedFixtures(
      h,
      (path) => {
        if (path === f.registerPath) return response(f.metadata);
        if (path === f.artifactPath + '/metadata' && deny) return response({}, 403);
        if (path === f.artifactPath + '/preview' && late) return waiting.promise;
        return f.route(path);
      },
      [f.snapshot, approvedFixture(41)],
    );
    await openCandidateBinding(h);
    await h.controller.prepareReportCandidate();
    await h.controller.refreshReportCandidateMetadata();
    await h.controller.loadReportCandidatePreview();
    expect(contextState(h).reportCandidatePreview.status).toBe('ready');
    deny = true;
    await h.controller.refreshReportCandidateMetadata();
    expect(contextState(h).reportCandidateMetadata.status).toBe('unavailable');
    expect(contextState(h).reportCandidatePreview.value).toBeNull();
    expect(contextState(h).reportCandidateAcknowledgement).toBeNull();
    deny = false;
    await h.controller.refreshReportCandidateMetadata();
    late = true;
    const reading = h.controller.loadReportCandidatePreview();
    await h.controller.openApprovedAnalysis(approvedRow(h, 1));
    waiting.resolve(f.chunk());
    await reading;
    expect(contextState(h).reportCandidatePreview.status).toBe('idle');
    expect(contextState(h).reportCandidateMetadata.value).toBeNull();
    expect(contextState(h).reportCandidateReceipt).toBeNull();
  });
});

it('replays lost export intent after reconnect and exposes only verified final bytes', async () => {
  const h = harness(),
    f = candidateControllerFixture(),
    c = h.controller,
    posts = [];
  const base = '/cases/' + id(10) + '/integrated-exact-exports',
    exportId = id(149);
  const use = { audience: 'internal', purpose: 'Case review', retry_of_export_id: null };
  const m = f.metadata,
    when = '2027-01-01T00:00:00Z';
  const pins = {
    export_id: exportId,
    artifact_id: m.artifact_id,
    artifact_revision: m.revision,
    artifact_sha256: m.artifact_sha256,
    report_type: m.report_type,
    candidate_only: true,
    release_certified: false,
  };
  const ready = {
    ...pins,
    contract_version: 'integrated-exact-export-status-v1',
    status: 'ready',
    state_revision: 3,
    grant_status: 'expired',
    original_authorization_deadline: when,
    created_at: when,
    observed_at: when,
    attempt_no: 1,
    max_attempts: 3,
    next_available_at: when,
    ready_at: when,
    acceptance_kind: 'ordinary',
  };
  const clean = (value, status) => {
    const r = response(value, status);
    r.headers.set('cache-control', 'no-store');
    return r;
  };
  let denied = false;
  useApprovedFixtures(
    h,
    (path, init) => {
      if (path === f.registerPath) return response(m);
      if (path === f.artifactPath + '/preview-acknowledgements') return response(f.ack(id(999)));
      if (path === f.artifactPath + '/export-requests') {
        posts.push(init);
        if (posts.length === 1) throw Error('Synthetic response loss');
        return clean(
          {
            ...pins,
            contract_version: 'integrated-exact-export-admission-receipt-v2',
            envelope_digest: 'c'.repeat(64),
            acknowledgement_id: id(131),
            render_request_digest: m.render_request_digest,
            projection_digest: m.projection_digest,
            authorization_deadline: when,
          },
          202,
        );
      }
      if (path === base + '?limit=10')
        return clean({
          contract_version: 'integrated-exact-export-history-page-v1',
          as_of: when,
          observed_at: when,
          items: [ready],
          has_more: false,
          next_cursor: null,
          candidate_only: true,
          release_certified: false,
        });
      if (path === base + '/' + exportId + '/metadata')
        return denied ? response({}, 403) : clean(ready);
      if (path === base + '/' + exportId + '/download') {
        const r = f.chunk();
        r.headers.set('etag', '"integrated-exact-export-v1.3.' + m.artifact_sha256 + '"');
        return r;
      }
      return f.route(path);
    },
    [f.snapshot],
  );
  await openCandidateBinding(h);
  await c.requestReportExport(use);
  expect(posts).toHaveLength(0);
  await c.prepareReportCandidate();
  await c.loadReportCandidatePreview();
  await c.acknowledgeReportCandidate(true);
  await c.requestReportExport(use);
  expect(posts).toHaveLength(1);
  const saved = h.data.get('report-export-pending-v1');
  expect(saved).toBeTruthy();
  expect(saved).not.toContain(use.purpose);
  await c.connect();
  await c.select(contextState(h).cases.items[0]);
  await openForContext(h);
  await c.openReportExportRecovery();
  expect(contextState(h).reportCandidateMetadata.status).toBe('ready');
  expect(contextState(h).reportCandidateAcknowledgement).toBeNull();
  await c.replayReportExport({ ...use, purpose: 'Different purpose' });
  expect(posts).toHaveLength(1);
  await c.replayReportExport(use);
  expect(posts).toHaveLength(2);
  expect(posts[1].body).toBe(posts[0].body);
  expect(posts[1].headers['Idempotency-Key']).toBe(posts[0].headers['Idempotency-Key']);
  expect(contextState(h).reportExportReceipt?.export_id).toBe(exportId);
  expect(h.data.has('report-export-pending-v1')).toBe(false);
  expect(contextState(h).reportExportDownload.status).toBe('idle');
  await c.refreshReportExports();
  await c.openReportExport(contextState(h).reportExports.items[0]);
  expect(contextState(h).reportExportDetail.value?.grant_status).toBe('expired');
  await c.loadReportExportDownload();
  expect(contextState(h).reportExportDownload.value?.bytes).toEqual(f.payload);
  denied = true;
  await c.refreshReportExportStatus();
  expect(contextState(h).reportExportDetail.status).toBe('unavailable');
  expect(contextState(h).reportExportDownload.value).toBeNull();
});
