import { webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MANUAL_STORAGE_KEY,
  copyManualInput,
  freezeManualPending,
  manualCaptureBody,
  manualImportBlockReason,
  parseManualBasesPage,
  parseManualCaptureReceipt,
  parseManualPending,
  readManualFile,
} from './manual-protocol.js';

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const scope = {
  origin: 'https://reporter.example',
  workspace_id: id(1),
  principal_id: id(2),
  customer_id: id(3),
  case_id: id(4),
};
const caseScope = { workspace_id: id(1), customer_id: id(3), case_id: id(4) };
const int64 = '9223372036854775807';
const enc = new TextEncoder();
const clone = (v) => JSON.parse(JSON.stringify(v));
const hash = async (bytes) =>
  Array.from(new Uint8Array(await webcrypto.subtle.digest('SHA-256', bytes)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
const file = (data, size = data.length) => ({
  size,
  type: 'application/x-ignored',
  name: 'ignored.exe',
  arrayBuffer: vi.fn(async () => Uint8Array.from(data).buffer),
});
const rule = (changes = {}) => ({
  decision: 'denied',
  basis_ref: null,
  max_duration_seconds_decimal: '2147483647',
  expires_at: '2024-02-29T23:59:59.123456Z',
  reviewed_no_expiry: false,
  max_bytes_decimal: int64,
  ...changes,
});
function basis(policy = 'Policy.A') {
  return {
    policy_id: policy,
    policy_version_decimal: '9007199254740993',
    policy_digest: 'a'.repeat(64),
    classification: 'Confidential',
    purpose: 'Manual evidence',
    allowed_audiences: ['Internal', 'Analyst'],
    actions: [
      'derive',
      'external_export',
      'internal_export',
      'lookup',
      'model_send',
      'retain_raw',
    ].map((action, i) => ({
      action,
      decision: ['allowed', 'denied', 'unknown'][i % 3],
      max_bytes_decimal: i % 2 ? null : int64,
      destination_allowlist: ['Destination A', 'Destination B'],
      evidence_ref: null,
      valid_until: '2000-02-29T00:00:00Z',
    })),
    reviewed_at: null,
    contract_ref: null,
    revoked_at: '2020-01-01T00:00:00Z',
    controls: {
      controls_id: 'Controls.A',
      version_decimal: int64,
      body_digest: 'b'.repeat(64),
      reviewed_at: null,
      basis_ref: 'Actual legal terms',
      raw: rule(),
      derived: rule({
        decision: 'unknown',
        max_duration_seconds_decimal: null,
        expires_at: null,
        reviewed_no_expiry: true,
        max_bytes_decimal: null,
      }),
    },
  };
}
const page = (items = [basis()]) => ({
  contract_version: 'case-manual-bases-page-v1',
  scope: { ...caseScope },
  items,
  next_after: null,
});
const input = () => ({
  metadata: {
    source_name: 'Original é source',
    origin: 'analyst_file',
    import_label: 'Original export',
    original_source_name: null,
    subject_sha256: null,
    attribution: null,
  },
  media_type: 'text/plain',
  applicability_confirmed: true,
});
const identity = { sha256: 'c'.repeat(64), size_bytes_decimal: '3' };
const freeze = () => freezeManualPending(scope, input(), basis(), identity, () => id(8));
function pendingFor(data, sha256, mediaType = 'text/plain') {
  return freezeManualPending(
    scope,
    { ...input(), media_type: mediaType },
    basis(),
    { sha256, size_bytes_decimal: String(data.length) },
    () => id(8),
  );
}
const receipt = (pending, revision = int64, epoch = '9007199254740993') =>
  `{"evidence_id":"${id(9)}","capture_id":"${id(10)}","artifact_sha256":"${pending.artifact_sha256}","envelope_digest":"${'d'.repeat(64)}","availability":"available","custody_revision":${revision},"deletion_epoch":${epoch},"expires_at":"2024-02-29T23:59:59.123456Z"}`;
afterEach(() => vi.unstubAllGlobals());

describe('full manual legal terms', () => {
  it('preserves every actual denied/unknown/revoked/expired term, large decimal and missing controls', () => {
    const value = page([basis('Policy.A'), { ...basis('Policy.B'), controls: null }]);
    value.next_after = 'Policy.B';
    expect(parseManualBasesPage(value, caseScope)).toBe(value);
    expect(value.items).toHaveLength(2);
    expect(value.items[0].actions.map((r) => r.decision)).toEqual([
      'allowed',
      'denied',
      'unknown',
      'allowed',
      'denied',
      'unknown',
    ]);
    expect(value.items[0].controls.raw.max_bytes_decimal).toBe(int64);
    expect(value.items[0].controls.derived.reviewed_no_expiry).toBe(true);
    expect(value.items[1].controls).toBeNull();
  });
  it('accepts empty pages, absent actions and independent raw/derived terms', () => {
    expect(parseManualBasesPage(page([]), caseScope).items).toEqual([]);
    const item = basis();
    item.actions = [];
    item.allowed_audiences = [];
    item.controls.raw = rule({
      decision: 'unknown',
      reviewed_no_expiry: false,
      max_duration_seconds_decimal: null,
      expires_at: null,
    });
    expect(parseManualBasesPage(page([item]), caseScope).items[0]).toBe(item);
  });
  it('requires exact scope, closure, ordering, real cursor and finite page limits', () => {
    for (const value of [
      { ...page(), extra: true },
      { ...page(), contract_version: 'wrong' },
      { ...page(), scope: { ...caseScope, principal_id: id(2) } },
      { ...page(), scope: { ...caseScope, customer_id: id(99) } },
      page([basis('B'), basis('A')]),
      page([basis('A'), basis('A')]),
      { ...page([]), next_after: 'A' },
      { ...page(), next_after: 'Other' },
      page(Array.from({ length: 26 }, (_, n) => basis(`A${n}`))),
    ])
      expect(() => parseManualBasesPage(value, caseScope)).toThrow();
  });
  it('refuses unknown, missing, wrongly typed and forged terms at every level', () => {
    const paths = [[], ['controls'], ['controls', 'raw'], ['controls', 'derived'], ['actions', 0]];
    for (const path of paths)
      for (const kind of ['extra', 'missing']) {
        const item = basis();
        let node = item;
        for (const key of path) node = node[key];
        if (kind === 'extra') node.eligible = true;
        else delete node[Object.keys(node)[0]];
        expect(() => parseManualBasesPage(page([item]), caseScope)).toThrow();
      }
    for (const patch of [
      { controls: [] },
      { allowed_audiences: [1] },
      { actions: [null] },
      { contract_ref: 1 },
      { classification: null },
    ])
      expect(() => parseManualBasesPage(page([{ ...basis(), ...patch }]), caseScope)).toThrow();
    const sparse = basis();
    sparse.actions = new Array(1);
    expect(() => parseManualBasesPage(page([sparse]), caseScope)).toThrow();
  });
  it('refuses duplicate/unsorted actions and duplicate audience or destination strings', () => {
    for (const mutate of [
      (b) => b.actions.reverse(),
      (b) => b.actions.splice(1, 0, clone(b.actions[0])),
      (b) => b.allowed_audiences.push(b.allowed_audiences[0]),
      (b) => b.actions[0].destination_allowlist.push('Destination A'),
      (b) => {
        b.actions[0].action = 'read';
      },
      (b) => {
        b.actions[0].decision = 'verified';
      },
      (b) => {
        b.controls.raw.decision = 'permitted';
      },
    ]) {
      const item = basis();
      mutate(item);
      expect(() => parseManualBasesPage(page([item]), caseScope)).toThrow();
    }
  });
  it('validates canonical decimal strings throughout policies, controls, actions and retention', () => {
    for (const bad of [
      1,
      null,
      '01',
      '-1',
      '+1',
      '1e0',
      '1.0',
      '1\n',
      '١',
      '9223372036854775808',
    ]) {
      for (const mutate of [
        (b) => {
          b.policy_version_decimal = bad;
        },
        (b) => {
          b.controls.version_decimal = bad;
        },
        ...(bad === null
          ? []
          : [
              (b) => {
                b.actions[0].max_bytes_decimal = bad;
              },
              (b) => {
                b.controls.raw.max_bytes_decimal = bad;
              },
            ]),
      ]) {
        const item = basis();
        mutate(item);
        expect(() => parseManualBasesPage(page([item]), caseScope)).toThrow();
      }
    }
    for (const bad of ['0', '2147483648', '01', 300]) {
      const item = basis();
      item.controls.raw.max_duration_seconds_decimal = bad;
      expect(() => parseManualBasesPage(page([item]), caseScope)).toThrow();
    }
    for (const field of ['expires_at', 'max_duration_seconds_decimal']) {
      const item = basis();
      item.controls.raw.reviewed_no_expiry = true;
      item.controls.raw[field] = field === 'expires_at' ? '2024-01-01T00:00:00Z' : '1';
      expect(() => parseManualBasesPage(page([item]), caseScope)).toThrow();
    }
  });
  it('checks Unicode scalar NFC, codepoint bounds, identifiers, digests and calendars', () => {
    for (const bad of ['e\u0301', '\ud800', 'bad\u0000text', ' ', 'a'.repeat(257)])
      expect(() => parseManualBasesPage(page([{ ...basis(), purpose: bad }]), caseScope)).toThrow();
    expect(
      parseManualBasesPage(page([{ ...basis(), purpose: '😀'.repeat(256) }]), caseScope).items[0]
        .purpose,
    ).toHaveLength(512);
    for (const bad of ['x\n', 'a/b', 'é', '_first', 'a'.repeat(129)])
      expect(() =>
        parseManualBasesPage(page([{ ...basis(), policy_id: bad }]), caseScope),
      ).toThrow();
    for (const bad of ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(64) + '\n'])
      expect(() =>
        parseManualBasesPage(page([{ ...basis(), policy_digest: bad }]), caseScope),
      ).toThrow();
    for (const bad of [
      '0000-01-01T00:00:00Z',
      '1900-02-29T00:00:00Z',
      '2024-04-31T00:00:00Z',
      '2024-01-01T24:00:00Z',
      '2024-01-01T00:00:60Z',
      '2024-01-01T00:00:00.1234567Z',
      '2024-01-01T00:00:00+00:00',
    ]) {
      const item = basis();
      item.actions[0].valid_until = bad;
      expect(() => parseManualBasesPage(page([item]), caseScope)).toThrow();
    }
  });
  it('enforces actual audience/destination limits and the serialized page ceiling', () => {
    for (const mutate of [
      (b) => {
        b.allowed_audiences = Array.from({ length: 1001 }, (_, n) => `Audience${n}`);
      },
      (b) => {
        b.actions[0].destination_allowlist = Array.from(
          { length: 1001 },
          (_, n) => `Destination${n}`,
        );
      },
    ]) {
      const item = basis();
      mutate(item);
      expect(() => parseManualBasesPage(page([item]), caseScope)).toThrow();
    }
    const item = basis();
    item.allowed_audiences = Array.from({ length: 1000 }, (_, n) => `${n}${'a'.repeat(250)}`);
    const value = page(
      Array.from({ length: 5 }, (_, n) => ({ ...clone(item), policy_id: `A${n}` })),
    );
    expect(() => parseManualBasesPage(value, caseScope)).toThrow();
  });
});

describe('new-import observed raw-term hint', () => {
  const now = Date.parse('2026-11-04T12:00:00Z');
  const earlier = '2026-11-04T11:59:59.999999Z';
  const current = '2026-11-04T12:00:00Z';
  const later = '2026-11-04T12:00:00.000001Z';
  function observedRawTerms() {
    const row = basis();
    row.reviewed_at = earlier;
    row.contract_ref = 'Observed source contract';
    row.revoked_at = null;
    const action = row.actions.find((entry) => entry.action === 'retain_raw');
    Object.assign(action, {
      decision: 'allowed',
      evidence_ref: 'Observed action basis',
      valid_until: null,
      destination_allowlist: [],
      max_bytes_decimal: null,
    });
    row.controls.reviewed_at = earlier;
    row.controls.raw = rule({
      decision: 'allowed',
      basis_ref: 'Observed raw rule',
      max_duration_seconds_decimal: '60',
      expires_at: null,
    });
    return row;
  }
  it('returns null for no known raw-term block without inferring derive/model/export permission', () => {
    const row = observedRawTerms();
    row.actions
      .filter((entry) => entry.action !== 'retain_raw')
      .forEach((entry) => {
        entry.decision = 'denied';
      });
    row.controls.derived = rule({ decision: 'denied' });
    expect(manualImportBlockReason(row, now)).toBeNull();
    expect(row.controls.derived.decision).toBe('denied');
    expect(parseManualBasesPage(page([row]), caseScope).items[0]).toBe(row);
  });
  it('reports every observed policy/raw-action blocker without dropping the row', () => {
    for (const change of [
      (r) => {
        r.reviewed_at = null;
      },
      (r) => {
        r.reviewed_at = later;
      },
      (r) => {
        r.contract_ref = null;
      },
      (r) => {
        r.revoked_at = current;
      },
      (r) => {
        r.revoked_at = earlier;
      },
      (r) => {
        r.actions = r.actions.filter((entry) => entry.action !== 'retain_raw');
      },
      (r) => {
        r.actions.at(-1).decision = 'denied';
      },
      (r) => {
        r.actions.at(-1).decision = 'unknown';
      },
      (r) => {
        r.actions.at(-1).evidence_ref = null;
      },
      (r) => {
        r.actions.at(-1).valid_until = current;
      },
      (r) => {
        r.actions.at(-1).max_bytes_decimal = '0';
      },
      (r) => {
        r.actions.at(-1).destination_allowlist = ['An external destination'];
      },
    ]) {
      const row = observedRawTerms();
      change(row);
      expect(manualImportBlockReason(row, now)).toEqual(expect.any(String));
      expect(manualImportBlockReason(row, now).length).toBeGreaterThan(0);
      expect(parseManualBasesPage(page([row]), caseScope).items).toHaveLength(1);
    }
  });
  it('reports missing/unreviewed/denied/unknown/expired raw controls and zero-byte limits', () => {
    for (const change of [
      (r) => {
        r.controls = null;
      },
      (r) => {
        r.controls.reviewed_at = null;
      },
      (r) => {
        r.controls.reviewed_at = later;
      },
      (r) => {
        r.controls.basis_ref = null;
      },
      (r) => {
        r.controls.raw.decision = 'denied';
      },
      (r) => {
        r.controls.raw.decision = 'unknown';
      },
      (r) => {
        r.controls.raw.basis_ref = null;
      },
      (r) => {
        r.controls.raw.max_bytes_decimal = '0';
      },
      (r) => {
        r.controls.raw.expires_at = current;
      },
      (r) => {
        r.controls.raw.max_duration_seconds_decimal = null;
      },
    ]) {
      const row = observedRawTerms();
      change(row);
      expect(manualImportBlockReason(row, now)).toEqual(expect.any(String));
    }
  });
  it('recognizes duration, future absolute expiry and reviewed no-expiry independently', () => {
    for (const term of [
      { max_duration_seconds_decimal: '1', expires_at: null, reviewed_no_expiry: false },
      { max_duration_seconds_decimal: null, expires_at: later, reviewed_no_expiry: false },
      { max_duration_seconds_decimal: null, expires_at: null, reviewed_no_expiry: true },
    ]) {
      const row = observedRawTerms();
      Object.assign(row.controls.raw, term);
      row.revoked_at = later;
      row.actions.at(-1).valid_until = later;
      expect(manualImportBlockReason(row, now)).toBeNull();
    }
  });
  it('respects exact current review and sub-millisecond expiry boundaries', () => {
    const row = observedRawTerms();
    row.reviewed_at = current;
    row.controls.reviewed_at = current;
    row.actions.at(-1).valid_until = later;
    row.controls.raw.expires_at = later;
    expect(manualImportBlockReason(row, now)).toBeNull();
    expect(manualImportBlockReason(row, now + 1)).toEqual(expect.any(String));
    row.actions.at(-1).valid_until = null;
    row.controls.raw.expires_at = null;
    row.reviewed_at = later;
    expect(manualImportBlockReason(row, now)).toEqual(expect.any(String));
    expect(manualImportBlockReason(row, now + 1)).toBeNull();
  });
  it('validates the entire row and finite numeric clock without changing pending recovery', () => {
    for (const clock of [undefined, null, '2026-11-04', NaN, Infinity, -Infinity])
      expect(() => manualImportBlockReason(observedRawTerms(), clock)).toThrow();
    for (const row of [
      null,
      { ...observedRawTerms(), eligible: true },
      { ...observedRawTerms(), policy_version_decimal: '01' },
    ])
      expect(() => manualImportBlockReason(row, now)).toThrow();
    const row = observedRawTerms();
    row.controls.derived.decision = 'invalid';
    expect(() => manualImportBlockReason(row, now)).toThrow();
    const stale = basis();
    expect(manualImportBlockReason(stale, now)).toEqual(expect.any(String));
    const pending = freezeManualPending(scope, input(), stale, identity, () => id(8));
    expect(parseManualPending(JSON.stringify(pending), scope)).toEqual(pending);
  });
});

describe('frozen manual recovery intent', () => {
  it('copies only validated plain input and isolates subsequent nested mutations', () => {
    const original = input();
    const copied = copyManualInput(original);
    expect(copied).toEqual(original);
    expect(copied).not.toBe(original);
    expect(copied.metadata).not.toBe(original.metadata);
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(copied.metadata)).toBe(Object.prototype);
    original.metadata.source_name = 'Changed original';
    expect(copied.metadata.source_name).toBe('Original é source');
    copied.metadata.import_label = 'Changed copy';
    expect(original.metadata.import_label).toBe('Original export');
  });
  it('rejects lossy JSON extras, symbols, toJSON, getters and nonplain prototypes before copying', () => {
    const getter = vi.fn(() => {
      throw new Error('A getter must never run');
    });
    const cases = [];
    for (const extra of [undefined, () => {}, Symbol('hidden'), { toJSON: () => null }]) {
      const top = input();
      top.extra = extra;
      cases.push(top);
      const nested = input();
      nested.metadata.extra = extra;
      cases.push(nested);
    }
    for (const where of ['top', 'metadata']) {
      const symbol = input();
      (where === 'top' ? symbol : symbol.metadata)[Symbol('hidden')] = true;
      cases.push(symbol);
      const toJSON = input();
      (where === 'top' ? toJSON : toJSON.metadata).toJSON = vi.fn(() => input());
      cases.push(toJSON);
      const accessor = input();
      Object.defineProperty(
        where === 'top' ? accessor : accessor.metadata,
        where === 'top' ? 'metadata' : 'source_name',
        { enumerable: true, get: getter },
      );
      cases.push(accessor);
      const prototype = input();
      if (where === 'top') Object.setPrototypeOf(prototype, { custom: true });
      else Object.setPrototypeOf(prototype.metadata, { custom: true });
      cases.push(prototype);
    }
    for (const value of cases) {
      const random = vi.fn(() => id(8));
      expect(() => copyManualInput(value)).toThrow();
      expect(() => freezeManualPending(scope, value, basis(), identity, random)).toThrow();
      expect(random).not.toHaveBeenCalled();
    }
    expect(getter).not.toHaveBeenCalled();
    for (const value of [
      { ...input(), applicability_confirmed: false },
      { ...input(), media_type: 'text/html' },
    ])
      expect(() => copyManualInput(value)).toThrow();
  });
  it('copies exact selected pins into a closed canonical byte-free immutable record', () => {
    const selected = basis(),
      form = input();
    let n = 8;
    const value = freezeManualPending(scope, form, selected, identity, () => id(n++));
    expect(value.contract_version).toBe(MANUAL_STORAGE_KEY);
    expect(Object.isFrozen(value)).toBe(true);
    expect(value.request_id).toBe(id(8));
    expect(value.idempotency_key).toBe(id(9));
    const command = JSON.parse(value.command);
    expect(Object.keys(command)).toEqual(['contract_version', 'metadata', 'basis', 'media_type']);
    expect(command.basis).toEqual({
      policy_id: 'Policy.A',
      policy_version_decimal: '9007199254740993',
      policy_digest: 'a'.repeat(64),
      controls_id: 'Controls.A',
      controls_version_decimal: int64,
      controls_digest: 'b'.repeat(64),
    });
    expect(command.metadata).not.toHaveProperty('rights_policy_ref');
    expect(command).not.toHaveProperty('body_base64');
    expect(JSON.stringify(value)).not.toContain('applicability_confirmed');
    selected.controls.version_decimal = '2';
    form.metadata.source_name = 'Changed';
    expect(value.command).toBe(JSON.stringify(command));
    expect(parseManualPending(JSON.stringify(value), scope)).toEqual(value);
  });
  it('requires deliberate true confirmation and exact form/file identity fields', () => {
    for (const form of [
      { ...input(), applicability_confirmed: false },
      { ...input(), applicability_confirmed: 1 },
      { ...input(), rights_policy_ref: {} },
    ])
      expect(() => freezeManualPending(scope, form, basis(), identity, () => id(8))).toThrow();
    for (const changes of [{ controls: null }, { selected: true }])
      expect(() =>
        freezeManualPending(scope, input(), { ...basis(), ...changes }, identity, () => id(8)),
      ).toThrow();
    for (const bad of [
      { ...identity, bytes: 'forbidden' },
      { ...identity, size_bytes_decimal: 3 },
      { ...identity, sha256: 'C'.repeat(64) },
      { ...identity, size_bytes_decimal: '0' },
    ])
      expect(() => freezeManualPending(scope, input(), basis(), bad, () => id(8))).toThrow();
  });
  it('refuses foreign human/origin/workspace and selected case/customer', () => {
    const value = freeze();
    for (const key of ['origin', 'workspace_id', 'principal_id', 'case_id', 'customer_id']) {
      const changed = { ...scope, [key]: key === 'origin' ? 'https://other.example' : id(99) };
      expect(() => parseManualPending(JSON.stringify(value), changed)).toThrow();
    }
    expect(
      parseManualPending(JSON.stringify(value), {
        origin: scope.origin,
        workspace_id: scope.workspace_id,
        principal_id: scope.principal_id,
      }),
    ).toEqual(value);
    for (const origin of [
      'https://reporter.example/',
      'https://user@reporter.example',
      'file:///local',
      'https://reporter.example#fragment',
    ])
      expect(() =>
        freezeManualPending({ ...scope, origin }, input(), basis(), identity, () => id(8)),
      ).toThrow();
  });
  it('rejects route/version/key/size/header/byte tampering and noncanonical stored command', () => {
    const value = freeze();
    for (const patch of [
      { path: `/cases/${id(99)}/evidence/manual-imports-v2` },
      { path: `/cases/${scope.case_id}/evidence/manual-imports` },
      { contract_version: 'v1' },
      { request_id: 'forged' },
      { idempotency_key: 'new-key' },
      { artifact_size_bytes_decimal: '2097153' },
      { artifact_size_bytes_decimal: '03' },
      { body_base64: 'YWJj' },
      { headers: {} },
      { artifact_bytes: [1, 2, 3] },
    ])
      expect(() => parseManualPending(JSON.stringify({ ...value, ...patch }), scope)).toThrow();
    for (const mutate of [
      (c) => {
        c.body_base64 = 'YWJj';
      },
      (c) => {
        c.metadata.rights_policy_ref = { policy_id: 'x', version: 1 };
      },
      (c) => {
        c.basis.policy_version_decimal = 1;
      },
      (c) => {
        c.metadata.source_name = 'e\u0301';
      },
      (c) => {
        c.basis.controls_digest = 'A'.repeat(64);
      },
    ]) {
      const command = JSON.parse(value.command);
      mutate(command);
      expect(() =>
        parseManualPending(JSON.stringify({ ...value, command: JSON.stringify(command) }), scope),
      ).toThrow();
    }
    expect(() =>
      parseManualPending(JSON.stringify({ ...value, command: ' ' + value.command }), scope),
    ).toThrow();
    const reversed = Object.fromEntries(Object.entries(JSON.parse(value.command)).reverse());
    expect(() =>
      parseManualPending(JSON.stringify({ ...value, command: JSON.stringify(reversed) }), scope),
    ).toThrow();
  });
  it('rejects duplicate JSON, oversized recovery and metadata, malformed scopes and UUID factories', () => {
    const raw = JSON.stringify(freeze());
    expect(() =>
      parseManualPending(raw.slice(0, -1) + ',"request_id":"' + id(8) + '"}', scope),
    ).toThrow();
    expect(() => parseManualPending(' '.repeat(256 * 1024) + raw, scope)).toThrow();
    const form = input();
    form.metadata.source_name = '😀'.repeat(8000);
    form.metadata.attribution = '😀'.repeat(8000);
    form.metadata.import_label = '😀'.repeat(512);
    expect(() => freezeManualPending(scope, form, basis(), identity, () => id(8))).toThrow();
    for (const patch of [
      { case_id: null },
      { customer_id: 'invalid' },
      { principal_id: undefined },
    ])
      expect(() =>
        freezeManualPending({ ...scope, ...patch }, input(), basis(), identity, () => id(8)),
      ).toThrow();
    expect(() => freezeManualPending(scope, input(), basis(), identity, () => 'bad')).toThrow();
  });
});

