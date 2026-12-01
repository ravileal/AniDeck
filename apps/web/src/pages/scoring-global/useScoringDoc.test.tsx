import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScoringDTO, ScoringProfile } from '../../api/scoring';
import { useScoringDoc } from './useScoringDoc';

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: [],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values: {
    sets: [
      {
        id: 'subs',
        label: 'Legendas',
        keyPrefix: 'subs',
        values: [
          { id: 'ptbr', label: 'PT-BR', patterns: [], weight: 30 },
          { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
        ],
      },
    ],
    seederTiers: [{ minSeeders: 10, weight: 6 }],
  },
  categories: ['1_3'],
  weights: { subsPtbr: 30, seeders10: 6 },
};

const dto: ScoringDTO = {
  seriesId: null,
  source: 'global',
  profile,
  defaults: profile,
  stored: true,
  attributes: [],
  releaseCount: 0,
};

const jsonResponse = (status: number, body?: unknown): Response => {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
  } as unknown as Response;
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

const stubApi = (
  options: {
    get?: () => ReturnType<typeof jsonResponse>;
    patch?: (body: unknown) => Response;
  } = {},
) => {
  const calls: Call[] = [];
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    calls.push({ url, method, body });
    if (method === 'GET') {
      return Promise.resolve(options.get === undefined ? jsonResponse(200, dto) : options.get());
    }
    if (method === 'PATCH') {
      return Promise.resolve(
        options.patch === undefined ? jsonResponse(200, dto) : options.patch(body),
      );
    }
    if (method === 'DELETE') return Promise.resolve(jsonResponse(204));
    return Promise.resolve(jsonResponse(404, { error: 'not_found' }));
  });
  vi.stubGlobal('fetch', mock);
  return calls;
};

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useScoringDoc', () => {
  it('loads the profile into the form and clears the loading flag', async () => {
    stubApi();
    const { result } = renderHook(() => useScoringDoc());

    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data?.stored).toBe(true);
    expect(result.current.profile?.values.sets).toHaveLength(1);
    expect(result.current.savedProfile).toEqual(profile);
  });

  it('says there is nothing to save instead of sending an empty patch', async () => {
    const calls = stubApi();
    const { result } = renderHook(() => useScoringDoc());
    await waitFor(() => expect(result.current.profile).not.toBeNull());

    act(() => result.current.save());
    await waitFor(() => expect(result.current.success).toBe('Nenhuma alteração para salvar.'));
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(0);
  });

  it('sends only the changed keys and adopts the saved answer', async () => {
    const calls = stubApi();
    const { result } = renderHook(() => useScoringDoc());
    await waitFor(() => expect(result.current.profile).not.toBeNull());

    act(() =>
      result.current.setProfile((current) =>
        current === null ? current : { ...current, preferPtbr: false },
      ),
    );
    act(() => result.current.save());

    await waitFor(() => expect(result.current.success).toBe('Regras salvas.'));
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({ preferPtbr: false });
  });

  it('shows every validation error of a refused save', async () => {
    stubApi({
      patch: () =>
        jsonResponse(400, {
          error: 'invalid_profile',
          message: ['values:sets:subs:empty'],
          errors: ['values:sets:subs:empty'],
        }),
    });
    const { result } = renderHook(() => useScoringDoc());
    await waitFor(() => expect(result.current.profile).not.toBeNull());

    act(() =>
      result.current.setProfile((current) =>
        current === null ? current : { ...current, preferPtbr: false },
      ),
    );
    act(() => result.current.save());

    await waitFor(() =>
      expect(result.current.errors).toEqual([
        'O critério Legendas precisa de pelo menos um valor.',
      ]),
    );
    expect(result.current.errorTitle).toBe('Não foi possível salvar as regras');
  });

  it('restores the defaults through DELETE and reads them back', async () => {
    const calls = stubApi();
    const { result } = renderHook(() => useScoringDoc());
    await waitFor(() => expect(result.current.profile).not.toBeNull());

    act(() => result.current.restore());

    await waitFor(() => expect(result.current.success).toBe('Regras restauradas para o padrão.'));
    expect(calls.map((call) => call.method)).toEqual(['GET', 'DELETE', 'GET']);
  });

  it('discards by reading the profile again', async () => {
    const calls = stubApi();
    const { result } = renderHook(() => useScoringDoc());
    await waitFor(() => expect(result.current.profile).not.toBeNull());

    act(() => result.current.discard());

    await waitFor(() => expect(result.current.success).toBe('Alterações descartadas.'));
    expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2);
  });

  it('reports a load failure instead of rendering an empty form', async () => {
    stubApi({ get: () => jsonResponse(500, { message: 'boom' }) });
    const { result } = renderHook(() => useScoringDoc());

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.profile).toBeNull();
    expect(result.current.loadError).not.toBeNull();
  });
});
