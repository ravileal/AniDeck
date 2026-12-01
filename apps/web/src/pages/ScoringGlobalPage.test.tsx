import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ScoringGlobalPage } from './ScoringGlobalPage';
import { cleanProfile, valueSetsOf } from '../api/scoring';
import type {
  AttributeSet,
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringProfile,
  ScoringProfilePatch,
  ScoringValueSets,
  StoredValueSets,
} from '../api/scoring';
import type { ConfigResponseDTO, SeriesDTO } from '../api/types';

/**
 * T11.3 global rules screen, T12.3 criteria as data: one collapsible section per criterion of the
 * payload (T13.8), one editable row per value (name, patterns, weight), add/remove of a whole
 * criterion, the reserved subtitle fallback, the defaults behind "Restaurar padrão", every PT-BR
 * validation error, and the debounced preview against one library series.
 *
 * `sectionCard` opens the group it returns: a criterion starts closed, so every assertion about a
 * row has to click the header first — exactly what the reader does.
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
  seasonMatch: 3,
  seasonMismatch: -10,
};

const sets: AttributeSet[] = [
  {
    id: 'subs',
    label: 'Legendas',
    keyPrefix: 'subs',
    values: [
      { id: 'ptbr', label: 'PT-BR', patterns: ['/\\bptbr\\b/i'], weight: 30 },
      { id: 'eng', label: 'Inglês', patterns: ['/\\beng\\b/i'], weight: -10 },
      { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
    ],
  },
  {
    id: 'resolution',
    label: 'Resolução',
    keyPrefix: 'res',
    values: [
      { id: '1080p', label: '1080p', patterns: ['/\\b1080p\\b/i'], weight: 10 },
      { id: '720p', label: '720p', patterns: ['/\\b720p\\b/i'], weight: 5 },
    ],
  },
  {
    id: 'codec',
    label: 'Codec',
    keyPrefix: 'codec',
    values: [
      { id: 'h265', label: 'H.265', patterns: ['/\\bh265\\b/i'], weight: 6 },
      { id: 'h264', label: 'H.264', patterns: ['/\\bh264\\b/i'], weight: 3 },
    ],
  },
  {
    id: 'source',
    label: 'Fonte',
    keyPrefix: 'source',
    values: [{ id: 'WEB', label: 'WEB', patterns: ['/\\bweb\\b/i'], weight: 5 }],
  },
];

const values: ScoringValueSets = {
  sets,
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

/** A payload that carries a fifth criterion the four historical names cannot express. */
const audioSet: AttributeSet = {
  id: 'audio',
  label: 'Áudio',
  values: [
    { id: 'jpn', label: 'Japonês', patterns: ['/\\bjpn\\b/i'], weight: 6 },
    { id: 'eng', label: 'Inglês', patterns: ['/\\beng\\b/i'], weight: 4 },
  ],
};