describe('transient file bytes and capture body', () => {
  it('hashes actual exact UTF8 bytes with WebCrypto and preserves Unicode/line endings', async () => {
    vi.stubGlobal('crypto', webcrypto);
    const data = enc.encode('e\u0301\r\nOriginal bytes');
    const result = await readManualFile(file(data), 'text/plain');
    expect(result.sha256).toBe(await hash(data));
    expect(result.size_bytes_decimal).toBe(String(data.length));
    expect(Array.from(result.bytes)).toEqual(Array.from(data));
    const pending = pendingFor(data, result.sha256);
    const command = JSON.parse(manualCaptureBody(pending, result.bytes));
    expect(Buffer.from(command.body_base64, 'base64')).toEqual(Buffer.from(data));
    expect(command.body_base64).toBe(Buffer.from(data).toString('base64'));
    expect(command.basis.policy_version_decimal).toBe('9007199254740993');
  });
  it('uses a standard SHA256 known vector and validates injected hasher outputs', async () => {
    const data = enc.encode('abc');
    expect((await readManualFile(file(data), 'text/plain', hash)).sha256).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    for (const result of [undefined, 'A'.repeat(64), 'a'.repeat(63), new ArrayBuffer(32)])
      await expect(readManualFile(file(data), 'text/plain', async () => result)).rejects.toThrow();
  });
  it('checks declared size and explicit media before reading, then actual size and fatal UTF8', async () => {
    for (const [size, media] of [
      [0, 'text/plain'],
      [-1, 'text/plain'],
      [2 * 1024 * 1024 + 1, 'text/plain'],
      [20 * 1024 * 1024 + 1, 'application/json'],
      [3, 'text/html'],
    ]) {
      const selected = file(enc.encode('abc'), size);
      await expect(readManualFile(selected, media, hash)).rejects.toThrow();
      expect(selected.arrayBuffer).not.toHaveBeenCalled();
    }
    await expect(readManualFile(file(enc.encode('abc'), 4), 'text/plain', hash)).rejects.toThrow();
    for (const data of [
      new Uint8Array([0xff]),
      new Uint8Array([0xc0, 0xaf]),
      new Uint8Array([0xed, 0xa0, 0x80]),
    ])
      await expect(readManualFile(file(data), 'text/plain', hash)).rejects.toThrow();
    const broken = { size: 3, arrayBuffer: async () => [97, 98, 99] };
    await expect(readManualFile(broken, 'text/plain', hash)).rejects.toThrow();
  });
  it('refuses actual oversized or mismatched buffers before allocating a copied view', async () => {
    const hashBytes = vi.fn(hash);
    for (const length of [10, 2 * 1024 * 1024 + 1]) {
      const buffer = new ArrayBuffer(length);
      // An own property must not hide the native ArrayBuffer allocation size.
      Object.defineProperty(buffer, 'byteLength', { value: 3 });
      const selected = { size: 3, arrayBuffer: async () => buffer };
      const slice = vi.spyOn(Uint8Array.prototype, 'slice');
      try {
        await expect(readManualFile(selected, 'text/plain', hashBytes)).rejects.toThrow();
        expect(slice.mock.contexts.some((value) => value.buffer === buffer)).toBe(false);
      } finally {
        slice.mockRestore();
      }
    }
    expect(hashBytes).not.toHaveBeenCalled();
    const forged = {
      size: 3,
      arrayBuffer: async () => ({ [Symbol.toStringTag]: 'ArrayBuffer', byteLength: 3, length: 3 }),
    };
    await expect(readManualFile(forged, 'text/plain', hashBytes)).rejects.toThrow();
  });
  it('handles exact 2MiB text and 20MiB JSON with bounded canonical base64 chunks', async () => {
    for (const [media, data] of [
      ['text/plain', enc.encode('a'.repeat(2 * 1024 * 1024))],
      ['application/json', enc.encode('{"value":"' + 'a'.repeat(20 * 1024 * 1024 - 12) + '"}')],
    ]) {
      const result = await readManualFile(file(data), media, hash);
      const body = JSON.parse(
        manualCaptureBody(pendingFor(data, result.sha256, media), result.bytes),
      );
      expect(body.body_base64.length).toBe(4 * Math.ceil(data.length / 3));
      expect(body.body_base64).toBe(Buffer.from(data).toString('base64'));
    }
  }, 30000);
  it('reconstructs only the frozen command and refuses size/type/body forgeries', () => {
    const pending = freeze();
    for (const data of [new Uint8Array(2), [97, 98, 99], new Uint8Array([0xff, 97, 98])])
      expect(() => manualCaptureBody(pending, data)).toThrow();
    const command = { ...JSON.parse(pending.command), body_base64: 'forged' };
    expect(() =>
      manualCaptureBody({ ...pending, command: JSON.stringify(command) }, enc.encode('abc')),
    ).toThrow();
    const output = JSON.parse(manualCaptureBody(pending, enc.encode('abc')));
    expect(Object.keys(output)).toEqual([
      'contract_version',
      'metadata',
      'basis',
      'media_type',
      'body_base64',
    ]);
    expect(output).not.toHaveProperty('applicability_confirmed');
  });
});

