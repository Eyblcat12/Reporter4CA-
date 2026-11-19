import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { reportContextCodec as c } from './draft-protocol.js';
import {
  parseIntegratedExportStatus,
  parseIntegratedExportHistory,
  integratedExportHistoryPath,
  integratedExportStatusPath,
  integratedExportDownloadRequest,
  parseIntegratedExportChunk,
  assembleIntegratedExportChunks,
} from './report-export-protocol.js';

const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const hashBytes = async (value) => createHash('sha256').update(value).digest('hex');
const scope = { workspace_id: id(1), customer_id: id(2), case_id: id(3) };
const n = (value) => c.numericToken(String(value));
const sha = 'a'.repeat(64);

function status(overrides = {}) {
  return {
    contract_version: 'integrated-exact-export-status-v1',
    export_id: id(4),
    artifact_id: id(5),
    artifact_revision: n(9007199254740993n),
    artifact_sha256: sha,
    report_type: 'full',
    status: 'ready',
    state_revision: n(9223372036854775807n),
    grant_status: 'expired',
    original_authorization_deadline: '2026-11-01T00:00:00Z',
    created_at: '2026-10-30T00:00:00Z',
    observed_at: '2026-10-31T00:00:00Z',
    attempt_no: 2,
    max_attempts: 5,
    next_available_at: '2026-10-30T00:00:00Z',
    ready_at: '2026-10-31T00:00:00Z',
    acceptance_kind: 'ordinary',
    candidate_only: true,
    release_certified: false,
    ...overrides,
  };
}

const parseStatus = (value) => parseIntegratedExportStatus(c.canonical(value));

async function scopeDigest() {
  return hashBytes(
    new TextEncoder().encode(
      c.canonical({
        purpose: 'integrated-exact-export-history-scope-v1',
        scope,
        requester_id: id(6),
      }),
    ),
  );
}

