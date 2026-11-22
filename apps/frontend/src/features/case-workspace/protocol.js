const encoder = new TextEncoder();
export const bytes = (value) => encoder.encode(value).length;
export const STORAGE_KEY = 'report-workspace-pending-v1';

export function reportContextRecoveryBlocks(state) {
  return (
    !!state.reportContextPending ||
    (state.reportContextRecovery != null && state.reportContextRecovery !== 'ready')
  );
}
export function reportAssociationRecoveryBlocks(state) {
  return (
    !!state.reportAssociationPending ||
    (state.reportAssociationRecovery != null && state.reportAssociationRecovery !== 'ready')
  );
}

export function reportBindingRecoveryBlocks(state) {
  return (
    !!state.reportBindingPending ||
    (state.reportBindingRecovery != null && state.reportBindingRecovery !== 'ready')
  );
}

export function reportCandidateRecoveryBlocks(state) {
  return (
    !!state.reportCandidatePending ||
    (state.reportCandidateRecovery != null && state.reportCandidateRecovery !== 'ready')
  );
}

export function reportExportRecoveryBlocks(state) {
  return (
    !!state.reportExportPending ||
    (state.reportExportRecovery != null && state.reportExportRecovery !== 'ready')
  );
}

export function reportWorkspaceRecoveryBlocks(state) {
  return (
    reportContextRecoveryBlocks(state) ||
    reportAssociationRecoveryBlocks(state) ||
    reportBindingRecoveryBlocks(state) ||
    reportCandidateRecoveryBlocks(state) ||
    reportExportRecoveryBlocks(state)
  );
}

export const uuid = (v) =>
  typeof v === 'string' &&
  v.length === 36 &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const identifier = (v) =>
  typeof v === 'string' &&
  !/[^A-Za-z0-9_.:-]/.test(v) &&
  /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const digest = (v) => typeof v === 'string' && v.length === 64 && /^[0-9a-f]{64}$/.test(v);
const revision = (v) => Number.isSafeInteger(v) && v >= 1;
export const text = (v, max = 2048) =>
  typeof v === 'string' &&
  v.length <= max &&
  !!v.trim() &&
  !Array.from(v).some((char) => {
    const code = char.codePointAt(0);
    return code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31);
  });
export function closed(v, keys) {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).sort().join('|') !== [...keys].sort().join('|')
  )
    throw new Error('Unexpected response shape.');
  return v;
}
function requireThat(condition) {
  if (!condition) throw new Error('Invalid workspace response.');
}

