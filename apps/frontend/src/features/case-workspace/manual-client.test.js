import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceController } from './controller.js';
import { STORAGE_KEY, freezePending, makeAPI } from './protocol.js';
import { SUBJECT_STORAGE_KEY, freezeSubjectPending } from './subject-protocol.js';

const MANUAL_KEY = 'report-manual-evidence-pending-v1';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const origin = 'https://workspace.test';
const instant = Date.parse('2027-01-01T00:00:00Z');
const authScope = { origin, workspace_id: id(3), principal_id: id(5) };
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
const input = () => ({
  metadata: {
    source_name: 'Declared source',
    origin: 'analyst_file',
    import_label: 'Owned inert export',
    original_source_name: null,
    subject_sha256: null,
    attribution: null,
  },
  media_type: 'application/json',
  applicability_confirmed: true,
});
const content = new TextEncoder().encode('{"value":0.1,"text":"e\u0301"}\r\n');
const hexHash = async (bytes) =>
  Array.from(new Uint8Array(await webcrypto.subtle.digest('SHA-256', bytes)))
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('');
function file(bytes = content, reader) {
  return {
    size: bytes.byteLength,
    arrayBuffer: vi.fn(reader || (async () => bytes.slice().buffer)),
  };
}
function basis(policy_id = 'basis-A') {
  const rule = (decision) => ({
    decision,
    basis_ref: 'Reviewed source retention',
    max_duration_seconds_decimal: '86400',
    expires_at: null,
    reviewed_no_expiry: false,
    max_bytes_decimal: '20971520',
  });
  return {
    policy_id,
    policy_version_decimal: '9223372036854775807',
    policy_digest: 'a'.repeat(64),
    classification: 'internal',
    purpose: 'analysis',
    allowed_audiences: ['internal'],
    actions: [
      'derive',
      'external_export',
      'internal_export',
      'lookup',
      'model_send',
      'retain_raw',
    ].map((action) => ({
      action,
      decision: action === 'retain_raw' ? 'allowed' : 'denied',
      max_bytes_decimal: '20971520',
      destination_allowlist: [],
      evidence_ref: 'Reviewed contract',
      valid_until: '2029-01-01T00:00:00Z',
    })),
    reviewed_at: '2026-01-01T00:00:00Z',
    contract_ref: 'Recognizable source contract',
    revoked_at: null,
    controls: {
      controls_id: 'controls-A',
      version_decimal: '9007199254740993',
      body_digest: 'b'.repeat(64),
      reviewed_at: '2026-01-01T00:00:00Z',
      basis_ref: 'Reviewed source retention',
      raw: rule('allowed'),
      derived: rule('denied'),
    },
  };
}
function scopedPage(caseId, contract_version, extra) {
  return {
    contract_version,
    scope: { workspace_id: id(3), customer_id: id(2), case_id: caseId },
    items: [],
    next_after: null,
    ...extra,
  };
}
function response(data, status = 200, raw) {
  const bytes =
    raw instanceof Uint8Array ? raw : new TextEncoder().encode(raw ?? JSON.stringify(data));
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
      }),
    },
  };
}
function receipt(digest, overrides = {}) {
  const raw = JSON.stringify({
    evidence_id: id(70),
    capture_id: id(71),
    artifact_sha256: digest,
    envelope_digest: 'c'.repeat(64),
    availability: 'available',
    custody_revision: 'REVISION',
    deletion_epoch: 'EPOCH',
    expires_at: '2027-01-02T00:00:00Z',
    ...overrides,
  })
    .replace('"REVISION"', '9223372036854775807')
    .replace('"EPOCH"', '9007199254740993');
  return response(null, 200, raw);
}
function storage() {
  const data = new Map();
  return {
    data,
    getItem: vi.fn((key) => data.get(key) ?? null),
    setItem: vi.fn((key, value) => data.set(key, value)),
    removeItem: vi.fn((key) => data.delete(key)),
  };
}
const active = [];
afterEach(() => active.splice(0).forEach((c) => c.dispose()));
function harness(options = {}) {
  const store = options.storage || storage();
  let person = id(5),
    csrf = 'a'.repeat(43),
    cookieHook,
    sequence = 30,
    clock = instant,
    handler;
  const fetcher = vi.fn(async (path, init) => {
    if (handler) {
      const result = handler(path, init);
      if (result !== undefined) return result;
    }
    if (path === '/workspace/context')
      return response({
        contract_version: 'report-workspace-ui-context-v1',
        workspace_id: id(3),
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
        items: path.includes('case-start-profiles') ? [profile] : cases,
        next_after: null,
      });
    const caseId = path.split('/')[2];
    if (path.includes('/evidence/manual-bases'))
      return response(scopedPage(caseId, 'case-manual-bases-page-v1', { items: [basis()] }));
    if (path.includes('/evidence/custody'))
      return response(scopedPage(caseId, 'case-evidence-custody-page-v1'));
    if (path.includes('/subjects/'))
      return response(
        scopedPage(caseId, 'case-subject-page-v1', {
          kind: path.includes('/samples') ? 'samples' : 'analysis-units',
        }),
      );
    if (path === '/session/logout') return response(null, 204);
    if (init.method === 'POST') throw Error('Lost acknowledgement');
    throw Error(`Unexpected ${path}`);
  });
  const controller = createWorkspaceController({
    fetcher,
    storage: store,
    origin,
    cookie: () => (cookieHook ? cookieHook() : `__Host-analysis_csrf=${csrf}`),
    events: null,
    randomUUID: () => id(sequence++),
    now: () => clock,
    hashBytes: options.hashBytes || hexHash,
  });
  active.push(controller);
  return {
    controller,
    store,
    fetcher,
    handle: (fn) => {
      handler = fn;
    },
    setPerson: (v) => {
      person = v;
    },
    setCsrf: (v) => {
      csrf = v;
    },
    csrf: () => csrf,
    setCookieHook: (fn) => {
      cookieHook = fn;
    },
    setTime: (v) => {
      clock = v;
    },
  };
}
const posts = (h) =>
  h.fetcher.mock.calls.filter(([p, i]) => i.method === 'POST' && p.startsWith('/cases'));
