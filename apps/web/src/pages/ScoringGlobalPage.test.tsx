import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ScoringGlobalPage } from './ScoringGlobalPage';
import { cleanProfile } from '../api/scoring';
import type {
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringProfile,
  ScoringProfilePatch,
  ScoringValueSets,
} from '../api/scoring';
import type { ConfigDTO, SeriesDTO } from '../api/types';

/**
 * T11.3 global rules screen: one editable row per value of every set, add/remove that changes
 * exactly the set it touched, the defaults behind "Restaurar padrão", every PT-BR validation
 * error, and the debounced preview against one library series.
 */

const weights: ScoringProfile['weights'] = {
  subsPtbr: 30,
  subsMulti: 15,
  subsUnknown: 0,
  subsRaw: 0,
  subsEng: -10,
  res2160p: 12,
  res1080p: 10,
  res720p: 5,
  res480p: -5,
  codecAv1: 6,
  codecH265: 6,
  codecH264: 3,
  sourceBd: 8,
  sourceWeb: 5,
  sourceTv: 2,
  sourceDvd: 0,
  seeders50: 9,
  seeders10: 6,
  seeders1: 2,
  trusted: 5,
  categoryEnglish: 2,
  categoryNonEnglish: 3,
  preferredGroup: 20,
  preferredTerm: 8,
  sizeWithinLimit: 5,
  sizeOverLimit: -20,
  titleMatch: 10,
  episodeMatch: 8,
  episodePack: -6,
  seasonMatch: 3,
  seasonMismatch: -10,
};

const values: ScoringValueSets = {
  subtitles: [
    { id: 'ptbr', label: 'PT-BR', patterns: ['/\\bptbr\\b/i'], weight: 30 },
    { id: 'eng', label: 'Inglês', patterns: ['/\\beng\\b/i'], weight: -10 },
    { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
  ],
  resolutions: [
    { id: '1080p', label: '1080p', patterns: ['/\\b1080p\\b/i'], weight: 10 },
    { id: '720p', label: '720p', patterns: ['/\\b720p\\b/i'], weight: 5 },
  ],
  codecs: [
    { id: 'h265', label: 'H.265', patterns: ['/\\bh265\\b/i'], weight: 6 },
    { id: 'h264', label: 'H.264', patterns: ['/\\bh264\\b/i'], weight: 3 },
  ],
  sources: [{ id: 'WEB', label: 'WEB', patterns: ['/\\bweb\\b/i'], weight: 5 }],
  seederTiers: [
    { minSeeders: 10, weight: 6 },
    { minSeeders: 1, weight: 2 },
  ],
};

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: ['camrip'],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values,
  categories: ['1_3', '1_2'],
  weights: { ...weights },
};

const dto: ScoringDTO = {
  seriesId: null,
  source: 'defaults',
  profile,
  defaults: profile,
  stored: false,
  attributes: [],
  releaseCount: 0,
};

const preview: ScoringPreviewDTO = {
  releaseCount: 2,
  changedScore: 1,
  changedVerdict: 1,
  rows: [
    {
      id: 1,
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      oldScore: 40,
      newScore: 45,
      oldVerdict: 'unsure',
      newVerdict: 'accepted',
      reasons: ['subs:ptbr', 'resolution:1080p', 'title_match:Yagate Kimi ni Naru'],
    },
    {
      id: 2,
      title: '[Erai-raws] Yagate Kimi ni Naru - 01 [720p]',
      oldScore: 30,
      newScore: 30,
      oldVerdict: 'rejected',
      newVerdict: 'rejected',
      reasons: ['subs:unknown', 'resolution:720p'],
    },
  ],
};