// Scan before JSON.parse: duplicate keys, excessive depth, and non-finite values
// must never acquire a different meaning during recovery or response validation.
export function strictJSON(raw, limit) {
  requireThat(typeof raw === 'string' && bytes(raw) <= limit);
  let i = 0;
  const space = () => {
    while (/[\x20\t\r\n]/.test(raw[i] ?? '\0')) i++;
  };
  function string() {
    const start = i++;
    while (i < raw.length) {
      if (raw[i] === '\\') {
        i += 2;
        continue;
      }
      if (raw[i++] === '"') return JSON.parse(raw.slice(start, i));
    }
    throw new Error('Invalid JSON string.');
  }
  function value(depth) {
    requireThat(depth <= 20);
    space();
    if (raw[i] === '{' || raw[i] === '[') {
      const object = raw[i++] === '{',
        end = object ? '}' : ']';
      const keys = new Set();
      space();
      if (raw[i] === end) {
        i++;
        return;
      }
      while (i < raw.length) {
        if (object) {
          requireThat(raw[i] === '"');
          const key = string();
          requireThat(!keys.has(key));
          keys.add(key);
          space();
          requireThat(raw[i++] === ':');
        }
        value(depth + 1);
        space();
        if (raw[i] === end) {
          i++;
          return;
        }
        requireThat(raw[i++] === ',');
        space();
      }
      throw new Error('Incomplete JSON.');
    }
    if (raw[i] === '"') {
      string();
      return;
    }
    const token = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
      raw.slice(i),
    );
    requireThat(!!token);
    i += token[0].length;
  }
  value(0);
  space();
  requireThat(i === raw.length);
  const result = JSON.parse(raw);
  function finite(v) {
    if (typeof v === 'number') requireThat(Number.isFinite(v));
    if (v && typeof v === 'object') Object.values(v).forEach(finite);
  }
  finite(result);
  return result;
}
export function parseContext(v) {
  closed(v, ['contract_version', 'workspace_id']);
  requireThat(v.contract_version === 'report-workspace-ui-context-v1' && uuid(v.workspace_id));
  return v;
}
export function parseSession(v) {
  closed(v, ['principal_id', 'session_id', 'generation', 'authenticated_until']);
  requireThat(
    uuid(v.principal_id) &&
      uuid(v.session_id) &&
      revision(v.generation) &&
      typeof v.authenticated_until === 'string' &&
      v.authenticated_until.length <= 40 &&
      Number.isFinite(Date.parse(v.authenticated_until)),
  );
  return v;
}
export function parseProfile(v) {
  closed(v, [
    'grant_id',
    'customer_id',
    'customer_name',
    'profile_id',
    'profile_version',
    'profile_digest',
  ]);
  requireThat(
    uuid(v.grant_id) &&
      uuid(v.customer_id) &&
      text(v.customer_name) &&
      identifier(v.profile_id) &&
      revision(v.profile_version) &&
      digest(v.profile_digest),
  );
  return v;
}
export function parseCase(v) {
  closed(v, ['case_id', 'customer_id', 'customer_name', 'title', 'state']);
  requireThat(
    uuid(v.case_id) &&
      uuid(v.customer_id) &&
      text(v.customer_name) &&
      text(v.title) &&
      ['open', 'archived'].includes(v.state),
  );
  return v;
}
export function parsePage(v, kind) {
  closed(v, ['contract_version', 'kind', 'items', 'next_after']);
  requireThat(
    v.contract_version === 'case-workspace-page-v1' &&
      v.kind === kind &&
      Array.isArray(v.items) &&
      v.items.length <= 25,
  );
  v.items.forEach(kind === 'profiles' ? parseProfile : parseCase);
  const ids = v.items.map((row) => row[kind === 'profiles' ? 'grant_id' : 'case_id']);
  requireThat(ids.every((id, i) => !i || ids[i - 1] < id));
  requireThat(v.next_after === null || (uuid(v.next_after) && v.next_after === ids.at(-1)));
  return v;
}
export function parseCommand(v) {
  closed(v, ['customer_id', 'profile_id', 'profile_version', 'profile_digest', 'title']);
  requireThat(
    uuid(v.customer_id) &&
      identifier(v.profile_id) &&
      revision(v.profile_version) &&
      digest(v.profile_digest) &&
      text(v.title),
  );
  return v;
}
export function parsePending(raw, scope) {
  const v = strictJSON(raw, 16384);
  closed(v, [
    'contract_version',
    'origin',
    'workspace_id',
    'principal_id',
    'request_id',
    'idempotency_key',
    'body',
    'customer_name',
    'grant_id',
  ]);
  requireThat(
    v.contract_version === 'report-workspace-pending-v1' &&
      v.origin === scope.origin &&
      v.workspace_id === scope.workspace_id &&
      v.principal_id === scope.principal_id &&
      uuid(v.request_id) &&
      uuid(v.idempotency_key) &&
      uuid(v.grant_id) &&
      text(v.customer_name),
  );
  requireThat(typeof v.body === 'string');
  parseCommand(strictJSON(v.body, 16384));
  return Object.freeze(v);
}
export function freezePending(scope, profile, title, randomUUID) {
  parseProfile(profile);
  const body = JSON.stringify(
    parseCommand({
      customer_id: profile.customer_id,
      profile_id: profile.profile_id,
      profile_version: profile.profile_version,
      profile_digest: profile.profile_digest,
      title,
    }),
  );
  return parsePending(
    JSON.stringify({
      contract_version: 'report-workspace-pending-v1',
      ...scope,
      request_id: randomUUID(),
      idempotency_key: randomUUID(),
      body,
      customer_name: profile.customer_name,
      grant_id: profile.grant_id,
    }),
    scope,
  );
}
export function parseReceipt(v, pending) {
  closed(v, [
    'contract_version',
    'workspace_id',
    'customer_id',
    'case_id',
    'origin_id',
    'creator_principal_id',
    'grant_id',
    'profile_id',
    'profile_version',
    'profile_digest',
    'revision',
    'sources',
  ]);
  const command = strictJSON(pending.body, 16384);
  requireThat(
    v.contract_version === 'case-bootstrap-receipt-v1' &&
      v.workspace_id === pending.workspace_id &&
      v.creator_principal_id === pending.principal_id &&
      v.grant_id === pending.grant_id &&
      uuid(v.case_id) &&
      uuid(v.origin_id) &&
      v.revision === 1,
  );
  ['customer_id', 'profile_id', 'profile_version', 'profile_digest'].forEach((key) =>
    requireThat(v[key] === command[key]),
  );
  requireThat(Array.isArray(v.sources) && v.sources.length >= 1 && v.sources.length <= 32);
  v.sources.forEach((s) => {
    closed(s, ['slot', 'policy_id', 'controls_id']);
    requireThat(
      identifier(s.slot) &&
        s.slot.length <= 64 &&
        identifier(s.policy_id) &&
        identifier(s.controls_id),
    );
  });
  ['slot', 'policy_id', 'controls_id'].forEach((key) =>
    requireThat(new Set(v.sources.map((s) => s[key])).size === v.sources.length),
  );
  return {
    case_id: v.case_id,
    customer_id: v.customer_id,
    customer_name: pending.customer_name,
    title: command.title,
    created: true,
    profile_id: v.profile_id,
    profile_version: v.profile_version,
    profile_digest: v.profile_digest,
  };
}
export class HTTPError extends Error {
  constructor(status) {
    super(`Request failed (${status}).`);
    this.status = status;
  }
}
export function csrfCookie(cookie) {
  const found = cookie
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('__Host-analysis_csrf='));
  if (found.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(found[0].slice(21)))
    throw new Error('Refresh your session before continuing.');
  return found[0].slice(21);
}
export function authorizationURL(v) {
  closed(v, ['authorization_url']);
  const raw = v.authorization_url;
  requireThat(
    typeof raw === 'string' &&
      bytes(raw) <= 8192 &&
      !/[\s\\]/.test(raw) &&
      !Array.from(raw).some((char) => char.codePointAt(0) <= 31 || char.codePointAt(0) === 127),
  );
  const url = new URL(raw);
  requireThat(
    url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !url.hash,
  );
  return url.href;
}
export function makeAPI(fetcher, cookie) {
  return async function request(
    path,
    {
      method = 'GET',
      headers = {},
      body,
      limit = 16384,
      empty = false,
      status = 200,
      responseParser = strictJSON,
      binaryParser = null,
      requestTimeoutMs = 20000,
    } = {},
  ) {
    requireThat(typeof responseParser === 'function');
    requireThat(
      binaryParser === null ||
        (typeof binaryParser === 'function' &&
          method === 'GET' &&
          status === 206 &&
          Number.isSafeInteger(limit) &&
          limit > 0 &&
          limit <= 65536),
    );
    const previewPath =
      /^\/cases\/([^/]+)\/(?:integrated-exact-artifacts|native-artifacts)\/([^/]+)\/preview$/.exec(
        path,
      );
    const candidateMutationPath =
      /^\/cases\/([^/]+)\/integrated-exact-artifacts\/([^/]+)\/(preview-acknowledgements|export-requests)$/.exec(
        path,
      );
    const nativeMutationPath =
      /^\/cases\/([^/]+)\/native-artifacts\/([^/]+)\/(preview-acknowledgements|export-requests)$/.exec(
        path,
      );
    requireThat(
      requestTimeoutMs === 20000 ||
        (requestTimeoutMs === 60000 &&
          method === 'POST' &&
          binaryParser === null &&
          !empty &&
          ((candidateMutationPath !== null &&
            uuid(candidateMutationPath[1]) &&
            uuid(candidateMutationPath[2]) &&
            status === (candidateMutationPath[3] === 'export-requests' ? 202 : 200)) ||
            (nativeMutationPath !== null &&
              uuid(nativeMutationPath[1]) &&
              uuid(nativeMutationPath[2]) &&
              status === (nativeMutationPath[3] === 'export-requests' ? 202 : 200)))) ||
        (Number.isSafeInteger(requestTimeoutMs) &&
          requestTimeoutMs > 0 &&
          requestTimeoutMs <= 60000 &&
          method === 'GET' &&
          status === 206 &&
          typeof binaryParser === 'function' &&
          !empty &&
          previewPath !== null &&
          uuid(previewPath[1]) &&
          uuid(previewPath[2])) ||
        (requestTimeoutMs === 90000 &&
          method === 'POST' &&
          /^\/cases\/[0-9a-f-]{36}\/(?:integrated-exact-artifacts|standalone-artifacts)$/.test(
            path,
          ) &&
          uuid(path.split('/')[2]) &&
          binaryParser === null &&
          !empty),
    );
    const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), requestTimeoutMs);
    let response;
    try {
      response = await fetcher(path, {
        method,
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: abort.signal,
        headers: {
          Accept: binaryParser ? docxType : 'application/json',
          ...(method === 'POST' && path !== '/auth/login'
            ? { 'X-CSRF-Token': csrfCookie(cookie()) }
            : {}),
          ...headers,
        },
        ...(body === undefined ? {} : { body }),
      });
      if (!response.ok) throw new HTTPError(response.status);
      if (empty) {
        requireThat(response.status === 204);
        await response.body?.cancel();
        return null;
      }
      requireThat(response.status === status);
      const contentType = response.headers.get('content-type')?.toLowerCase();
      requireThat(
        binaryParser
          ? contentType === docxType
          : contentType?.match(/^application\/json(?:;\s*charset=utf-8)?$/),
      );
      if (response.headers.has('content-length'))
        requireThat(
          /^\d+$/.test(response.headers.get('content-length')) &&
            Number(response.headers.get('content-length')) <= limit,
        );
      requireThat(!!response.body);
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (binaryParser) requireThat(value instanceof Uint8Array);
          size += value.length;
          requireThat(size <= limit);
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const data = new Uint8Array(size);
      let offset = 0;
      chunks.forEach((chunk) => {
        data.set(chunk, offset);
        offset += chunk.length;
      });
      if (binaryParser) return binaryParser(data, response.headers, response.status);
      return responseParser(
        new TextDecoder('utf-8', { fatal: true }).decode(data),
        limit,
        response.headers,
      );
    } catch (error) {
      abort.abort();
      try {
        if (response?.body && !response.body.locked) await response.body.cancel();
      } catch {
        /* Preserve the original bounded failure. */
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}
