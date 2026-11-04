import { describe, it, expect } from 'vitest';
import { parseEvidencePage } from './evidence-protocol.js';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const scope = { workspace_id: id(1), customer_id: id(2), case_id: id(3) };
const row = (n) => ({
  evidence_id: id(n),
  capture_id: id(9),
  artifact_sha256: 'a'.repeat(64),
  envelope_digest: 'b'.repeat(64),
  artifact_size_bytes_decimal: '9223372036854775807',
  media_type: 'application/json',
  source_type: 'manual_import',
  source_name: 'évidence',
  manual_origin: 'analyst_file',
  subject_sha256: null,
  recorded_availability: 'available',
  custody_revision_decimal: '9223372036854775807',
  deletion_epoch_decimal: '0',
  expires_at: '2024-02-29T23:59:59.123456Z',
});
const page = (items) => ({
  contract_version: 'case-evidence-custody-page-v1',
  scope,
  items,
  next_after: null,
});
const rejects = (changes) =>
  expect(() => parseEvidencePage(page([{ ...row(5), ...changes }]), scope)).toThrow();
describe('evidence custody page', () => {
  it('preserves exact int64 and valid UTC values without coercion', () => {
    const value = page([row(5), row(6)]);
    value.next_after = id(6);
    expect(parseEvidencePage(value, scope)).toBe(value);
    expect(value.items[0].artifact_size_bytes_decimal).toBe('9223372036854775807');
    expect(value.items[0].expires_at).toBe('2024-02-29T23:59:59.123456Z');
    for (const date of [
      null,
      '0001-01-01T00:00:00Z',
      '2000-02-29T00:00:00.1Z',
      '9999-12-31T23:59:59.123456Z',
    ])
      expect(
        parseEvidencePage(page([{ ...row(5), expires_at: date }]), scope).items[0].expires_at,
      ).toBe(date);
  });
  it('rejects invalid UTC calendar dates, precision, offsets and normalization', () => {
    for (const date of [
      '0000-01-01T00:00:00Z',
      '1900-02-29T00:00:00Z',
      '2023-02-29T00:00:00Z',
      '2024-04-31T00:00:00Z',
      '2024-00-01T00:00:00Z',
      '2024-01-01T24:00:00Z',
      '2024-01-01T00:60:00Z',
      '2024-01-01T00:00:60Z',
      '2024-01-01T00:00:00.1234567Z',
      '2024-01-01T00:00:00+00:00',
      42,
    ])
      rejects({ expires_at: date });
  });
  it('rejects lossy, out of range, noncanonical and forbidden zero decimals', () => {
    for (const field of [
      'artifact_size_bytes_decimal',
      'custody_revision_decimal',
      'deletion_epoch_decimal',
    ])
      for (const value of [2, '01', '-1', '9223372036854775808', '1e2', ''])
        rejects({ [field]: value });
    for (const field of ['artifact_size_bytes_decimal', 'custody_revision_decimal'])
      rejects({ [field]: '0' });
  });
  it('enforces identity, enums, source relationship and exact closed fields', () => {
    for (const changes of [
      { artifact_sha256: 'A'.repeat(64) },
      { subject_sha256: 'c'.repeat(63) },
      { capture_id: 'invalid' },
      { media_type: 'text/html' },
      { recorded_availability: 'verified' },
      { source_type: 'unknown' },
      { manual_origin: null },
      { source_type: 'local_static' },
      { unknown: 'x' },
      { artifact_bytes: 'x' },
    ])
      rejects(changes);
    expect(
      parseEvidencePage(
        page([
          {
            ...row(5),
            source_type: 'local_static',
            manual_origin: null,
            recorded_availability: 'deleted',
          },
        ]),
        scope,
      ).items[0].recorded_availability,
    ).toBe('deleted');
  });
  it('accepts NFC scalar names and rejects hostile malformed Unicode', () => {
    for (const name of [' ', 'e\u0301', '\ud800', 'x\u0000', 'a'.repeat(8001)])
      rejects({ source_name: name });
    expect(
      parseEvidencePage(page([{ ...row(5), source_name: '😀'.repeat(8000) }]), scope).items[0]
        .source_name,
    ).toHaveLength(16000);
  });
  it('rejects wrong scope, duplicate or unsorted rows, excessive rows, malformed cursors and forged prototype objects', () => {
    const v = page([row(5), row(6)]);
    for (const bad of [
      { ...v, scope: { ...scope, case_id: id(4) } },
      { ...v, items: [row(5), row(5)] },
      { ...v, items: [row(6), row(5)] },
      { ...v, items: Array(26).fill(row(5)) },
      { ...v, next_after: id(5) },
      { ...v, scope: { ...scope, extra: 1 } },
      { ...v, extra: 1 },
    ])
      expect(() => parseEvidencePage(bad, scope)).toThrow();
    const forged = Object.assign(Object.create({ hidden: 'x' }), row(5));
    expect(() => parseEvidencePage(page([forged]), scope)).toThrow();
    const symbolic = row(5);
    symbolic[Symbol('hidden')] = 1;
    expect(() => parseEvidencePage(page([symbolic]), scope)).toThrow();
    expect(() => parseEvidencePage(page([]), { ...scope, customer_id: id(7) })).toThrow();
  });
});
it('rejects every trailing line terminator on UUIDs, hashes, decimal strings, and UTC dates without trimming', () => {
  for (const suffix of ['\n', '\r', '\u2028', '\u2029']) {
    for (const field of ['evidence_id', 'capture_id']) rejects({ [field]: row(5)[field] + suffix });
    for (const field of ['artifact_sha256', 'envelope_digest'])
      rejects({ [field]: row(5)[field] + suffix });
    rejects({ subject_sha256: 'c'.repeat(64) + suffix });
    for (const field of [
      'artifact_size_bytes_decimal',
      'custody_revision_decimal',
      'deletion_epoch_decimal',
    ])
      rejects({ [field]: '1' + suffix });
    rejects({ expires_at: '2024-02-29T23:59:59Z' + suffix });
    for (const key of ['workspace_id', 'customer_id', 'case_id'])
      expect(() =>
        parseEvidencePage(
          { ...page([row(5)]), scope: { ...scope, [key]: scope[key] + suffix } },
          scope,
        ),
      ).toThrow();
    expect(() =>
      parseEvidencePage({ ...page([row(5)]), next_after: id(5) + suffix }, scope),
    ).toThrow();
  }
});