const seriesRow: SeriesDTO = {
  id: 7,
  anilistId: 1,
  malId: 2,
  titleRomaji: 'Yagate Kimi ni Naru',
  titleEnglish: 'Bloom Into You',
  titleNative: null,
  synonyms: [],
  format: 'TV',
  year: 2018,
  episodesTotal: 13,
  season: 1,
  rootFolder: '/animes',
  monitored: true,
  autoDownload: false,
  coverImage: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const config: ConfigDTO = {
  libraryPath: '/animes',
  downloadsPath: '/downloads',
  hubUrl: 'http://127.0.0.1:8095',
  importMode: 'copy',
  version: '0.1.0',
  indexers: ['nyaa'],
};

const emptyValueSets: ScoringValueSets = {
  subtitles: [],
  resolutions: [],
  codecs: [],
  sources: [],
  seederTiers: [],
};

const mergeDto = (base: ScoringDTO, patch: ScoringProfilePatch): ScoringDTO => {
  const next: ScoringProfile = {
    ...base.profile,
    values:
      patch.values === undefined
        ? base.profile.values
        : { ...(base.profile.values ?? emptyValueSets), ...patch.values },
    categories: patch.categories ?? base.profile.categories,
    weights: { ...base.profile.weights, ...patch.weights } as ScoringProfile['weights'],
  };
  if (patch.required !== undefined) next.required = patch.required;
  if (patch.preferred !== undefined) next.preferred = patch.preferred;
  if (patch.rejected !== undefined) next.rejected = patch.rejected;
  if (patch.aliases !== undefined) next.aliases = patch.aliases;
  if (patch.preferredGroups !== undefined) next.preferredGroups = patch.preferredGroups;
  if (patch.preferPtbr !== undefined) next.preferPtbr = patch.preferPtbr;
  if (patch.maxSizeGb !== undefined) next.maxSizeGb = patch.maxSizeGb;
  return { ...base, profile: next, stored: true, source: 'global' };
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

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

interface StubOptions {
  patchAnswer?: (body: ScoringProfilePatch) => { status: number; body?: unknown };
  defaultsDto?: ScoringDTO;
}

const stubApi = (options: StubOptions = {}) => {
  const calls: RecordedCall[] = [];
  let current = dto;
  let restored = false;
  const defaultsDto = options.defaultsDto ?? dto;
  const patchAnswer: (body: ScoringProfilePatch) => { status: number; body?: unknown } =
    options.patchAnswer ?? ((_body: ScoringProfilePatch) => ({ status: 200 }));

  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown);
    calls.push({ url, method, body });

    if (method === 'GET' && url === '/config') return Promise.resolve(jsonResponse(200, config));
    if (method === 'GET' && url === '/api/v1/series') {
      return Promise.resolve(jsonResponse(200, [seriesRow]));
    }
    if (method === 'GET' && url === '/api/v1/scoring') {
      return Promise.resolve(jsonResponse(200, restored ? defaultsDto : current));
    }
    if (method === 'DELETE' && url === '/api/v1/scoring') {
      restored = true;
      return Promise.resolve(jsonResponse(204));
    }
    if (method === 'PATCH' && url === '/api/v1/scoring') {
      const answer = patchAnswer(body as ScoringProfilePatch);
      if (answer.status >= 200 && answer.status < 300) {
        current = mergeDto(current, body as ScoringProfilePatch);
        return Promise.resolve(jsonResponse(answer.status, answer.body ?? current));
      }
      return Promise.resolve(jsonResponse(answer.status, answer.body));
    }
    if (method === 'POST' && url === '/api/v1/scoring/preview') {
      return Promise.resolve(jsonResponse(200, preview));
    }
    return Promise.resolve(jsonResponse(404, { error: 'not_found' }));
  });

  vi.stubGlobal('fetch', mock);
  return { mock, calls };
};

const callsTo = (calls: RecordedCall[], method: string, url: string): RecordedCall[] =>
  calls.filter((call) => call.method === method && call.url === url);