describe('lossless flat custody receipt', () => {
  it('preserves raw maximum int64 and unsafe integer lexemes as decimal strings', () => {
    const pending = freeze();
    for (const [revision, epoch] of [
      [int64, '9007199254740993'],
      ['9007199254740993', int64],
      ['1', '0'],
    ]) {
      const result = parseManualCaptureReceipt(
        ' \n' + receipt(pending, revision, epoch) + '\r\n',
        pending,
      );
      expect(result.custody_revision_decimal).toBe(revision);
      expect(result.deletion_epoch_decimal).toBe(epoch);
      expect(result).not.toHaveProperty('custody_revision');
      expect(Object.isFrozen(result)).toBe(true);
    }
  });
  it('rejects rounded parsed objects and every noncanonical integer representation', () => {
    const pending = freeze();
    expect(() => parseManualCaptureReceipt(JSON.parse(receipt(pending)), pending)).toThrow();
    for (const bad of [
      '-1',
      '-0',
      '+1',
      '01',
      '1.0',
      '1e0',
      '1E3',
      '9223372036854775808',
      '"1"',
      'true',
      'null',
      '{}',
      '[]',
    ])
      for (const field of ['custody_revision', 'deletion_epoch']) {
        const raw = receipt(pending).replace(new RegExp(`"${field}":[^,}]+`), `"${field}":${bad}`);
        expect(() => parseManualCaptureReceipt(raw, pending)).toThrow();
      }
    expect(() => parseManualCaptureReceipt(receipt(pending, '0'), pending)).toThrow();
  });
  it('rejects duplicate or escaped duplicate fields, missing/extra fields and nonflat values', () => {
    const pending = freeze(),
      raw = receipt(pending);
    for (const bad of [
      raw.slice(0, -1) + ',"custody_revision":1}',
      raw.slice(0, -1) + ',"custody_\\u0072evision":1}',
      raw.slice(0, -1) + ',"raw_body":"secret"}',
      raw.replace(/,"expires_at":"[^"]+"/, ''),
      raw.replace('"available"', '{}'),
      raw.slice(0, -1),
      raw + 'x',
      raw.slice(0, -1) + ',}',
      '[' + raw + ']',
    ])
      expect(() => parseManualCaptureReceipt(bad, pending)).toThrow();
  });
  it('checks digest binding, canonical UUID/hash/status/date, bounds and pending contract', () => {
    const pending = freeze(),
      raw = receipt(pending);
    for (const bad of [
      raw.replace(pending.artifact_sha256, 'e'.repeat(64)),
      raw.replace(id(9), 'not-uuid'),
      raw.replace('d'.repeat(64), 'D'.repeat(64)),
      raw.replace('"available"', '"verified"'),
      raw.replace('2024-02-29', '2023-02-29'),
      ' '.repeat(16385) + raw,
    ])
      expect(() => parseManualCaptureReceipt(bad, pending)).toThrow();
    expect(() => parseManualCaptureReceipt(raw, { ...pending, command: '{}' })).toThrow();
    const noExpiry = raw.replace('"2024-02-29T23:59:59.123456Z"', 'null');
    expect(parseManualCaptureReceipt(noExpiry, pending).expires_at).toBeNull();
  });
});
