import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScoringPage } from './ScoringPage';
import type {
  ScoringDTO,
  ScoringPreviewDTO,
  ScoringProfile,
  ScoringValueSets,
} from '../api/scoring';

/**
 * T9.11 rules screen, T9.13 setup layout, T11.4 global inheritance: four numbered tabs over the
 * same behaviour — one weight stepper per attribute value keyed by the API, the changed-key-only
 * PATCH, "Restaurar padrão" deleting the series override, the source banner, the `N de M` preview
 * line inside the preview tab and every 400 error shown.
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

const values: ScoringValueSets = {
  sets: [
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
      values: [{ id: 'h265', label: 'H.265', patterns: ['/\\bh265\\b/i'], weight: 6 }],
    },
    {
      id: 'source',
      label: 'Fonte',
      keyPrefix: 'source',
      values: [{ id: 'WEB', label: 'WEB', patterns: ['/\\bweb\\b/i'], weight: 5 }],
    },
  ],
  seederTiers: [{ minSeeders: 10, weight: 6 }],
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
  seriesId: 7,
  source: 'defaults',
  profile,
  defaults: { ...profile, weights: { ...weights, subsEng: -10 } },
  stored: false,
  releaseCount: 2,
  attributes: [
    {
      key: 'subs',
      label: 'Legendas',
      values: [
        { value: 'ptbr', label: 'PT-BR', count: 2, weight: 30, key: 'subsPtbr' },
        { value: 'eng', label: 'Inglês', count: 0, weight: -10, key: 'subsEng' },
      ],
    },
    {
      key: 'resolution',
      label: 'Resolução',
      values: [{ value: '1080p', label: '1080p', count: 2, weight: 10, key: 'res1080p' }],
    },
  ],
};

const preview: ScoringPreviewDTO = {
  releaseCount: 3,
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
      reasons: ['subs:ptbr', 'resolution:1080p', 'title_match:Yagate Kimi ni Naru', 'extra'],
    },
    {
      id: 2,
      title: '[LoliHouse] Yagate Kimi ni Naru (Batch) [1080p][PT-BR]',
      score: 41,
      seeders: 8,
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

type PatchAnswer = (body: unknown) => { status: number; body: unknown };

interface StubOptions {
  /** GET answers consumed in order; the last one repeats when only one is given. */
  get?: ScoringDTO[];
  deleteAnswer?: { status: number; body?: unknown };
  /** The payload the preview answers; the shared fixture when omitted. */
  previewDto?: ScoringPreviewDTO;
}

const stubApi = (
  patchAnswer: PatchAnswer = () => ({ status: 200, body: dto }),
  options: StubOptions = {},
) => {
  const calls: RecordedCall[] = [];
  const getAnswers = options.get === undefined ? [] : [...options.get];
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown);
    calls.push({ url, method, body });

    if (method === 'GET' && url === '/api/v1/series/7/scoring') {
      const next = getAnswers.length > 1 ? getAnswers.shift() : getAnswers[0];
      return Promise.resolve(jsonResponse(200, next ?? dto));
    }
    if (method === 'POST' && url.startsWith('/api/v1/series/7/scoring/preview')) {
      return Promise.resolve(jsonResponse(200, options.previewDto ?? preview));
    }
    if (method === 'DELETE' && url === '/api/v1/series/7/scoring') {
      const answer = options.deleteAnswer ?? { status: 204 };
      return Promise.resolve(jsonResponse(answer.status, answer.body));
    }
    if (method === 'PATCH' && url === '/api/v1/series/7/scoring') {
      const answer = patchAnswer(body);
      return Promise.resolve(jsonResponse(answer.status, answer.body));
    }
    return Promise.resolve(jsonResponse(404, { error: 'not_found' }));
  });
  vi.stubGlobal('fetch', mock);
  return { mock, calls };
};

const renderPage = (): ReturnType<typeof render> =>
  render(
    <MemoryRouter initialEntries={['/series/7/scoring']}>
      <Routes>
        <Route path="/series/:id/scoring" element={<ScoringPage />} />
      </Routes>
    </MemoryRouter>,
  );

const clickTab = (name: string): void => {
  fireEvent.click(screen.getByRole('tab', { name }));
};

/** The stepper has no native spinner: increase/decrease are the only deterministic way to move. */
const clickStepper = (direction: 'Increase' | 'Decrease', label: string, times: number): void => {
  for (let index = 0; index < times; index += 1) {
    fireEvent.click(screen.getByRole('button', { name: `${direction} ${label}` }));
  }
};