const manualPosts = (h) => posts(h).filter(([p]) => p.endsWith('/manual-imports-v2'));
async function selectCase(h, index = 0) {
  await h.controller.select(h.controller.getSnapshot().cases.items[index]);
}
async function ready(h) {
  await h.controller.connect();
  await selectCase(h);
  await h.controller.refreshManualBases();
}
function choose(h) {
  h.controller.selectManualBasis(h.controller.getSnapshot().manualBases.items[0]);
}
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('manual evidence controller', () => {
  it('reads complete terms without mutation or automatic selection and accepts only current page row references', async () => {
    const h = harness();
    await ready(h);
    expect(h.controller.getSnapshot().manualBases.selected).toBeNull();
    await h.controller.createManualEvidence(input(), file());
    expect(posts(h)).toHaveLength(0);
    const row = h.controller.getSnapshot().manualBases.items[0];
    h.controller.selectManualBasis(structuredClone(row));
    expect(h.controller.getSnapshot().manualBases.selected).toBeNull();
    h.controller.selectManualBasis(row);
    expect(h.controller.getSnapshot().manualBases.selected).toBe(row);
    await h.controller.refreshManualBases();
    h.controller.selectManualBasis(row);
    expect(h.controller.getSnapshot().manualBases.selected).toBeNull();
    expect(h.controller.getSnapshot().manualBases.items[0].controls.derived.decision).toBe(
      'denied',
    );
    expect(posts(h)).toHaveLength(0);
  });

  it('sends exact file bytes with actual hash and frozen pins, keeping only bodyless recovery on loss', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    const selected = h.controller.getSnapshot().manualBases.selected;
    await h.controller.createManualEvidence(input(), file());
    const saved = h.store.getItem(MANUAL_KEY),
      pending = JSON.parse(saved);
    const sent = JSON.parse(manualPosts(h)[0][1].body);
    expect(manualPosts(h)).toHaveLength(1);
    expect(sent.contract_version).toBe('manual-evidence-capture-v2');
    expect(Array.from(Buffer.from(sent.body_base64, 'base64'))).toEqual(Array.from(content));
    expect(pending.artifact_sha256).toBe(await hexHash(content));
    expect(pending.artifact_size_bytes_decimal).toBe(String(content.length));
    expect(sent.basis).toEqual({
      policy_id: selected.policy_id,
      policy_version_decimal: selected.policy_version_decimal,
      policy_digest: selected.policy_digest,
      controls_id: selected.controls.controls_id,
      controls_version_decimal: selected.controls.version_decimal,
      controls_digest: selected.controls.body_digest,
    });
    expect(Object.keys(JSON.parse(pending.command)).sort()).toEqual([
      'basis',
      'contract_version',
      'media_type',
      'metadata',
    ]);
    expect(saved).not.toContain('body_base64');
    expect(saved).not.toContain(sent.body_base64);
    expect(h.controller.getSnapshot().manualPending).toBeTruthy();
    expect(JSON.stringify(h.controller.getSnapshot())).not.toContain(sent.body_base64);
    expect(manualPosts(h)[0][1].credentials).toBe('same-origin');
    expect(manualPosts(h)[0][1].headers['X-CSRF-Token']).toHaveLength(43);
  });

  it('requires explicit original case and exact file reselection to replay original command and keys after reload', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    await h.controller.createManualEvidence(input(), file());
    const original = manualPosts(h)[0],
      saved = h.store.getItem(MANUAL_KEY);
    const resumed = harness({ storage: h.store });
    await resumed.controller.connect();
    expect(resumed.controller.getSnapshot().manualPending).toBeTruthy();
    await resumed.controller.replayManualEvidence(file());
    expect(manualPosts(resumed)).toHaveLength(0);
    await selectCase(resumed, 1);
    await resumed.controller.replayManualEvidence(file());
    expect(manualPosts(resumed)).toHaveLength(0);
    await selectCase(resumed);
    await resumed.controller.replayManualEvidence(file(new TextEncoder().encode('different')));
    expect(manualPosts(resumed)).toHaveLength(0);
    expect(h.store.getItem(MANUAL_KEY)).toBe(saved);
    resumed.handle((path) =>
      path.endsWith('/manual-imports-v2') ? receipt(JSON.parse(saved).artifact_sha256) : undefined,
    );
    await resumed.controller.replayManualEvidence(file());
    const retry = manualPosts(resumed)[0];
    expect(retry[0]).toBe(original[0]);
    expect(retry[1].body).toBe(original[1].body);
    for (const key of ['Idempotency-Key', 'X-Request-ID'])
      expect(retry[1].headers[key]).toBe(original[1].headers[key]);
    expect(h.store.getItem(MANUAL_KEY)).toBeNull();
    expect(resumed.controller.getSnapshot().manualReceipt).toMatchObject({
      evidence_id: id(70),
      custody_revision_decimal: '9223372036854775807',
      deletion_epoch_decimal: '9007199254740993',
    });
    expect(resumed.controller.getSnapshot().evidence.items).toEqual([]);
    expect(resumed.fetcher.mock.calls.some(([p]) => p.includes('/evidence/custody'))).toBe(true);
  });

  it('locks before asynchronous file read and snapshots metadata instead of sending later caller mutations', async () => {
    const wait = deferred(),
      h = harness();
    await ready(h);
    choose(h);
    const submitted = input();
    const first = h.controller.createManualEvidence(
      submitted,
      file(content, () => wait.promise),
    );
    expect(h.controller.getSnapshot().sending).toBe(true);
    submitted.metadata.source_name = 'Changed while reading';
    const secondFile = file();
    await h.controller.createManualEvidence(input(), secondFile);
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Blocked case');
    await h.controller.registerSample({ sha256: 'd'.repeat(64), size_bytes: null, name: null });
    await selectCase(h, 1);
    expect(h.controller.getSnapshot().selected.case_id).toBe(id(10));
    expect(secondFile.arrayBuffer).not.toHaveBeenCalled();
    wait.resolve(content.slice().buffer);
    await first;
    expect(posts(h)).toHaveLength(1);
    expect(JSON.parse(manualPosts(h)[0][1].body).metadata.source_name).toBe('Declared source');
  });

  it.each(['refresh', 'error', 'expiry', 'auth', 'dispose'])(
    'invalidates asynchronous preparation after %s',
    async (transition) => {
      const wait = deferred(),
        hash = vi.fn(() => wait.promise),
        h = harness({ hashBytes: hash });
      await ready(h);
      choose(h);
      const operation = h.controller.createManualEvidence(input(), file());
      await vi.waitFor(() => expect(hash).toHaveBeenCalledTimes(1));
      if (transition === 'expiry') h.setTime(Date.parse('2028-01-01T00:00:01Z'));
      if (transition === 'auth')
        h.handle((p) => (p.includes('/manual-bases') ? response({}, 401) : undefined));
      if (transition === 'error')
        h.handle((p) => (p.includes('/manual-bases') ? response({}, 503) : undefined));
      if (transition === 'dispose') h.controller.dispose();
      else await h.controller.refreshManualBases();
      wait.resolve(await hexHash(content));
      await operation;
      expect(manualPosts(h)).toHaveLength(0);
      expect(h.store.getItem(MANUAL_KEY)).toBeNull();
      expect(h.controller.getSnapshot().manualBases.selected).toBeNull();
    },
  );

  it('rechecks saved recovery after hashing and does not POST changed storage', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    await h.controller.createManualEvidence(input(), file());
    const saved = h.store.getItem(MANUAL_KEY),
      wait = deferred();
    const hash = vi.fn(() => wait.promise),
      resumed = harness({ storage: h.store, hashBytes: hash });
    await resumed.controller.connect();
    await selectCase(resumed);
    const replay = resumed.controller.replayManualEvidence(file());
    await vi.waitFor(() => expect(hash).toHaveBeenCalledTimes(1));
    h.store.data.set(MANUAL_KEY, `${saved} `);
    wait.resolve(await hexHash(content));
    await replay;
    expect(manualPosts(resumed)).toHaveLength(0);
    expect(resumed.controller.getSnapshot().manualPending).toBeTruthy();
    expect(h.store.getItem(MANUAL_KEY)).toBe(`${saved} `);
  });

  it('does not remove recovery externally changed while POST awaits its receipt', async () => {
    const wait = deferred(),
      h = harness();
    await ready(h);
    choose(h);
    h.handle((p) => (p.endsWith('/manual-imports-v2') ? wait.promise : undefined));
    const sending = h.controller.createManualEvidence(input(), file());
    await vi.waitFor(() => expect(manualPosts(h)).toHaveLength(1));
    const saved = h.store.getItem(MANUAL_KEY),
      original = JSON.parse(saved);
    h.store.data.set(MANUAL_KEY, `${saved} `);
    wait.resolve(receipt(original.artifact_sha256));
    await sending;
    expect(h.store.getItem(MANUAL_KEY)).toBe(`${saved} `);
    expect(h.controller.getSnapshot().manualPending).toBeTruthy();
    expect(h.controller.getSnapshot().manualReceipt).toBeNull();
  });

  it.each(['expiry', 'dispose'])(
    'preserves frozen recovery when %s invalidates a pending response',
    async (transition) => {
      const wait = deferred(),
        h = harness();
      await ready(h);
      choose(h);
      h.handle((p) => (p.endsWith('/manual-imports-v2') ? wait.promise : undefined));
      const sending = h.controller.createManualEvidence(input(), file());
      await vi.waitFor(() => expect(manualPosts(h)).toHaveLength(1));
      const saved = h.store.getItem(MANUAL_KEY);
      if (transition === 'dispose') h.controller.dispose();
      else {
        h.setTime(Date.parse('2028-01-01T00:00:01Z'));
        await h.controller.refreshManualBases();
      }
      wait.resolve(receipt(JSON.parse(saved).artifact_sha256));
      await sending;
      expect(h.store.getItem(MANUAL_KEY)).toBe(saved);
      expect(h.controller.getSnapshot().manualReceipt).toBeNull();
      expect(h.controller.getSnapshot().manualBases.items).toEqual([]);
    },
  );

  it('does not read a file before explicit applicability confirmation', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    const unconfirmed = input(),
      source = file();
    unconfirmed.applicability_confirmed = false;
    await h.controller.createManualEvidence(unconfirmed, source);
    expect(source.arrayBuffer).not.toHaveBeenCalled();
    expect(manualPosts(h)).toHaveLength(0);
    expect(h.store.getItem(MANUAL_KEY)).toBeNull();
  });

  it.each([
    'raw-denied',
    'raw-unknown',
    'action-denied',
    'action-unknown',
    'revoked',
    'action-expired',
    'raw-expired',
    'missing-controls',
    'unreviewed-policy',
    'unreviewed-controls',
    'unknown-raw-term',
  ])('keeps known unusable %s terms readable without creating a new intent', async (variant) => {
    const h = harness(),
      terms = basis();
    const rawAction = terms.actions.find((a) => a.action === 'retain_raw');
    if (variant === 'raw-denied') terms.controls.raw.decision = 'denied';
    if (variant === 'raw-unknown') terms.controls.raw.decision = 'unknown';
    if (variant === 'action-denied') rawAction.decision = 'denied';
    if (variant === 'action-unknown') rawAction.decision = 'unknown';
    if (variant === 'revoked') terms.revoked_at = '2026-12-31T00:00:00Z';
    if (variant === 'action-expired') rawAction.valid_until = '2026-12-31T00:00:00Z';
    if (variant === 'raw-expired') terms.controls.raw.expires_at = '2026-12-31T00:00:00Z';
    if (variant === 'missing-controls') terms.controls = null;
    if (variant === 'unreviewed-policy') terms.reviewed_at = null;
    if (variant === 'unreviewed-controls') terms.controls.reviewed_at = null;
    if (variant === 'unknown-raw-term') terms.controls.raw.max_duration_seconds_decimal = null;
    h.handle((path) =>
      path.includes('/evidence/manual-bases')
        ? response(scopedPage(path.split('/')[2], 'case-manual-bases-page-v1', { items: [terms] }))
        : undefined,
    );
    await ready(h);
    choose(h);
    expect(h.controller.getSnapshot().manualBases.items).toHaveLength(1);
    const source = file();
    await h.controller.createManualEvidence(input(), source);
    expect(source.arrayBuffer).not.toHaveBeenCalled();
    expect(manualPosts(h)).toHaveLength(0);
    expect(h.store.getItem(MANUAL_KEY)).toBeNull();
    expect(h.controller.getSnapshot().manualPending).toBeNull();
  });

  it.each(['undefined', 'function', 'symbol', 'toJSON', 'getter'])(
    'rejects controller input with a hidden %s field before serialization or reading a file',
    async (variant) => {
      const h = harness();
      await ready(h);
      choose(h);
      const submitted = input(),
        source = file(),
        serializer = vi.fn(() => input()),
        accessor = vi.fn(() => submitted.metadata);
      if (variant === 'undefined') submitted.extra = undefined;
      if (variant === 'function') submitted.extra = () => 'dropped by JSON';
      if (variant === 'symbol') submitted[Symbol('hidden')] = 'dropped by JSON';
      if (variant === 'toJSON') submitted.toJSON = serializer;
      if (variant === 'getter') {
        const metadata = submitted.metadata;
        accessor.mockImplementation(() => metadata);
        Object.defineProperty(submitted, 'metadata', { enumerable: true, get: accessor });
      }
      await h.controller.createManualEvidence(submitted, source);
      expect(source.arrayBuffer).not.toHaveBeenCalled();
      expect(serializer).not.toHaveBeenCalled();
      expect(accessor).not.toHaveBeenCalled();
      expect(manualPosts(h)).toHaveLength(0);
      expect(h.store.getItem(MANUAL_KEY)).toBeNull();
    },
  );

  it('requires readable durable storage before sending and never replaces a failed saved intent', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    h.store.setItem.mockImplementation(() => {
      throw Error('blocked');
    });
    await h.controller.createManualEvidence(input(), file());
    expect(manualPosts(h)).toHaveLength(0);
    expect(h.controller.getSnapshot().manualRecovery).toBe('unavailable');
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Blocked');
    await h.controller.registerSample({ sha256: 'd'.repeat(64), size_bytes: null, name: null });
    expect(posts(h)).toHaveLength(0);
  });

  it('retains a committed but unconfirmed intent when storage removal fails', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    h.handle((p, init) =>
      p.endsWith('/manual-imports-v2')
        ? hexHash(new Uint8Array(Buffer.from(JSON.parse(init.body).body_base64, 'base64'))).then(
            (digest) => receipt(digest),
          )
        : undefined,
    );
    h.store.removeItem.mockImplementation((key) => {
      if (key !== MANUAL_KEY) h.store.data.delete(key);
    });
    await h.controller.createManualEvidence(input(), file());
    expect(manualPosts(h)).toHaveLength(1);
    expect(h.store.getItem(MANUAL_KEY)).toBeTruthy();
    expect(h.controller.getSnapshot().manualPending).toBeTruthy();
    expect(h.controller.getSnapshot().manualReceipt).toBeNull();
  });

  it('retains uncertain recovery on malformed or wrong-digest receipts without automatic retry', async () => {
    for (const reply of [response(null, 200, '{"evidence_id":"bad"}'), receipt('f'.repeat(64))]) {
      const h = harness();
      await ready(h);
      choose(h);
      h.handle((p) => (p.endsWith('/manual-imports-v2') ? reply : undefined));
      await h.controller.createManualEvidence(input(), file());
      expect(h.controller.getSnapshot().manualPending).toBeTruthy();
      expect(h.store.getItem(MANUAL_KEY)).toBeTruthy();
      expect(h.controller.getSnapshot().manualReceipt).toBeNull();
      expect(manualPosts(h)).toHaveLength(1);
    }
  });

  it('isolates pending manual commands from existing case and subject create/replay lanes', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    await h.controller.createManualEvidence(input(), file());
    const saved = h.store.getItem(MANUAL_KEY);
    h.store.data.set(
      STORAGE_KEY,
      JSON.stringify(freezePending(authScope, profile, 'Saved case', () => id(90))),
    );
    h.store.data.set(
      SUBJECT_STORAGE_KEY,
      JSON.stringify(
        freezeSubjectPending(
          { ...authScope, case_id: id(10) },
          'sample',
          { sha256: 'd'.repeat(64), size_bytes: null, name: null },
          () => id(91),
        ),
      ),
    );
    await h.controller.connect();
    await selectCase(h);
    const before = posts(h).length;
    await h.controller.replay();
    await h.controller.replaySubject();
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'New case');
    await h.controller.registerSample({ sha256: 'd'.repeat(64), size_bytes: null, name: null });
    expect(posts(h)).toHaveLength(before);
    expect(h.store.getItem(MANUAL_KEY)).toBe(saved);
  });

  it.each(['case', 'subject'])(
    'blocks a new manual command while original %s recovery exists',
    async (lane) => {
      const h = harness();
      if (lane === 'case')
        h.store.data.set(
          STORAGE_KEY,
          JSON.stringify(freezePending(authScope, profile, 'Saved case', () => id(90))),
        );
      else
        h.store.data.set(
          SUBJECT_STORAGE_KEY,
          JSON.stringify(
            freezeSubjectPending(
              { ...authScope, case_id: id(10) },
              'sample',
              { sha256: 'd'.repeat(64), size_bytes: null, name: null },
              () => id(91),
            ),
          ),
        );
      await ready(h);
      choose(h);
      const source = file();
      await h.controller.createManualEvidence(input(), source);
      expect(source.arrayBuffer).not.toHaveBeenCalled();
      expect(manualPosts(h)).toHaveLength(0);
      expect(h.store.getItem(MANUAL_KEY)).toBeNull();
    },
  );

  it('restores metadata for the same human and clears it before another human can replay', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    await h.controller.createManualEvidence(input(), file());
    await h.controller.connect();
    expect(h.controller.getSnapshot().manualPending).toBeTruthy();
    expect(h.controller.getSnapshot().manualBases.items).toEqual([]);
    expect(h.controller.getSnapshot().manualReceipt).toBeNull();
    h.setPerson(id(9));
    await h.controller.connect();
    expect(h.controller.getSnapshot().manualPending).toBeNull();
    expect(h.store.getItem(MANUAL_KEY)).toBeNull();
    await selectCase(h);
    await h.controller.replayManualEvidence(file());
    expect(manualPosts(h)).toHaveLength(1);
  });

  it.each(['create', 'replay'])(
    'does not apply HUMAN A intent as B when shared cookies change during %s hashing',
    async (mode) => {
      const hash = vi.fn(hexHash),
        h = harness({ hashBytes: hash });
      await ready(h);
      choose(h);
      if (mode === 'replay') await h.controller.createManualEvidence(input(), file());
      const original = h.store.getItem(MANUAL_KEY),
        before = manualPosts(h).length,
        wait = deferred();
      hash.mockImplementationOnce(() => wait.promise);
      const sending =
        mode === 'create'
          ? h.controller.createManualEvidence(input(), file())
          : h.controller.replayManualEvidence(file());
      await vi.waitFor(() => expect(hash).toHaveBeenCalledTimes(mode === 'create' ? 1 : 2));
      h.setPerson(id(9));
      h.setCsrf('b'.repeat(43));
      wait.resolve(await hexHash(content));
      await sending;
      expect(manualPosts(h)).toHaveLength(before);
      expect(h.store.getItem(MANUAL_KEY)).toBe(original);
      expect(h.controller.getSnapshot().auth).not.toBe('ready');
      expect(h.controller.getSnapshot().manualReceipt).toBeNull();
      expect(h.controller.getSnapshot().manualBases.items).toEqual([]);
    },
  );

  it('uses verified-session CSRF when cookies rotate between the final guard and fetch', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    let rotated = false;
    h.setCookieHook(() => {
      const observed = h.csrf();
      if (!rotated && h.controller.getSnapshot().manualPending) {
        rotated = true;
        h.setPerson(id(9));
        h.setCsrf('b'.repeat(43));
      }
      return `__Host-analysis_csrf=${observed}`;
    });
    h.handle((p, init) => {
      if (!p.endsWith('/manual-imports-v2')) return undefined;
      // Model the existing server check against the session now attached to fetch.
      return init.headers['X-CSRF-Token'] === h.csrf()
        ? receipt('f'.repeat(64))
        : response({}, 401);
    });
    await h.controller.createManualEvidence(input(), file());
    expect(rotated).toBe(true);
    expect(manualPosts(h)).toHaveLength(1);
    expect(manualPosts(h)[0][1].headers['X-CSRF-Token']).toBe('a'.repeat(43));
    expect(h.store.getItem(MANUAL_KEY)).toBeTruthy();
    expect(h.controller.getSnapshot().manualReceipt).toBeNull();
    expect(h.controller.getSnapshot().auth).not.toBe('ready');
  });

  it('rejects a session response if shared CSRF cookies changed while verifying its HUMAN', async () => {
    const h = harness(),
      wait = deferred();
    h.handle((p) => (p === '/session' ? wait.promise : undefined));
    const connecting = h.controller.connect();
    await vi.waitFor(() => expect(h.fetcher.mock.calls.some(([p]) => p === '/session')).toBe(true));
    h.setPerson(id(9));
    h.setCsrf('b'.repeat(43));
    wait.resolve(
      response({
        principal_id: id(5),
        session_id: id(4),
        generation: 1,
        authenticated_until: '2028-01-01T00:00:00Z',
      }),
    );
    await connecting;
    expect(h.controller.getSnapshot().auth).not.toBe('ready');
    expect(h.controller.getSnapshot().session).toBeNull();
    expect(h.controller.getSnapshot().cases.items).toEqual([]);
    expect(posts(h)).toHaveLength(0);
  });

  it('clears all three recovery keys before sending logout and clears terms and receipt', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    await h.controller.createManualEvidence(input(), file());
    h.store.data.set(STORAGE_KEY, 'old-case');
    h.store.data.set(SUBJECT_STORAGE_KEY, 'old-subject');
    h.handle((p) => {
      if (p !== '/session/logout') return undefined;
      for (const key of [STORAGE_KEY, SUBJECT_STORAGE_KEY, MANUAL_KEY])
        expect(h.store.getItem(key)).toBeNull();
      return response(null, 204);
    });
    await h.controller.logout();
    expect(h.controller.getSnapshot()).toMatchObject({
      auth: 'expired',
      manualPending: null,
      manualReceipt: null,
    });
    expect(h.controller.getSnapshot().manualBases.items).toEqual([]);
  });

  it('keeps every mutation blocked after logout clearing failure until explicit reconnect can clear storage', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    await h.controller.createManualEvidence(input(), file());
    h.store.removeItem.mockImplementation(() => {
      throw Error('blocked');
    });
    await h.controller.logout();
    await h.controller.connect();
    await selectCase(h);
    const before = posts(h).length;
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Blocked');
    await h.controller.replayManualEvidence(file());
    expect(posts(h)).toHaveLength(before);
    h.store.removeItem.mockImplementation((key) => h.store.data.delete(key));
    await h.controller.connect();
    expect(h.store.getItem(MANUAL_KEY)).toBeNull();
    expect(h.controller.getSnapshot().manualPending).toBeNull();
    expect(h.controller.getSnapshot().manualRecovery).toBe('ready');
  });

  it('discards only local manual recovery and never sends a replacement or fabricates rollback', async () => {
    const h = harness();
    await ready(h);
    choose(h);
    await h.controller.createManualEvidence(input(), file());
    const before = posts(h).length;
    await h.controller.discardManualEvidence();
    expect(posts(h)).toHaveLength(before);
    expect(h.store.getItem(MANUAL_KEY)).toBeNull();
    expect(h.controller.getSnapshot().manualPending).toBeNull();
    expect(h.controller.getSnapshot().message).toMatch(/does not|cannot|committed/i);
  });
});

