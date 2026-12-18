import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, REQUEST_TIMEOUT_MS, api, request, toApiError, withQuery } from './client';

/**
 * Client behaviour that the shell and the later screens depend on: every failure is an `ApiError`,
 * a 404 from Nest keeps its status/code, and a flaky GET is retried exactly once. `fetch` is the
 * only thing mocked; the rest of the module runs for real.
 */

interface FakeResponseInit {
  status?: number;
  body?: unknown;
  statusText?: string;
}

const jsonResponse = ({ status = 200, body, statusText = '' }: FakeResponseInit = {}): Response => {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  } as unknown as Response;
};

const stubFetch = (mock: ReturnType<typeof vi.fn>): ReturnType<typeof vi.fn> => {
  vi.stubGlobal('fetch', mock);
  return mock;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('api client', () => {
  it('maps a Nest 404 response into ApiError with status and code', async () => {
    const fetchMock = stubFetch(
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 404,
          body: { statusCode: 404, error: 'Not Found', message: 'Not Found' },
        }),
      ),
    );

    const error = await api.getSeries(42).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ name: 'ApiError', status: 404, code: 'not_found' });
    expect((error as ApiError).message).toBe('Not Found');
    // an HTTP error is a real answer from the api: never retried
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/series/42');
  });

  it('keeps the contract error token for 409 already_tracked', async () => {
    stubFetch(
      vi.fn().mockResolvedValue(jsonResponse({ status: 409, body: { error: 'already_tracked' } })),
    );

    await expect(api.addSeries({ anilistId: 104103 })).rejects.toMatchObject({
      status: 409,
      code: 'already_tracked',
    });
  });

  it('retries a GET once after a network error', async () => {
    const fetchMock = stubFetch(
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockResolvedValueOnce(
          jsonResponse({ body: { status: 'ok', db: 'ok', hub: 'ok', version: '0.1.0' } }),
        ),
    );

    await expect(api.health()).resolves.toMatchObject({ status: 'ok', db: 'ok' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports an unhealthy /health (503) as ApiError without retrying', async () => {
    const fetchMock = stubFetch(
      vi.fn().mockResolvedValue(
        jsonResponse({
          status: 503,
          body: { status: 'unhealthy', db: 'ok', hub: 'down', version: '1.12.4' },
        }),
      ),
    );

    const error = await api.health().catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after one retry and reports the transport failure as ApiError', async () => {
    const fetchMock = stubFetch(vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    const error = await api.health().catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: 'network', message: 'fetch failed' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry non-GET requests', async () => {
    const fetchMock = stubFetch(vi.fn().mockRejectedValue(new TypeError('fetch failed')));

    await expect(api.enqueue({ releaseId: 7, season: 1, episodes: [1] })).rejects.toMatchObject({
      status: 0,
      code: 'network',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends JSON bodies and resolves 204 as undefined', async () => {
    const fetchMock = stubFetch(vi.fn().mockResolvedValue(jsonResponse({ status: 204 })));

    await expect(api.deleteSeries(3, { deleteFiles: true })).resolves.toBeUndefined();

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('DELETE');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/series/3?deleteFiles=true');
  });

  it('builds deterministic query strings and drops empty values', () => {
    expect(withQuery('/api/v1/queue', { state: 'failed', season: undefined })).toBe(
      '/api/v1/queue?state=failed',
    );
    expect(withQuery('/api/v1/series', {})).toBe('/api/v1/series');
  });

  it('sends a JSON content-type for request() calls with a body', async () => {
    const fetchMock = stubFetch(vi.fn().mockResolvedValue(jsonResponse({ body: { ok: true } })));

    await request<{ ok: boolean }>('/api/v1/queue', { method: 'POST', body: '{}' });

    const headers = new Headers((fetchMock.mock.calls[0]?.[1] as RequestInit).headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('accept')).toBe('application/json');
  });

  it('normalises arbitrary thrown values through toApiError', () => {
    expect(toApiError(new ApiError(500, 'internal_error', 'boom'))).toMatchObject({
      status: 500,
      code: 'internal_error',
    });
    expect(toApiError('offline')).toMatchObject({ status: 0, code: 'network' });
  });

  it('aborts a request after the 8 s budget and reports a timeout', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = stubFetch(
        vi.fn(
          (_input: RequestInfo | URL, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(new DOMException('Aborted', 'AbortError')),
              );
            }),
        ),
      );

      // POST on purpose: GET would retry and spend a second budget on the same hang.
      const pending = expect(request('/health', { method: 'POST' })).rejects.toMatchObject({
        status: 0,
        code: 'timeout',
      });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
      await pending;
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a caller abort as `aborted`, not as a timeout', async () => {
    const controller = new AbortController();
    stubFetch(
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      ),
    );

    const pending = expect(
      request('/api/v1/series', { signal: controller.signal }),
    ).rejects.toMatchObject({ status: 0, code: 'aborted' });

    controller.abort();
    await pending;
  });
});
