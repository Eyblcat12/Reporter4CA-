import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  prepareReviewAction,
  reviewActionBody,
  parseReviewPending,
  parseReviewActionReceipt,
  reviewActionPath,
} from './review-action-protocol.js';
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const scope = {
  origin: 'https://reporter.test',
  workspace_id: id(1),
  principal_id: id(2),
  customer_id: id(3),
  case_id: id(4),
};
const row = {
  draft_id: id(5),
  analysis_unit_id: id(6),
  analysis_revision_decimal: '9223372036854775807',
  draft_digest: 'a'.repeat(64),
  evidence_set_digest: 'b'.repeat(64),
  recorded_state: 'in_review',
  created_at: '2027-01-01T00:00:00.123456Z',
};
const input = (operation, reason = null) => ({
  audience: operation === 'submit' ? null : 'customer',
  reason,
  confirmed: true,
});
const hash = async (bytes) => createHash('sha256').update(bytes).digest('hex');
let serial = 100;
const randomUUID = () => id(serial++);
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());
async function make(op = 'submit', reason = null) {
  return prepareReviewAction(scope, row, op, input(op, reason), randomUUID);
}
describe('exact bodyless review action contracts', () => {
  it.each(['submit', 'accept', 'reject'])(
    'freezes %s pins and numeric int64 without storing body or original reason',
    async (op) => {
      const reason = op === 'submit' ? null : 'REASON_PRIVATE_CANARY';
      const { pending, body } = await make(op, reason);
      expect(body).toContain('"analysis_revision":9223372036854775807');
      expect(body).not.toContain('"analysis_revision":"');
      const raw = JSON.stringify(pending);
      expect(raw).not.toContain('REASON_PRIVATE_CANARY');
      expect(pending).not.toHaveProperty('body');
      expect(pending).not.toHaveProperty('reason');
      expect(pending.body_sha256).toBe(await hash(Buffer.from(body)));
      expect(Object.isFrozen(pending)).toBe(true);
      expect(await reviewActionBody(pending, input(op, reason))).toBe(body);
      expect(reviewActionPath(pending)).toBe(
        `/cases/${scope.case_id}/drafts/${row.draft_id}/${op === 'submit' ? 'submissions' : 'decisions'}`,
      );
    },
  );
  it('captures mutable reason before async hashing and refuses a changed reason on replay', async () => {
    let resolve;
    const wait = new Promise((r) => {
      resolve = r;
    });
    const value = input('reject', 'Original reason');
    const started = prepareReviewAction(scope, row, 'reject', value, randomUUID, async (bytes) => {
      await wait;
      return hash(bytes);
    });
    value.reason = 'Changed during hashing';
    resolve();
    const result = await started;
    expect(result.body).toContain('Original reason');
    expect(result.body).not.toContain('Changed');
    await expect(
      reviewActionBody(result.pending, input('reject', 'Changed during hashing')),
    ).rejects.toThrow();
    expect(await reviewActionBody(result.pending, input('reject', 'Original reason'))).toBe(
      result.body,
    );
  });
  it.each(['audience', 'consent', 'blank', 'extra', 'getter', 'function', 'unicode', 'size'])(
    'refuses %s input before unsafe conversion',
    async (kind) => {
      const value = input('reject', 'Reason');
      if (kind === 'audience') value.audience = null;
      if (kind === 'consent') value.confirmed = false;
      if (kind === 'blank') value.reason = ' ';
      if (kind === 'extra') value.author_principal_id = id(9);
      const getter = vi.fn(() => 'Reason');
      if (kind === 'getter')
        Object.defineProperty(value, 'reason', { enumerable: true, get: getter });
      if (kind === 'function') value.reason = () => 'Reason';
      if (kind === 'unicode') value.reason = 'e\u0301';
      if (kind === 'size') value.reason = '😀'.repeat(3000);
      await expect(prepareReviewAction(scope, row, 'reject', value, randomUUID)).rejects.toThrow();
      expect(getter).not.toHaveBeenCalled();
    },
  );
  it.each([
    'foreign-person',
    'foreign-case',
    'extra',
    'duplicate',
    'floating',
    'zero',
    'overflow',
    'upper-uuid',
    'http-origin',
  ])('refuses %s pending metadata', async (kind) => {
    const { pending } = await make();
    let value = { ...pending },
      auth = { ...scope };
    if (kind === 'foreign-person') auth.principal_id = id(99);
    if (kind === 'foreign-case') auth.case_id = id(99);
    if (kind === 'extra') value.reason = 'SECRET';
    if (kind === 'floating') value.analysis_revision_decimal = '1.0';
    if (kind === 'zero') value.analysis_revision_decimal = '0';
    if (kind === 'overflow') value.analysis_revision_decimal = '9223372036854775808';
    if (kind === 'upper-uuid') value.draft_id = 'ABCDEFAB-0000-0000-0000-000000000005';
    if (kind === 'http-origin') auth.origin = 'http://reporter.test';
    let raw = JSON.stringify(value);
    if (kind === 'duplicate') raw = raw.replace('{', '{"operation":"accept",');
    expect(() => parseReviewPending(raw, auth)).toThrow();
  });
  it('restores original case identity under same-human auth scope without selecting or rebinding it', async () => {
    const { pending } = await make();
    const { customer_id, case_id, ...auth } = scope;
    const parsed = parseReviewPending(JSON.stringify(pending), auth);
    expect(parsed.customer_id).toBe(customer_id);
    expect(parsed.case_id).toBe(case_id);
  });
  it('refuses non-closed pending objects before toJSON/accessor conversion on replay', async () => {
    const { pending } = await make();
    const hook = vi.fn(() => pending);
    await expect(reviewActionBody({ ...pending, toJSON: hook }, input('submit'))).rejects.toThrow();
    expect(hook).not.toHaveBeenCalled();
  });
  it('reads exact submit int64 receipt and refuses quoted/rounded revision, changed pins or state', async () => {
    const { pending, body } = await make();
    const raw = body.slice(0, -1) + ',"state":"in_review"}';
    expect(parseReviewActionReceipt(raw, pending).analysis_revision_decimal).toBe(
      row.analysis_revision_decimal,
    );
    for (const bad of [
      raw.replace('9223372036854775807', '"9223372036854775807"'),
      raw.replace('9223372036854775807', '9223372036854776000'),
      raw.replace('in_review', 'proposed'),
      raw.replace(row.draft_digest, 'c'.repeat(64)),
      raw.replace('{', '{"state":"approved",'),
    ])
      expect(() => parseReviewActionReceipt(bad, pending)).toThrow();
  });
  it.each(['accept', 'reject'])('requires exact %s publication receipt semantics', async (op) => {
    const { pending } = await make(op, op === 'reject' ? 'Reason' : null);
    const value = {
      approval_id: id(11),
      draft_id: row.draft_id,
      decision: op === 'accept' ? 'accepted' : 'rejected',
      snapshot_id: op === 'accept' ? id(12) : null,
      content_digest: op === 'accept' ? 'c'.repeat(64) : null,
    };
    expect(parseReviewActionReceipt(JSON.stringify(value), pending)).toEqual(value);
    for (const change of [
      { draft_id: id(99) },
      { decision: op === 'accept' ? 'rejected' : 'accepted' },
      { snapshot_id: op === 'accept' ? null : id(99) },
      { content_digest: op === 'accept' ? null : 'a'.repeat(64) },
      { can_export: true },
    ])
      expect(() =>
        parseReviewActionReceipt(JSON.stringify({ ...value, ...change }), pending),
      ).toThrow();
  });
});