const lastCall = (calls: RecordedCall[], method: string): RecordedCall | undefined =>
  [...calls].reverse().find((call) => call.method === method);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ScoringPage', () => {
  it('renders one weight input per attribute value with the effective weight', async () => {
    stubApi();
    renderPage();

    const ptbr = await screen.findByLabelText('Peso de Legendas para PT-BR');
    expect(ptbr).toHaveProperty('value', '30');

    expect(screen.getByLabelText('Peso de Legendas para Inglês')).toHaveProperty('value', '-10');
    expect(screen.getByLabelText('Peso de Resolução para 1080p')).toHaveProperty('value', '10');
    expect(screen.getAllByLabelText(/^Peso de /)).toHaveLength(3);

    // A zero count is shown, not hidden.
    expect(screen.getByText('0 lançamentos')).toBeTruthy();
  });

  // 340 clicks, one full re-render each: the work itself is long, so this spec keeps an explicit
  // ceiling twice the app-wide 15 s (`testTimeout` in vite.config.ts) instead of inheriting it. It
  // is a duration budget for synchronous work, not a wait budget — no `waitFor` here relies on it.
  it('keeps every weight inside the -100..100 range through the stepper buttons', async () => {
    stubApi();
    renderPage();

    const label = 'Peso de Legendas para PT-BR';
    const ptbr = await screen.findByLabelText(label);
    expect(ptbr).toHaveProperty('value', '30');

    // 30 - 135 would be -105 without the clamp.
    clickStepper('Decrease', label, 135);
    expect(screen.getByLabelText(label)).toHaveProperty('value', '-100');

    // -100 + 205 would be 105 without the clamp.
    clickStepper('Increase', label, 205);
    expect(screen.getByLabelText(label)).toHaveProperty('value', '100');
  }, 30_000);

  it('sends a PATCH with only the changed weight when Salvar is pressed', async () => {
    const { calls } = stubApi();
    renderPage();

    const eng = await screen.findByLabelText('Peso de Legendas para Inglês');
    fireEvent.change(eng, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(lastCall(calls, 'PATCH')).toBeDefined());
    expect(lastCall(calls, 'PATCH')?.body).toEqual({ weights: { subsEng: 5 } });
    expect(await screen.findByText('Regras salvas')).toBeTruthy();
  });

  // The name predates T11.4: "Restaurar padrão" no longer writes the default numbers, it deletes
  // the series override so the global rules apply again.
  it('sends the defaults body for Restaurar padrão', async () => {
    const globalDto: ScoringDTO = { ...dto, source: 'global', stored: false };
    const { calls } = stubApi(undefined, {
      get: [{ ...dto, source: 'series', stored: true }, globalDto],
    });
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão' }));

    await waitFor(() => expect(lastCall(calls, 'DELETE')?.url).toBe('/api/v1/series/7/scoring'));
    expect(lastCall(calls, 'PATCH')).toBeUndefined();
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'GET').length).toBeGreaterThanOrEqual(2),
    );
    expect(await screen.findByText('Usando as regras globais')).toBeTruthy();
  });

  it('shows the series banner and returns to the global rules with DELETE', async () => {
    const { calls } = stubApi(undefined, {
      get: [
        { ...dto, source: 'series', stored: true },
        { ...dto, source: 'global', stored: false },
      ],
    });
    renderPage();

    expect(await screen.findByText('Esta série tem regras próprias')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Editar regras globais' });
    expect(link.getAttribute('href')).toBe('/scoring');

    fireEvent.click(screen.getByRole('button', { name: 'Voltar às regras globais' }));

    await waitFor(() => expect(lastCall(calls, 'DELETE')?.url).toBe('/api/v1/series/7/scoring'));
    expect(await screen.findByText('Usando as regras globais')).toBeTruthy();
  });

  it('shows the global banner without a reset button', async () => {
    stubApi(undefined, { get: [{ ...dto, source: 'global' }] });
    renderPage();

    expect(await screen.findByText('Usando as regras globais')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Voltar às regras globais' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Editar regras globais' })).toBeTruthy();
  });

  it('shows the defaults banner when no global profile is stored', async () => {
    stubApi(undefined, { get: [{ ...dto, source: 'defaults' }] });
    renderPage();

    expect(await screen.findByText('Usando as regras padrão')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Voltar às regras globais' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Editar regras globais' })).toBeTruthy();
  });

  it('links the value sets to the global rules page', async () => {
    stubApi(undefined, { get: [{ ...dto, source: 'defaults' }] });
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    expect(screen.getByText('Os valores e os padrões são globais')).toBeTruthy();
    const links = screen
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href') === '/scoring');
    // The banner and the attributes note both point at the global rules.
    expect(links.length).toBeGreaterThanOrEqual(1);
  });

  it('edits a custom value through the key the API names', async () => {
    const custom: ScoringDTO = {
      ...dto,
      source: 'global',
      profile: { ...profile, weights: { ...weights, res1440p: 40 } },
      attributes: [
        {
          key: 'resolution',
          label: 'Resolução',
          values: [{ value: '1440p', label: '1440p', count: 1, weight: 40, key: 'res1440p' }],
        },
      ],
    };
    const { calls } = stubApi(undefined, { get: [custom] });
    renderPage();

    const input = await screen.findByLabelText('Peso de Resolução para 1440p');
    expect(input).toHaveProperty('value', '40');

    fireEvent.change(input, { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(lastCall(calls, 'PATCH')).toBeDefined());
    expect(lastCall(calls, 'PATCH')?.body).toEqual({ weights: { res1440p: 50 } });
  });

  it('renders a criterion the api sends without a code change', async () => {
    const withAudio: ScoringDTO = {
      ...dto,
      source: 'global',
      profile: { ...profile, weights: { ...weights, audioJpn: 6 } },
      attributes: [
        ...dto.attributes,
        {
          key: 'audio',
          label: 'Áudio',
          values: [{ value: 'jpn', label: 'Japonês', count: 1, weight: 6, key: 'audioJpn' }],
        },
      ],
    };
    const { calls } = stubApi(undefined, { get: [withAudio] });
    renderPage();

    const input = await screen.findByLabelText('Peso de Áudio para Japonês');
    expect(input).toHaveProperty('value', '6');
    expect(screen.getByText('Áudio', { selector: '.ui-card-title' })).toBeTruthy();
    expect(screen.getByText('1 lançamento')).toBeTruthy();

    fireEvent.change(input, { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(lastCall(calls, 'PATCH')).toBeDefined());
    expect(lastCall(calls, 'PATCH')?.body).toEqual({ weights: { audioJpn: 9 } });
  });

  it('sends only the changed list in a series patch, with no values or categories', async () => {
    const { calls } = stubApi(undefined, { get: [{ ...dto, source: 'global' }] });
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    clickTab('2. Títulos');
    fireEvent.change(screen.getByLabelText('Preferidos'), { target: { value: 'SubsPlease' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    await waitFor(() => expect(lastCall(calls, 'PATCH')).toBeDefined());
    const body = lastCall(calls, 'PATCH')?.body as Record<string, unknown>;
    expect(body).toEqual({ preferred: ['SubsPlease'] });
    expect(body).not.toHaveProperty('values');
    expect(body).not.toHaveProperty('categories');
  });

  it('renders a value with count 0 greyed, never hidden', async () => {
    stubApi();
    renderPage();

    const zero = await screen.findByText('0 lançamentos');
    expect(zero.className).toContain('ui-form-hint');
    expect(zero.getAttribute('data-empty')).toBe('true');
    expect(screen.getByLabelText('Peso de Legendas para Inglês')).toHaveProperty('value', '-10');
  });

  it('renders the four rule groups as numbered tabs in order', async () => {
    stubApi();
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '1. Atributos',
      '2. Títulos',
      '3. Tamanho e idioma',
      '4. Prévia',
    ]);
  });

  it('opens the attributes tab by default', async () => {
    stubApi();
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    const panels = screen.getAllByRole('tabpanel');
    expect(panels).toHaveLength(1);
    expect(panels[0]?.getAttribute('aria-label')).toBe('1. Atributos');
    expect(screen.getByRole('tab', { name: '1. Atributos' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByLabelText('Peso de Legendas para PT-BR')).toBeTruthy();
    // The other panels are not mounted at all.
    expect(screen.queryByLabelText('Obrigatórios')).toBeNull();
  });

  it('shows the five title lists on the 2. Títulos tab', async () => {
    stubApi();
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    clickTab('2. Títulos');

    expect(screen.getAllByRole('textbox')).toHaveLength(5);
    for (const label of [
      'Obrigatórios',
      'Preferidos',
      'Descartados',
      'Apelidos do título',
      'Grupos preferidos',
    ]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByLabelText('Descartados')).toHaveProperty('value', 'camrip');
    expect(screen.queryByLabelText('Peso de Legendas para PT-BR')).toBeNull();
  });

  it('shows the size limit and the PT-BR switch on the 3. Tamanho e idioma tab', async () => {
    stubApi();
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    clickTab('3. Tamanho e idioma');

    const size = screen.getByLabelText('Tamanho máximo (GiB)');
    expect(size).toHaveProperty('type', 'number');
    expect(size).toHaveProperty('value', '');

    const ptbr = screen.getByRole('switch', { name: 'Preferir PT-BR' });
    expect(ptbr.getAttribute('aria-checked')).toBe('true');
  });

  it('renders one score per row, with no before/after and no verdict (T15.3)', async () => {
    stubApi();
    renderPage();

    const eng = await screen.findByLabelText('Peso de Legendas para Inglês');
    fireEvent.change(eng, { target: { value: '5' } });

    clickTab('4. Prévia');

    const table = await screen.findByLabelText('Prévia da pontuação');
    expect(within(table).getByRole('columnheader', { name: 'Pontos' })).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: 'Título' })).toBeTruthy();
    expect(within(table).queryByRole('columnheader', { name: 'Veredito' })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: 'Antes' })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: 'Depois' })).toBeNull();

    // One number per row: the `x → y` pair and the verdict arrow are gone.
    expect(within(table).getByText('45')).toBeTruthy();
    expect(within(table).getByText('41')).toBeTruthy();
    expect(table.textContent).not.toContain('→');

    // Nothing about the diff, and no download card.
    expect(screen.queryByText(/scores mudam/)).toBeNull();
    expect(screen.queryByText(/Download automático —/)).toBeNull();
  });

  it('opens the torrent page in a new tab and names the file a pack would fetch (T15.3)', async () => {
    stubApi();
    renderPage();

    const eng = await screen.findByLabelText('Peso de Legendas para Inglês');
    fireEvent.change(eng, { target: { value: '5' } });

    clickTab('4. Prévia');

    const link = await screen.findByRole('link', {
      name: '[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]',
    });
    expect(link.getAttribute('href')).toBe('https://nyaa.si/view/2104695');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');

    // Without a url the title is plain text: no invented link.
    const batch = screen.getByText('[LoliHouse] Yagate Kimi ni Naru (Batch) [1080p][PT-BR]');
    expect(batch.closest('a')).toBeNull();

    // The pack row names the file the download would fetch, right under the title.
    const file = screen.getByText('Yagate Kimi ni Naru - 01 [1080p][PT-BR].mkv');
    expect(file.className).toContain('ui-form-hint');
    expect(batch.parentElement?.contains(file)).toBe(true);
    // A row that is not a pack carries no file line.
    expect(screen.getAllByText(/\.mkv$/)).toHaveLength(1);
  });

  it('says nothing was approved instead of rendering an empty table (T15.3)', async () => {
    stubApi(undefined, { previewDto: { ...preview, approvedCount: 0, rows: [] } });
    renderPage();

    const eng = await screen.findByLabelText('Peso de Legendas para Inglês');
    fireEvent.change(eng, { target: { value: '5' } });

    clickTab('4. Prévia');
    expect(await screen.findByText('Nenhum lançamento aprovado')).toBeTruthy();
    expect(screen.queryByLabelText('Prévia da pontuação')).toBeNull();
  });

  it('only mounts the preview table on the 4. Prévia tab', async () => {
    stubApi();
    renderPage();

    const eng = await screen.findByLabelText('Peso de Legendas para Inglês');
    fireEvent.change(eng, { target: { value: '5' } });

    expect(screen.queryByLabelText('Prévia da pontuação')).toBeNull();
    clickTab('4. Prévia');

    const table = await screen.findByLabelText('Prévia da pontuação');
    expect(table).toBeTruthy();
    expect(screen.getByText('[SubsPlease] Yagate Kimi ni Naru - 01 [1080p][PT-BR]')).toBeTruthy();
    // Reasons are capped at three.
    expect(
      screen.getByText('subs:ptbr · resolution:1080p · title_match:Yagate Kimi ni Naru'),
    ).toBeTruthy();
  });

  it('renders every error string of a 400 in PT-BR', async () => {
    stubApi(() => ({
      status: 400,
      body: {
        error: 'invalid_score_profile',
        message: ['weights:subsEng:out_of_range', 'weights:unknown_key:nope'],
        errors: ['weights:subsEng:out_of_range', 'weights:unknown_key:nope'],
      },
    }));
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));

    expect(await screen.findByText('O peso subsEng precisa ficar entre -100 e 100.')).toBeTruthy();
    expect(screen.getByText('Peso desconhecido: nope.')).toBeTruthy();
  });

  it('explains the empty state when the series has no stored releases', async () => {
    const empty = { ...dto, releaseCount: 0 };
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(jsonResponse(200, empty))),
    );
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    clickTab('4. Prévia');

    expect(await screen.findByText('Sem lançamentos armazenados')).toBeTruthy();
    expect(screen.queryByLabelText('Prévia da pontuação')).toBeNull();
  });
});