function base64url(text) {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

it('keeps int64 revisions lossless and brands only valid ready status', () => {
  const parsed = parseStatus(status());
  expect(parsed.artifact_revision_decimal).toBe('9007199254740993');
  expect(parsed.state_revision_decimal).toBe('9223372036854775807');
  expect(() => integratedExportDownloadRequest(scope, { ...parsed }, 0)).toThrow();
  expect(() => parseStatus(status({ export_id: 'other' }))).toThrow();
  expect(() => parseStatus(status({ state_revision: n('9223372036854775808') }))).toThrow();
  expect(() => parseStatus(status({ status: 'ready', ready_at: null }))).toThrow();
  expect(() => parseStatus(status({ candidate_only: false }))).toThrow();
});

it('parses requester and case bound history cursors without adding unsupported filters', async () => {
  const row = status();
  const cursor = {
    contract_version: 'integrated-exact-export-history-cursor-v1',
    scope_digest: await scopeDigest(),
    as_of: '2026-10-31T00:00:00Z',
    before_created_at: row.created_at,
    before_export_id: row.export_id,
  };
  const token = base64url(c.canonical(cursor));
  const page = {
    contract_version: 'integrated-exact-export-history-page-v1',
    as_of: cursor.as_of,
    observed_at: '2026-10-31T00:00:00Z',
    items: [row],
    next_cursor: token,
    has_more: true,
    candidate_only: true,
    release_certified: false,
  };
  const parsed = await parseIntegratedExportHistory(c.canonical(page), scope, id(6), hashBytes);
  expect(parsed.items[0].export_id).toBe(row.export_id);
  expect(integratedExportHistoryPath(scope, { limit: 3, cursor: token })).toContain(
    'limit=3&cursor=',
  );
  expect(integratedExportHistoryPath(scope)).toBe(
    `/cases/${scope.case_id}/integrated-exact-exports?limit=10`,
  );
  expect(integratedExportStatusPath(scope, row.export_id)).toContain(row.export_id);
  await expect(
    parseIntegratedExportHistory(c.canonical(page), scope, id(7), hashBytes),
  ).rejects.toThrow();
  expect(() => integratedExportHistoryPath(scope, { cursor: `${token}=` })).toThrow();
  await expect(
    parseIntegratedExportHistory(
      c.canonical({ ...page, items: [row, row] }),
      scope,
      id(6),
      hashBytes,
    ),
  ).rejects.toThrow();
});

it('accepts only contiguous bounded DOCX ranges and assembles matching full SHA', async () => {
  const data = new TextEncoder().encode('verified-docx-bytes');
  const parsed = parseStatus(status({ artifact_sha256: await hashBytes(data) }));
  const request = integratedExportDownloadRequest(scope, parsed, 0);
  expect(request.path).toBe(
    `/cases/${scope.case_id}/integrated-exact-exports/${parsed.export_id}/download`,
  );
  expect(request.range).toBe('bytes=0-65535');
  expect(request.if_match).toBe(
    `"integrated-exact-export-v1.${parsed.state_revision_decimal}.${parsed.artifact_sha256}"`,
  );
  const headers = {
    'cache-control': 'private, no-store',
    'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'content-length': String(data.byteLength),
    etag: request.if_match,
    'content-range': `bytes 0-${data.byteLength - 1}/${data.byteLength}`,
  };
  const first = parseIntegratedExportChunk(data, headers, parsed, 0);
  expect(Array.from(await assembleIntegratedExportChunks([first], parsed, hashBytes))).toEqual(
    Array.from(data),
  );
  expect(() =>
    parseIntegratedExportChunk(data, { ...headers, etag: 'stale' }, parsed, 0),
  ).toThrow();
  expect(() =>
    parseIntegratedExportChunk(data, { ...headers, 'content-range': 'bytes 1-19/19' }, parsed, 0),
  ).toThrow();
  await expect(assembleIntegratedExportChunks([first, first], parsed, hashBytes)).rejects.toThrow();
});

it('requires exact page keys, cursor chronology, safe totals, and chunk response headers', async () => {
  const row = status();
  const page = {
    contract_version: 'integrated-exact-export-history-page-v1',
    as_of: '2026-10-31T00:00:00Z',
    observed_at: '2026-10-31T00:00:00Z',
    items: [row],
    next_cursor: null,
    has_more: false,
    candidate_only: true,
    release_certified: false,
  };
  await expect(
    parseIntegratedExportHistory(c.canonical({ ...page, scope }), scope, id(6), hashBytes),
  ).rejects.toThrow();
  await expect(
    parseIntegratedExportHistory(
      c.canonical({ ...page, as_of: '2026-10-29T00:00:00Z' }),
      scope,
      id(6),
      hashBytes,
    ),
  ).rejects.toThrow();
  const parsed = parseStatus(row);
  const request = integratedExportDownloadRequest(scope, parsed);
  const body = new Uint8Array([1, 2]);
  const headers = {
    'cache-control': 'no-store',
    'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'content-length': '2',
    etag: request.if_match,
    'content-range': `bytes 0-1/${MAX_TEST_TOTAL}`,
  };
  expect(() => parseIntegratedExportChunk(body, headers, parsed, 0)).toThrow();
  expect(() =>
    parseIntegratedExportChunk(body, { ...headers, 'cache-control': 'public' }, parsed, 0),
  ).toThrow();
  expect(() =>
    parseIntegratedExportChunk(body, { ...headers, 'content-type': 'application/json' }, parsed, 0),
  ).toThrow();
});

it('orders history at PostgreSQL microsecond precision and validates attempt integer tokens', async () => {
  const newer = status({
    export_id: id(8),
    created_at: '2026-10-30T00:00:00.000002Z',
    observed_at: '2026-10-31T00:00:00.000002Z',
    attempt_no: n(0),
    max_attempts: n(1),
  });
  const older = status({
    export_id: id(7),
    created_at: '2026-10-30T00:00:00.000001Z',
    observed_at: '2026-10-31T00:00:00.000002Z',
    attempt_no: n(1),
    max_attempts: n(1),
  });
  const page = {
    contract_version: 'integrated-exact-export-history-page-v1',
    as_of: '2026-10-31T00:00:00.000001Z',
    observed_at: '2026-10-31T00:00:00.000002Z',
    items: [newer, older],
    next_cursor: null,
    has_more: false,
    candidate_only: true,
    release_certified: false,
  };
  const parsed = await parseIntegratedExportHistory(c.canonical(page), scope, id(6), hashBytes);
  expect(parsed.items.map((item) => item.export_id)).toEqual([id(8), id(7)]);
  expect(parsed.items.map((item) => item.attempt_no)).toEqual([0, 1]);
  await expect(
    parseIntegratedExportHistory(
      c.canonical({ ...page, items: [older, newer] }),
      scope,
      id(6),
      hashBytes,
    ),
  ).rejects.toThrow();
  await expect(
    parseIntegratedExportHistory(
      c.canonical({ ...page, observed_at: '2026-10-31T00:00:00.000000Z' }),
      scope,
      id(6),
      hashBytes,
    ),
  ).rejects.toThrow();
  const backwardsCursor = {
    contract_version: 'integrated-exact-export-history-cursor-v1',
    scope_digest: await scopeDigest(),
    as_of: '2026-10-31T00:00:00.000001Z',
    before_created_at: '2026-10-31T00:00:00.000002Z',
    before_export_id: id(8),
  };
  await expect(
    parseIntegratedExportHistory(
      c.canonical({
        ...page,
        items: [newer],
        next_cursor: base64url(c.canonical(backwardsCursor)),
        has_more: true,
      }),
      scope,
      id(6),
      hashBytes,
    ),
  ).rejects.toThrow();
  expect(() => parseStatus(status({ attempt_no: n(11), max_attempts: n(10) }))).toThrow();
});

const MAX_TEST_TOTAL = 25 * 1024 * 1024 + 1;