describe('bounded makeAPI response parser extension', () => {
  it('passes raw integer lexemes only to an explicit parser and preserves default JSON behavior', async () => {
    const parser = vi.fn((raw, limit) => ({ raw, limit }));
    const request = makeAPI(
      vi
        .fn()
        .mockResolvedValueOnce(response(null, 200, '{"n":9223372036854775807}'))
        .mockResolvedValueOnce(response({ n: 1 })),
      () => '',
    );
    expect(await request('/receipt', { limit: 128, responseParser: parser })).toEqual({
      raw: '{"n":9223372036854775807}',
      limit: 128,
    });
    expect(await request('/original')).toEqual({ n: 1 });
    expect(parser).toHaveBeenCalledTimes(1);
  });

  it.each(['status', 'type', 'limit', 'utf8'])(
    'does not invoke a custom parser before %s validation',
    async (failure) => {
      const parser = vi.fn(),
        reply = response(
          {},
          failure === 'status' ? 201 : 200,
          failure === 'utf8' ? new Uint8Array([0xff]) : '{"n":123}',
        );
      if (failure === 'type') reply.headers.set('content-type', 'text/html');
      const request = makeAPI(vi.fn().mockResolvedValue(reply), () => '');
      await expect(
        request('/receipt', { responseParser: parser, limit: failure === 'limit' ? 1 : 128 }),
      ).rejects.toThrow();
      expect(parser).not.toHaveBeenCalled();
    },
  );
});