const sectionCard = (title: string): HTMLElement => {
  const node = screen.getByText(title, { selector: '.ui-card-title' });
  const card = node.closest('.ui-card');
  if (card === null) throw new Error(`section ${title} has no card`);
  return card as HTMLElement;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('<ScoringGlobalPage /> values', () => {
  it('renders one row per value of every set with its weight and patterns', async () => {
    stubApi();
    render(<ScoringGlobalPage />);

    expect(await screen.findByRole('heading', { name: 'Regras de pontuação' })).toBeTruthy();

    const legenda = sectionCard('Legendas');
    expect(
      (within(legenda).getByLabelText('Rótulo do valor 1 de Legendas') as HTMLInputElement).value,
    ).toBe('PT-BR');
    expect(
      (within(legenda).getByLabelText('Rótulo do valor 2 de Legendas') as HTMLInputElement).value,
    ).toBe('Inglês');
    expect(within(legenda).getByText('/\\bptbr\\b/i')).toBeTruthy();
    expect(
      (within(legenda).getByLabelText('Peso de PT-BR em Legendas') as HTMLInputElement).value,
    ).toBe('30');

    const resolucao = sectionCard('Resolução');
    expect(
      (within(resolucao).getByLabelText('Rótulo do valor 1 de Resolução') as HTMLInputElement)
        .value,
    ).toBe('1080p');
    expect(
      (within(resolucao).getByLabelText('Peso de 1080p em Resolução') as HTMLInputElement).value,
    ).toBe('10');

    const codecs = sectionCard('Codec');
    expect(
      (within(codecs).getByLabelText('Rótulo do valor 1 de Codec') as HTMLInputElement).value,
    ).toBe('H.265');
    expect(within(codecs).getByText('/\\bh265\\b/i')).toBeTruthy();

    expect(
      (
        within(sectionCard('Fonte')).getByLabelText(
          'Rótulo do valor 1 de Fonte',
        ) as HTMLInputElement
      ).value,
    ).toBe('WEB');
    expect(
      (
        within(sectionCard('Seeders')).getByLabelText(
          'Peso do nível 10 seeders',
        ) as HTMLInputElement
      ).value,
    ).toBe('6');

    // the reserved subtitle fallback exists but cannot be removed
    expect(
      (within(legenda).getByLabelText('Rótulo do valor 3 de Legendas') as HTMLInputElement).value,
    ).toBe('Sem sinal');
    expect(within(legenda).queryByRole('button', { name: 'Remover Sem sinal' })).toBeNull();
    expect(within(resolucao).getByRole('button', { name: 'Remover 1080p' })).toBeTruthy();
  });

  it('adds a resolution value and saves only that set', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    const resolucao = sectionCard('Resolução');
    fireEvent.click(within(resolucao).getByRole('button', { name: 'Adicionar valor' }));

    const labels = within(resolucao).getAllByLabelText(/^Rótulo do valor/);
    fireEvent.change(labels[labels.length - 1] as HTMLElement, { target: { value: '1440p' } });
    fireEvent.change(within(resolucao).getByLabelText('Peso de 1440p em Resolução'), {
      target: { value: '40' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;

    expect(Object.keys(body)).toEqual(['values']);
    expect(body).toEqual({
      values: {
        resolutions: [
          { id: '1080p', label: '1080p', patterns: ['/\\b1080p\\b/i'], weight: 10 },
          { id: '720p', label: '720p', patterns: ['/\\b720p\\b/i'], weight: 5 },
          { id: '1440p', label: '1440p', patterns: [], weight: 40 },
        ],
      },
    });
    expect(await screen.findByText('Regras salvas.')).toBeTruthy();
    expect(
      (within(resolucao).getByLabelText('Peso de 1440p em Resolução') as HTMLInputElement).value,
    ).toBe('40');
  });

  it('removes a codec row and saves the shortened list', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    const codecs = sectionCard('Codec');
    fireEvent.click(within(codecs).getByRole('button', { name: 'Remover H.264' }));
    fireEvent.click(within(codecs).getByRole('button', { name: 'Remover H.264' }));

    expect(within(codecs).queryByLabelText('Peso de H.264 em Codec')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;
    expect(body).toEqual({
      values: { codecs: [{ id: 'h265', label: 'H.265', patterns: ['/\\bh265\\b/i'], weight: 6 }] },
    });

    await waitFor(() => expect(screen.queryByText('H.264')).toBeNull());
  });

  it('restores the defaults from the answer behind DELETE', async () => {
    const defaultsProfile: ScoringProfile = {
      ...profile,
      values: {
        ...values,
        subtitles: [
          { id: 'ptbr', label: 'PT-BR', patterns: ['/\\bptbr\\b/i'], weight: 30 },
          { id: 'eng', label: 'Inglês', patterns: ['/\\beng\\b/i'], weight: -8 },
          { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
        ],
      },
      weights: { ...weights, subsEng: -8 },
    };
    const defaultsDto: ScoringDTO = {
      ...dto,
      profile: defaultsProfile,
      stored: false,
      source: 'defaults',
    };
    const { calls } = stubApi({ defaultsDto });
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão' }));

    expect(await screen.findByText('Regras restauradas para o padrão.')).toBeTruthy();
    expect(callsTo(calls, 'DELETE', '/api/v1/scoring')).toHaveLength(1);
    expect(callsTo(calls, 'GET', '/api/v1/scoring')).toHaveLength(2);
    expect((screen.getByLabelText('Peso de Inglês em Legendas') as HTMLInputElement).value).toBe(
      '-8',
    );
  });

  it('renders every validation error of a 400 in PT-BR', async () => {
    stubApi({
      patchAnswer: () => ({
        status: 400,
        body: {
          error: 'invalid_profile',
          message: [
            'values:resolutions:duplicate_id:1440p',
            'categories:invalid:13',
            'values:subtitles:unknown_required',
          ],
          errors: [
            'values:resolutions:duplicate_id:1440p',
            'categories:invalid:13',
            'values:subtitles:unknown_required',
          ],
        },
      }),
    });
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(
      within(sectionCard('Resolução')).getByRole('button', { name: 'Adicionar valor' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Já existe um valor `1440p` em Resolução.');
    expect(alert.textContent).toContain('A categoria `13` é inválida; use o formato 1_3.');
    expect(alert.textContent).toContain(
      'O valor reservado `unknown` precisa ser o último de Legendas.',
    );
  });
});

describe('<ScoringGlobalPage /> preview', () => {
  it('posts the selected series and profile, then renders the delta', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    await waitFor(() => expect(callsTo(calls, 'POST', '/api/v1/scoring/preview')).toHaveLength(1), {
      timeout: 2000,
    });
    const body = callsTo(calls, 'POST', '/api/v1/scoring/preview')[0]?.body as {
      seriesId: number;
      profile: ScoringProfile;
    };
    expect(body.seriesId).toBe(7);
    expect(body.profile).toEqual(cleanProfile(profile));

    expect(await screen.findByText('1 de 2 scores mudam, 1 vereditos mudam')).toBeTruthy();
    expect(screen.getByText('[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]')).toBeTruthy();
    expect(screen.getByText('Em dúvida → Aprovado')).toBeTruthy();
  });

  it('explains that a preview needs a series and never calls the api without one', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));

    expect(await screen.findByText('Escolha uma série para a prévia')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(callsTo(calls, 'POST', '/api/v1/scoring/preview')).toHaveLength(0);
  });

  it('says a series has no stored releases instead of inventing rows', async () => {
    const empty: ScoringPreviewDTO = {
      releaseCount: 0,
      changedScore: 0,
      changedVerdict: 0,
      rows: [],
    };
    const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url === '/api/v1/scoring') {
        return Promise.resolve(jsonResponse(200, dto));
      }
      if (method === 'GET' && url === '/api/v1/series') {
        return Promise.resolve(jsonResponse(200, [seriesRow]));
      }
      if (method === 'POST' && url === '/api/v1/scoring/preview') {
        return Promise.resolve(jsonResponse(200, empty));
      }
      return Promise.resolve(jsonResponse(404, { error: 'not_found' }));
    });
    vi.stubGlobal('fetch', mock);

    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });
    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    expect(await screen.findByText('Sem lançamentos armazenados')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('global rules navigation', () => {
  it('marks Regras active on /scoring and Biblioteca on /', async () => {
    stubApi();
    window.history.pushState({}, '', '/scoring');
    render(<App />);

    const sections = await screen.findByRole('radiogroup', { name: 'Seções' });
    expect(
      within(sections).getByRole('radio', { name: 'Regras' }).getAttribute('aria-checked'),
    ).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Regras de pontuação' })).toBeTruthy();

    cleanup();
    window.history.pushState({}, '', '/');
    render(<App />);

    expect(await screen.findByRole('radiogroup', { name: 'Seções' })).toBeTruthy();
    const homeSections = screen.getByRole('radiogroup', { name: 'Seções' });
    expect(
      within(homeSections).getByRole('radio', { name: 'Regras' }).getAttribute('aria-checked'),
    ).toBe('false');
    expect(
      within(homeSections).getByRole('radio', { name: 'Biblioteca' }).getAttribute('aria-checked'),
    ).toBe('true');
  });
});
