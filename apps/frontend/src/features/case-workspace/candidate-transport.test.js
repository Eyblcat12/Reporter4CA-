import { expect, it, vi } from 'vitest';
import { makeAPI } from './protocol.js';
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
function fixture(data = new Uint8Array([0xff, 0, 0x50, 0x4b]), options = {}) {
  const cancel = vi.fn();
  let read = false;
  const response = {
    ok: true,
    status: 206,
    headers: new Headers({
      'content-type': MIME,
      'content-length': String(data.length),
      etag: '"pinned"',
      'content-range': 'bytes 0-3/4',
    }),
    body: {
      cancel,
      getReader: () => ({
        read: async () => (read ? { done: true } : ((read = true), { done: false, value: data })),
        releaseLock: vi.fn(),
      }),
    },
    ...options,
  };
  if (options.headers) response.headers = new Headers(options.headers);
  const fetcher = vi.fn(async () => response);
  return {
    response,
    fetcher,
    cancel,
    request: makeAPI(fetcher, () => {
      throw Error('Read must not consult CSRF');
    }),
  };
}
const binary = {
  status: 206,
  limit: 65536,
  binaryParser: (data, headers, status) => ({ data, tag: headers.get('etag'), status }),
};
it('delivers exact binary chunks without decoding and retains response headers', async () => {
  const f = fixture();
  const value = await f.request('/preview', {
    ...binary,
    headers: { Range: 'bytes=0-3', 'If-Match': '"pinned"' },
  });
  expect([...value.data]).toEqual([0xff, 0, 0x50, 0x4b]);
  expect(value.tag).toBe('"pinned"');
  expect(value.status).toBe(206);
  expect(f.fetcher.mock.calls[0][1]).toMatchObject({
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { Accept: MIME, Range: 'bytes=0-3', 'If-Match': '"pinned"' },
  });
});
it.each([
  { status: 200 },
  { headers: { 'content-type': 'application/json' } },
  { headers: { 'content-type': MIME, 'content-length': '65537' } },
])('rejects unexpected status, MIME or advertised chunk length', async (options) => {
  const f = fixture(undefined, options),
    parser = vi.fn();
  await expect(f.request('/preview', { ...binary, binaryParser: parser })).rejects.toThrow();
  expect(parser).not.toHaveBeenCalled();
  expect(f.cancel).toHaveBeenCalled();
});
it('bounds streamed bytes without content-length', async () => {
  const f = fixture(new Uint8Array(65537), { headers: { 'content-type': MIME } });
  await expect(f.request('/preview', binary)).rejects.toThrow();
  expect(f.cancel).toHaveBeenCalled();
});
it('preserves JSON behavior and passes metadata headers', async () => {
  const f = fixture(new TextEncoder().encode('{"value":1}'), {
    status: 200,
    headers: { 'content-type': 'application/json', etag: '"json-pinned"' },
  });
  const value = await f.request('/metadata', {
    responseParser: (raw, _limit, headers) => ({
      body: JSON.parse(raw),
      etag: headers.get('etag'),
    }),
  });
  expect(value).toEqual({ body: { value: 1 }, etag: '"json-pinned"' });
  expect(f.fetcher.mock.calls[0][1].headers.Accept).toBe('application/json');
});
it('refuses an oversized binary budget before sending', async () => {
  const f = fixture();
  await expect(f.request('/preview', { ...binary, limit: 65537 })).rejects.toThrow();
  expect(f.fetcher).not.toHaveBeenCalled();
});

it.each([
  ['/metadata', 'GET', 20000],
  ['/cases/00000000-0000-0000-0000-000000000010/integrated-exact-artifacts', 'POST', 90000],
])(
  'keeps the default deadline and a finite candidate registration deadline: %s',
  async (path, method, requestTimeoutMs) => {
    vi.useFakeTimers();
    try {
      let signal;
      const fetcher = vi.fn(
        (_path, init) =>
          new Promise((_resolve, reject) => {
            signal = init.signal;
            signal.addEventListener('abort', () => reject(Error('bounded timeout')), {
              once: true,
            });
          }),
      );
      const request = makeAPI(fetcher, () => '__Host-analysis_csrf=' + 'a'.repeat(43));
      const result = request(path, { method, requestTimeoutMs }).catch((error) => error);
      await vi.advanceTimersByTimeAsync(requestTimeoutMs - 1);
      expect(signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal.aborted).toBe(true);
      expect((await result).message).toBe('bounded timeout');
    } finally {
      vi.useRealTimers();
    }
  },
);
it.each([
  ['/metadata', 'GET', 90000],
  ['/session/logout', 'POST', 90000],
  ['/cases/00000000-0000-0000-0000-000000000010/integrated-exact-artifacts', 'POST', 90001],
])(
  'refuses a long or unbounded timeout outside the registration contract: %s',
  async (path, method, requestTimeoutMs) => {
    const f = fixture();
    await expect(f.request(path, { method, requestTimeoutMs })).rejects.toThrow();
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);

it('permits a bounded longer wait only for an exact binary candidate preview', async () => {
  const full =
    '/cases/00000000-0000-0000-0000-000000000010/integrated-exact-artifacts/00000000-0000-0000-0000-000000000130/preview';
  const allowed = fixture();
  await expect(
    allowed.request(full, { ...binary, requestTimeoutMs: 60000 }),
  ).resolves.toMatchObject({ status: 206 });
  for (const [path, options] of [
    [full, { ...binary, requestTimeoutMs: 60001 }],
    [full, { requestTimeoutMs: 60000 }],
    [full.replace('/preview', '/metadata'), { ...binary, requestTimeoutMs: 60000 }],
    ['/preview', { ...binary, requestTimeoutMs: 60000 }],
  ]) {
    const refused = fixture();
    await expect(refused.request(path, options)).rejects.toThrow();
    expect(refused.fetcher).not.toHaveBeenCalled();
  }
});

it.each([
  ['preview-acknowledgements', 200],
  ['export-requests', 202],
])(
  'bounds the longer verification wait to the exact POST operation %s',
  async (operation, status) => {
    const path =
      '/cases/00000000-0000-0000-0000-000000000010/integrated-exact-artifacts/00000000-0000-0000-0000-000000000130/' +
      operation;
    const test = fixture(new TextEncoder().encode('{}'), {
      status,
      headers: { 'content-type': 'application/json' },
    });
    const request = makeAPI(test.fetcher, () => '__Host-analysis_csrf=' + 'a'.repeat(43));
    await expect(
      request(path, { method: 'POST', status, requestTimeoutMs: 60000 }),
    ).resolves.toEqual({});
    test.fetcher.mockClear();
    await expect(
      request(path, { method: 'POST', status: 206, requestTimeoutMs: 60000 }),
    ).rejects.toThrow();
    expect(test.fetcher).not.toHaveBeenCalled();
  },
);
