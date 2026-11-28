import { describe, it, expect, vi } from 'vitest';
import {
  SUBJECT_STORAGE_KEY,
  freezeSubjectPending,
  parseSubjectPending,
  parseSubjectPage,
  parseSampleReceipt,
  parseUnitReceipt,
} from './subject-protocol.js';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const scope = {
  origin: 'https://reporter.example',
  workspace_id: id(1),
  principal_id: id(2),
  case_id: id(3),
};
const readScope = { workspace_id: id(1), customer_id: id(4), case_id: id(3) };
const cmd = { sha256: 'a'.repeat(64), size_bytes: 42, name: 'é' };
const row = (n) => ({
  sample_id: id(n),
  sha256: 'a'.repeat(64),
  size_bytes_decimal: '9223372036854775807',
  name: 'é',
  identity_status: 'user_asserted',
});
const page = (items) => ({
  contract_version: 'case-subject-page-v1',
  scope: readScope,
  kind: 'samples',
  items,
  next_after: null,
});
const random = () => vi.fn().mockReturnValueOnce(id(10)).mockReturnValueOnce(id(11));
describe('subject pages', () => {
  it('preserves exact int64 size and verifies scoped sorted cursor pages', () => {
    const v = page([row(5), row(6)]);
    v.next_after = id(6);
    expect(parseSubjectPage(v, 'samples', readScope).items[0].size_bytes_decimal).toBe(
      '9223372036854775807',
    );
    for (const changed of [
      { ...v, scope: { ...readScope, customer_id: id(9) } },
      { ...v, items: [row(6), row(5)] },
      { ...v, next_after: id(5) },
      { ...v, unexpected: true },
      { ...v, items: Array(26).fill(row(5)) },
    ])
      expect(() => parseSubjectPage(changed, 'samples', readScope)).toThrow();
  });
  it('rejects noncanonical sizes, malformed unicode, invalid identities and extra row fields', () => {
    for (const changes of [
      { size_bytes_decimal: '9223372036854775808' },
      { size_bytes_decimal: '01' },
      { size_bytes_decimal: 2 },
      { name: 'e\u0301' },
      { name: '\ud800' },
      { identity_status: 'verified_bytes' },
      { identity_status: 'verified', size_bytes_decimal: null },
      { extra: 1 },
    ])
      expect(() =>
        parseSubjectPage(page([{ ...row(5), ...changes }]), 'samples', readScope),
      ).toThrow();
  });
  it('validates linked unit sample and indicator-only invariants', () => {
    const linked = {
      analysis_unit_id: id(8),
      subject_kind: 'sample',
      primary_sample_id: id(5),
      primary_sample: row(5),
    };
    const result = {
      contract_version: 'case-subject-page-v1',
      scope: readScope,
      kind: 'analysis-units',
      items: [linked],
      next_after: null,
    };
    expect(parseSubjectPage(result, 'analysis-units', readScope)).toEqual(result);
    expect(() =>
      parseSubjectPage(
        { ...result, items: [{ ...linked, primary_sample: row(6) }] },
        'analysis-units',
        readScope,
      ),
    ).toThrow();
    expect(() =>
      parseSubjectPage(
        { ...result, items: [{ ...linked, subject_kind: 'indicator_only' }] },
        'analysis-units',
        readScope,
      ),
    ).toThrow();
  });
});
describe('subject mutation and recovery', () => {
  it('normalizes name before freezing and retains exact command, path and IDs', () => {
    const rand = random();
    const pending = freezeSubjectPending(scope, 'sample', { ...cmd, name: 'e\u0301' }, rand);
    expect(SUBJECT_STORAGE_KEY).toBe('report-subject-pending-v1');
    expect(JSON.parse(pending.body)).toEqual(cmd);
    expect(rand).toHaveBeenCalledTimes(2);
    expect(pending.path).toBe(`/cases/${scope.case_id}/samples`);
    expect(parseSubjectPending(JSON.stringify(pending), scope)).toEqual(pending);
    expect(Object.isFrozen(pending)).toBe(true);
  });
  it('preserves cross-case pending while rejecting different person, path, duplicates and oversize', () => {
    const pending = freezeSubjectPending(scope, 'sample', cmd, random());
    expect(parseSubjectPending(JSON.stringify(pending), { ...scope, case_id: id(99) })).toEqual(
      pending,
    );
    for (const raw of [
      JSON.stringify({ ...pending, principal_id: id(9) }),
      JSON.stringify({ ...pending, path: '/cases/other/samples' }),
      JSON.stringify({
        ...pending,
        body:
          '{"sha256":"' +
          'a'.repeat(64) +
          '","sha256":"' +
          'a'.repeat(64) +
          '","size_bytes":1,"name":null}',
      }),
      JSON.stringify({ ...pending, body: 'x'.repeat(65537) }),
      JSON.stringify({ ...pending, token: 'secret' }),
    ])
      expect(() => parseSubjectPending(raw, scope)).toThrow();
  });
  it('rejects bad input before generating keys, including unsafe size and invalid text', () => {
    for (const changes of [
      { size_bytes: Number.MAX_SAFE_INTEGER + 1 },
      { size_bytes: -1 },
      { size_bytes: 1.5 },
      { sha256: 'A'.repeat(64) },
      { name: ' ' },
      { name: '\ud800' },
      { name: 'a'.repeat(8001) },
      { name: 'a\u0001' },
    ]) {
      const rand = random();
      expect(() => freezeSubjectPending(scope, 'sample', { ...cmd, ...changes }, rand)).toThrow();
      expect(rand).not.toHaveBeenCalled();
    }
  });
  it('checks all sample receipt echoes without upgrading asserted identity', () => {
    const receipt = { sample_id: id(5), ...cmd, identity_status: 'user_asserted' };
    expect(parseSampleReceipt(receipt, cmd)).toEqual({ ...row(5), size_bytes_decimal: '42' });
    for (const bad of [
      { ...receipt, identity_status: 'verified' },
      { ...receipt, sha256: 'b'.repeat(64) },
      { ...receipt, size_bytes: 43 },
      { ...receipt, name: null },
      { ...receipt, extra: 1 },
    ])
      expect(() => parseSampleReceipt(bad, cmd)).toThrow();
  });
  it('validates unit receipt without inventing linked metadata', () => {
    const input = { subject_kind: 'sample', primary_sample_id: id(5) },
      receipt = { analysis_unit_id: id(8), ...input };
    expect(parseUnitReceipt(receipt, input)).toEqual(receipt);
    expect(() => parseUnitReceipt({ ...receipt, primary_sample_id: id(6) }, input)).toThrow();
    const indicator = { subject_kind: 'indicator_only', primary_sample_id: null };
    expect(parseUnitReceipt({ analysis_unit_id: id(9), ...indicator }, indicator)).toEqual({
      analysis_unit_id: id(9),
      ...indicator,
    });
  });
});

it('rejects final line terminators in subject digest and exact decimal size', () => {
  const scope = {
    workspace_id: '00000000-0000-0000-0000-000000000001',
    customer_id: '00000000-0000-0000-0000-000000000002',
    case_id: '00000000-0000-0000-0000-000000000003',
  };
  const row = {
    sample_id: '00000000-0000-0000-0000-000000000004',
    sha256: 'a'.repeat(64),
    size_bytes_decimal: '1',
    name: null,
    identity_status: 'user_asserted',
  };
  for (const suffix of ['\n', '\r', '\u2028', '\u2029']) {
    for (const key of ['sha256', 'size_bytes_decimal']) {
      const body = {
        contract_version: 'case-subject-page-v1',
        scope,
        kind: 'samples',
        items: [{ ...row, [key]: row[key] + suffix }],
        next_after: null,
      };
      expect(() => parseSubjectPage(body, 'samples', scope)).toThrow();
    }
  }
});