describe('manual recovery changes after cached connection', () => {
  it.each(['case', 'sample', 'unit', 'case-replay', 'subject-replay'])(
    'blocks %s before POST when manual intent appears in storage after connect',
    async (operation) => {
      const seed = harness();
      await ready(seed);
      choose(seed);
      await seed.controller.createManualEvidence(input(), file());
      const saved = seed.store.getItem(MANUAL_KEY);
      const h = harness();
      await ready(h);
      if (operation === 'case-replay')
        await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Pending case');
      if (operation === 'subject-replay')
        await h.controller.registerSample({ sha256: 'd'.repeat(64), size_bytes: null, name: null });
      const count = posts(h).length;
      h.store.setItem(MANUAL_KEY, saved);
      if (operation === 'case')
        await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'New case');
      if (operation === 'sample')
        await h.controller.registerSample({ sha256: 'e'.repeat(64), size_bytes: null, name: null });
      if (operation === 'unit')
        await h.controller.createUnit({ subject_kind: 'case', primary_sample_id: null });
      if (operation === 'case-replay') await h.controller.replay();
      if (operation === 'subject-replay') await h.controller.replaySubject();
      expect(posts(h)).toHaveLength(count);
      expect(h.store.getItem(MANUAL_KEY)).toBe(saved);
      expect(h.controller.getSnapshot().manualPending).toBeTruthy();
    },
  );
  it('blocks legacy mutation when manual-key reads become unavailable after connect', async () => {
    const h = harness();
    await ready(h);
    const original = h.store.getItem.getMockImplementation();
    h.store.getItem.mockImplementation((key) => {
      if (key === MANUAL_KEY) throw Error('storage unavailable');
      return original(key);
    });
    await h.controller.create(h.controller.getSnapshot().profiles.items[0], 'Blocked');
    expect(posts(h)).toHaveLength(0);
    expect(h.controller.getSnapshot().manualRecovery).toBe('unavailable');
    expect(h.controller.getSnapshot().pending).toBeNull();
  });
});