const audioProfile: ScoringProfile = {
  ...profile,
  values: { sets: [...sets, audioSet], seederTiers: values.seederTiers },
  weights: { ...weights, audioJpn: 6, audioEng: 4 },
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

const audioDto: ScoringDTO = {
  ...dto,
  profile: audioProfile,
  defaults: audioProfile,
};

const preview: ScoringPreviewDTO = {
  releaseCount: 4,
  approvedCount: 2,
  episode: 1,
  rows: [
    {
      id: 1,
      title: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
      score: 45,
      seeders: 12,
      url: 'https://nyaa.si/view/2104695',
      isPack: false,
      file: null,
      reasons: ['subs:ptbr', 'resolution:1080p', 'title_match:Yagate Kimi ni Naru'],
    },
    {
      id: 2,
      title: '[LoliHouse] Yagate Kimi ni Naru (Batch) [1080p][PT-BR]',
      score: 38,
      seeders: 9,
      url: null,
      isPack: true,
      file: 'Yagate Kimi ni Naru - 01 [1080p][PT-BR].mkv',
      reasons: ['subs:ptbr', 'episode:match'],
    },
  ],
  describedRows: 0,
  descriptionFetches: 0,
  descriptionCacheHits: 0,
  descriptionFailures: 0,
  descriptionElapsedMs: 0,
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
  airingStatus: null,
  nextEpisodeNumber: null,
  nextEpisodeAt: null,
  coverImage: null,
  bannerImage: null,
  genres: [],
  description: null,
  descriptionPt: null,
  studios: [],
  averageScore: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const config: ConfigResponseDTO = {
  libraryPath: '/animes',
  downloadsPath: '/downloads',
  hubUrl: 'http://127.0.0.1:8095',
  importMode: 'copy',
  version: '0.1.0',
  indexers: ['nyaa'],
};

/** What the api stores for a patch: a named `sets` list replaces the whole list it answers. */
const mergeValues = (base: StoredValueSets, patch: Partial<ScoringValueSets>): ScoringValueSets => {
  const current = valueSetsOf({ ...profile, values: base });
  return {
    sets: patch.sets ?? current.sets,
    seederTiers: patch.seederTiers ?? current.seederTiers,
  };
};

const mergeDto = (base: ScoringDTO, patch: ScoringProfilePatch): ScoringDTO => {
  const next: ScoringProfile = {
    ...base.profile,
    values:
      patch.values === undefined
        ? base.profile.values
        : mergeValues(base.profile.values, patch.values),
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
  /** The payload the first GET answers; `dto` when omitted. */
  initialDto?: ScoringDTO;
  /** The payload the preview answers; `preview` when omitted. */
  previewDto?: ScoringPreviewDTO;
}

const stubApi = (options: StubOptions = {}) => {
  const calls: RecordedCall[] = [];
  let current = options.initialDto ?? dto;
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
      return Promise.resolve(jsonResponse(200, options.previewDto ?? preview));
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
  // Escaped: a criterion label may carry parentheses ("Legendas (descrição)").
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const toggle = within(card as HTMLElement).getByRole('button', {
    name: new RegExp(`^${escaped}`),
  });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
  return card as HTMLElement;
};

const seriesOf = (body: Record<string, unknown>): Record<string, unknown> =>
  body['values'] as Record<string, unknown>;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('<ScoringGlobalPage /> values', () => {
  it('renders one row per value of every criterion with its weight and patterns', async () => {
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

    const codecCard = sectionCard('Codec');
    expect(
      (within(codecCard).getByLabelText('Rótulo do valor 1 de Codec') as HTMLInputElement).value,
    ).toBe('H.265');
    expect(within(codecCard).getByText('/\\bh265\\b/i')).toBeTruthy();

    expect(
      (
        within(sectionCard('Fonte')).getByLabelText(
          'Rótulo do valor 1 de Fonte',
        ) as HTMLInputElement
      ).value,
    ).toBe('WEB');
    expect(
      (within(sectionCard('Seeders')).getByLabelText('Peso da faixa 10+') as HTMLInputElement)
        .value,
    ).toBe('6');
  });

  it('renders every section the payload names, including a fifth criterion', async () => {
    stubApi({ initialDto: audioDto });
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    const audio = sectionCard('Áudio');
    expect(
      (within(audio).getByLabelText('Rótulo do valor 1 de Áudio') as HTMLInputElement).value,
    ).toBe('Japonês');
    expect(
      (within(audio).getByLabelText('Rótulo do valor 2 de Áudio') as HTMLInputElement).value,
    ).toBe('Inglês');
    expect(
      (within(audio).getByLabelText('Peso de Japonês em Áudio') as HTMLInputElement).value,
    ).toBe('6');
    expect(
      (within(audio).getByLabelText('Peso de Inglês em Áudio') as HTMLInputElement).value,
    ).toBe('4');
    expect(within(audio).getByText('/\\bjpn\\b/i')).toBeTruthy();

    for (const title of ['Legendas', 'Resolução', 'Codec', 'Fonte', 'Áudio']) {
      expect(sectionCard(title)).toBeTruthy();
    }
  });

  it('keeps the reserved fallback of Legendas and removes every other value', async () => {
    stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    const legenda = sectionCard('Legendas');
    expect(
      (within(legenda).getByLabelText('Rótulo do valor 3 de Legendas') as HTMLInputElement).value,
    ).toBe('Sem sinal');
    // A row asks for one name and one number: no id field, no block switch (T13.8).
    expect(within(legenda).queryByLabelText(/^Identificador do valor/)).toBeNull();
    expect(within(legenda).queryByLabelText(/^Bloquear lançamentos/)).toBeNull();
    expect(within(legenda).queryByRole('switch')).toBeNull();
    expect(within(legenda).queryByRole('button', { name: 'Remover Sem sinal' })).toBeNull();
    expect(within(legenda).getByRole('button', { name: 'Remover PT-BR' })).toBeTruthy();
    expect(within(legenda).getByRole('button', { name: 'Remover Inglês' })).toBeTruthy();
    expect(
      within(sectionCard('Resolução')).getByRole('button', { name: 'Remover 1080p' }),
    ).toBeTruthy();
    // The section itself cannot be removed either.
    expect(within(legenda).queryByRole('button', { name: 'Remover critério' })).toBeNull();
  });

  it('adds a criterion named Áudio and saves the whole criteria list', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('button', { name: 'Adicionar regra' }));
    fireEvent.change(screen.getByLabelText('Rótulo do critério'), { target: { value: 'Áudio' } });

    // The form asks for one name: the id that names the weight keys is derived from it (T13.8).
    expect(screen.queryByLabelText('Identificador do critério')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Criar critério' }));

    const audio = sectionCard('Áudio');
    const firstValueLabel = within(audio).getByLabelText(
      'Rótulo do valor 1 de Áudio',
    ) as HTMLInputElement;
    expect(firstValueLabel.value).toBe('');
    // The id is derived from the name: the reader only types `Japonês`.
    fireEvent.change(firstValueLabel, { target: { value: 'Japonês' } });

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;
    const savedSets = seriesOf(body)['sets'] as AttributeSet[];

    expect(savedSets.map((set) => set.id)).toEqual([
      'subs',
      'resolution',
      'codec',
      'source',
      'audio',
    ]);
    expect(savedSets[4]).toEqual({
      id: 'audio',
      label: 'Áudio',
      values: [{ id: 'japones', label: 'Japonês', patterns: [], weight: 0 }],
    });
    expect(await screen.findByText('Regras salvas.')).toBeTruthy();
  });

  it('asks for the rule source and saves a numeric band when Seeders is chosen', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('button', { name: 'Adicionar regra' }));
    // The form opens on the title source: a label and an id, no numeric band fields.
    expect(screen.getByLabelText('Rótulo do critério')).toBeTruthy();
    expect(screen.queryByLabelText('Seeders mínimos da nova faixa')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Fonte da regra' }));
    fireEvent.click(screen.getByRole('option', { name: 'Seeders do torrent' }));

    expect(screen.queryByLabelText('Rótulo do critério')).toBeNull();
    fireEvent.change(screen.getByLabelText('Seeders mínimos da nova faixa'), {
      target: { value: '100' },
    });
    fireEvent.change(screen.getByLabelText('Seeders máximos da nova faixa'), {
      target: { value: '199' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar faixa' }));

    const seeders = sectionCard('Seeders');
    expect(within(seeders).getByLabelText('Seeders mínimos da faixa 3')).toBeTruthy();
    expect(within(seeders).getByLabelText('Seeders máximos da faixa 3')).toBeTruthy();
    expect(within(seeders).getByText('100–199')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;
    expect(seriesOf(body)['seederTiers']).toEqual([
      { minSeeders: 10, weight: 6 },
      { minSeeders: 1, weight: 2 },
      { minSeeders: 100, maxSeeders: 199, weight: 0 },
    ]);
  });

  it('creates a description criterion with built-in marks and saves them (T14.1)', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('button', { name: 'Adicionar regra' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fonte da regra' }));
    fireEvent.click(screen.getByRole('option', { name: 'Descrição do torrent' }));
    fireEvent.change(screen.getByLabelText('Rótulo do critério'), {
      target: { value: 'Legendas (descrição)' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar critério' }));

    const card = sectionCard('Legendas (descrição)');
    // The card names its source, and the row edits marks instead of patterns.
    expect(within(card).getByText('Descrição do torrent')).toBeTruthy();
    expect(within(card).queryByLabelText('Padrões do valor 1 de Legendas (descrição)')).toBeNull();
    const marks = within(card).getByRole('group', {
      name: 'Marcas do valor PT-BR em Legendas (descrição)',
    });
    expect(within(marks).getByRole('button', { name: 'PT-BR' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    // Turning a mark off leaves the value matcherless; turning another one on marks it again.
    fireEvent.click(within(marks).getByRole('button', { name: 'Multi' }));
    expect(within(marks).getByRole('button', { name: 'Multi' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;
    const savedSets = seriesOf(body)['sets'] as AttributeSet[];
    const saved = savedSets[savedSets.length - 1]!;

    expect(saved).toMatchObject({ id: 'legendas-descricao', source: 'description' });
    expect(saved.values[0]).toEqual({
      id: 'ptbr',
      label: 'PT-BR',
      patterns: [],
      tokens: ['ptbr', 'multi'],
      weight: 12,
    });
    expect(saved.values[saved.values.length - 1]).toEqual({
      id: 'unknown',
      label: 'Sem sinal',
      patterns: [],
      weight: 0,
    });
    expect(await screen.findByText('Regras salvas.')).toBeTruthy();
  });

  it('removes a whole criterion and saves the shortened list', async () => {
    const { calls } = stubApi({ initialDto: audioDto });
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    const audio = sectionCard('Áudio');
    fireEvent.click(within(audio).getByRole('button', { name: 'Remover critério' }));

    expect(screen.queryByText('Áudio', { selector: '.ui-card-title' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;
    const savedSets = seriesOf(body)['sets'] as AttributeSet[];

    expect(savedSets.map((set) => set.id)).toEqual(['subs', 'resolution', 'codec', 'source']);
    expect(body).not.toHaveProperty('weights');
  });

  it('adds a resolution value and saves only the criteria list', async () => {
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
        sets: sets.map((set) =>
          set.id === 'resolution'
            ? {
                ...set,
                values: [...set.values, { id: '1440p', label: '1440p', patterns: [], weight: 40 }],
              }
            : set,
        ),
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

    const codecCard = sectionCard('Codec');
    fireEvent.click(within(codecCard).getByRole('button', { name: 'Remover H.264' }));
    fireEvent.click(within(codecCard).getByRole('button', { name: 'Remover H.264' }));

    expect(within(codecCard).queryByLabelText('Peso de H.264 em Codec')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;
    expect(body).toEqual({
      values: {
        sets: sets.map((set) =>
          set.id === 'codec'
            ? { ...set, values: set.values.filter((rule) => rule.id !== 'h264') }
            : set,
        ),
      },
    });

    await waitFor(() => expect(screen.queryByText('H.264')).toBeNull());
  });

  it('renames a value without moving its weight key', async () => {
    const { calls } = stubApi({ initialDto: audioDto });
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    const audio = sectionCard('Áudio');
    fireEvent.change(within(audio).getByLabelText('Rótulo do valor 1 de Áudio'), {
      target: { value: 'Japonês (dub)' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;

    // A saved value keeps its id, so the number stays under `audioJpn` (T13.8: only the name is
    // editable, the id names the key and must not drift with a typo).
    expect(body).not.toHaveProperty('weights');
    const savedSets = seriesOf(body)['sets'] as AttributeSet[];
    expect(savedSets.find((set) => set.id === 'audio')?.values[0]).toEqual({
      id: 'jpn',
      label: 'Japonês (dub)',
      patterns: ['/\\bjpn\\b/i'],
      weight: 6,
    });
  });

  it('saves a very negative weight as the way to never download a value', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.change(screen.getByLabelText('Peso de Inglês em Legendas'), {
      target: { value: '-100' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(callsTo(calls, 'PATCH', '/api/v1/scoring')).toHaveLength(1));
    const body = callsTo(calls, 'PATCH', '/api/v1/scoring')[0]?.body as Record<string, unknown>;

    expect(body['weights']).toEqual({ subsEng: -100 });
    // Nothing else travels: the criteria list is untouched and no value carries a flag.
    expect(Object.keys(body)).toEqual(['weights']);
    expect(JSON.stringify(body)).not.toContain('reject');
  });

  it('restores the defaults from the answer behind DELETE', async () => {
    const defaultsProfile: ScoringProfile = {
      ...profile,
      values: {
        ...values,
        sets: sets.map((set) =>
          set.id === 'subs'
            ? {
                ...set,
                values: [
                  { id: 'ptbr', label: 'PT-BR', patterns: ['/\\bptbr\\b/i'], weight: 30 },
                  { id: 'eng', label: 'Inglês', patterns: ['/\\beng\\b/i'], weight: -8 },
                  { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
                ],
              }
            : set,
        ),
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
            'values:sets:resolution:duplicate_value:1440p',
            'categories:invalid:13',
            'values:sets:subs:unknown:expected_integer',
            'values:sets:audio:duplicate_value:jpn',
          ],
          errors: [
            'values:sets:resolution:duplicate_value:1440p',
            'categories:invalid:13',
            'values:sets:subs:unknown:expected_integer',
            'values:sets:audio:duplicate_value:jpn',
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
    expect(alert.textContent).toContain('O critério Resolução já tem o valor 1440p.');
    expect(alert.textContent).toContain('A categoria `13` é inválida; use o formato 1_3.');
    expect(alert.textContent).toContain(
      'O peso de unknown em Legendas precisa ser um número inteiro.',
    );
    expect(alert.textContent).toContain('O critério audio já tem o valor jpn.');
  });
});

describe('<ScoringGlobalPage /> preview', () => {
  it('posts the selected series and profile, then renders the ranked list (T15.3)', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    await waitFor(() => {
      expect(callsTo(calls, 'POST', '/api/v1/scoring/preview')).toHaveLength(1);
    });
    const body = callsTo(calls, 'POST', '/api/v1/scoring/preview')[0]?.body as {
      seriesId: number;
      profile: ScoringProfile;
    };
    expect(body.seriesId).toBe(7);
    expect(body.profile).toEqual(cleanProfile(profile));

    const table = await screen.findByLabelText('Prévia da pontuação global');
    expect(
      screen.getByText(/Download automático pega a primeira linha desta lista\./),
    ).toBeTruthy();
    // One score per row: no `Antes`/`Depois` pair, no verdict, no `→`.
    expect(within(table).queryByRole('columnheader', { name: 'Antes' })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: 'Depois' })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: 'Veredito' })).toBeNull();
    expect(within(table).getByRole('columnheader', { name: 'Pontos' })).toBeTruthy();
    expect(within(table).getByText('45')).toBeTruthy();
    expect(within(table).getByText('38')).toBeTruthy();
    expect(table.textContent).not.toContain('→');
  });

  it('opens the release page in a new tab and names the file a pack would fetch (T15.3)', async () => {
    stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    const link = await screen.findByRole('link', {
      name: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
    });
    expect(link.getAttribute('href')).toBe('https://nyaa.si/view/2104695');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');

    // No url: the title is text, never an invented link.
    const batch = screen.getByText('[LoliHouse] Yagate Kimi ni Naru (Batch) [1080p][PT-BR]');
    expect(batch.closest('a')).toBeNull();

    const file = screen.getByText('Yagate Kimi ni Naru - 01 [1080p][PT-BR].mkv');
    expect(file.className).toContain('ui-form-hint');
    expect(batch.parentElement?.contains(file)).toBe(true);
    expect(screen.getAllByText(/\.mkv$/)).toHaveLength(1);

    // Nothing about the diff or the page reads it took to score.
    expect(screen.queryByText(/scores mudam/)).toBeNull();
    expect(screen.queryByText(/lidos na página do torrent/)).toBeNull();
    expect(screen.queryByText(/Download automático —/)).toBeNull();
  });

  it('never describes the delta, even when the payload still carries the counters (T15.3)', async () => {
    const withCounters = {
      ...preview,
      changedScore: 1,
      changedVerdict: 1,
      describedRows: 2,
      descriptionFetches: 1,
      descriptionCacheHits: 1,
      descriptionFailures: 0,
      descriptionElapsedMs: 1200,
    } as ScoringPreviewDTO;
    stubApi({ previewDto: withCounters });
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    expect(await screen.findByLabelText('Prévia da pontuação global')).toBeTruthy();
    expect(screen.queryByText(/scores mudam/)).toBeNull();
    expect(screen.queryByText(/vereditos mudam/)).toBeNull();
    expect(screen.queryByText(/lidos na página do torrent/)).toBeNull();
  });

  it('sends the chosen episode and hides the selector when the answer has no episode (T15.3)', async () => {
    const { calls } = stubApi();
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    await screen.findByLabelText('Prévia da pontuação global');
    // The first call names no episode: the api resolves the next one without a file.
    const firstBody = callsTo(calls, 'POST', '/api/v1/scoring/preview')[0]?.body as {
      episode?: number;
    };
    expect(firstBody.episode).toBeUndefined();

    const selector = screen.getByLabelText('Episódio da prévia do download');
    expect(selector).toHaveProperty('value', '1');

    fireEvent.change(selector, { target: { value: '4' } });

    await waitFor(() => {
      const bodies = callsTo(calls, 'POST', '/api/v1/scoring/preview');
      expect((bodies.at(-1)?.body as { episode?: number }).episode).toBe(4);
    });
  });

  it('hides the episode selector when the payload answers a film (T15.3)', async () => {
    stubApi({ previewDto: { ...preview, episode: null } });
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    // A film has no episode: the ranking is still a list, without an episode to simulate.
    expect(await screen.findByLabelText('Prévia da pontuação global')).toBeTruthy();
    expect(screen.queryByLabelText('Episódio da prévia do download')).toBeNull();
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
      approvedCount: 0,
      episode: null,
      rows: [],
      describedRows: 0,
      descriptionFetches: 0,
      descriptionCacheHits: 0,
      descriptionFailures: 0,
      descriptionElapsedMs: 0,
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

  it('says nothing was approved instead of rendering an empty table (T15.3)', async () => {
    stubApi({
      previewDto: { ...preview, releaseCount: 4, approvedCount: 0, rows: [] },
    });
    render(<ScoringGlobalPage />);
    await screen.findByRole('heading', { name: 'Regras de pontuação' });

    fireEvent.click(screen.getByRole('tab', { name: '4. Prévia' }));
    fireEvent.click(screen.getByRole('button', { name: 'Série para a prévia' }));
    fireEvent.click(screen.getByRole('option', { name: 'Yagate Kimi ni Naru' }));

    expect(await screen.findByText('Nenhum lançamento aprovado')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('global rules navigation', () => {
  it('marks Regras active on /scoring and Biblioteca on / (T48 sidebar)', async () => {
    stubApi();
    window.history.pushState({}, '', '/scoring');
    render(<App />);

    const nav = await screen.findByRole('navigation', { name: 'Seções' });
    expect(within(nav).getByRole('link', { name: 'Regras' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(
      within(nav).getByRole('link', { name: 'Biblioteca' }).getAttribute('aria-current'),
    ).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Regras de pontuação' })).toBeTruthy();

    cleanup();
    window.history.pushState({}, '', '/');
    render(<App />);

    const homeNav = await screen.findByRole('navigation', { name: 'Seções' });
    expect(
      within(homeNav).getByRole('link', { name: 'Regras' }).getAttribute('aria-current'),
    ).toBeNull();
    expect(
      within(homeNav).getByRole('link', { name: 'Biblioteca' }).getAttribute('aria-current'),
    ).toBe('page');
  });
});
