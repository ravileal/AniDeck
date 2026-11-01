import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScoringPage } from './ScoringPage';
import type { ScoringDTO, ScoringPreviewDTO, ScoringProfile } from '../api/scoring';

/**
 * T9.11 rules screen, T9.13 setup layout: four numbered tabs over the same behaviour — one weight
 * stepper per attribute value, the changed-key-only PATCH, the defaults body behind "Restaurar
 * padrão", the `N de M` preview line inside the preview tab and every 400 error shown.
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

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: ['camrip'],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  weights: { ...weights },
};

const dto: ScoringDTO = {
  seriesId: 7,
  profile,
  defaults: { ...profile, weights: { ...weights, subsEng: -10 } },
  stored: false,
  releaseCount: 2,
  attributes: [
    {
      key: 'subs',
      label: 'Legendas',
      values: [
        { value: 'ptbr', label: 'PT-BR', count: 2, weight: 30 },
        { value: 'eng', label: 'Inglês', count: 0, weight: -10 },
      ],
    },
    {
      key: 'resolution',
      label: 'Resolução',
      values: [{ value: '1080p', label: '1080p', count: 2, weight: 10 }],
    },
  ],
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
      reasons: ['subs:ptbr', 'resolution:1080p', 'title_match:Yagate Kimi ni Naru', 'extra'],
    },
  ],
};

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

type PatchAnswer = (body: unknown) => { status: number; body: unknown };

const stubApi = (patchAnswer: PatchAnswer = () => ({ status: 200, body: dto })) => {
  const calls: RecordedCall[] = [];
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as unknown);
    calls.push({ url, method, body });

    if (method === 'GET' && url === '/api/v1/series/7/scoring') {
      return Promise.resolve(jsonResponse(200, dto));
    }
    if (method === 'POST' && url.startsWith('/api/v1/series/7/scoring/preview')) {
      return Promise.resolve(jsonResponse(200, preview));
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

  // 340 clicks, one full re-render each: the 5 s default is a coin toss on a loaded host, so the
  // budget is explicit instead of leaving the gate flaky.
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

  it('sends the defaults body for Restaurar padrão', async () => {
    const { calls } = stubApi();
    renderPage();

    await screen.findByLabelText('Peso de Legendas para PT-BR');
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar padrão' }));

    await waitFor(() => expect(lastCall(calls, 'PATCH')).toBeDefined());
    expect(lastCall(calls, 'PATCH')?.body).toEqual(dto.defaults);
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

  it('renders the N de M preview line after an edit', async () => {
    stubApi();
    renderPage();

    const eng = await screen.findByLabelText('Peso de Legendas para Inglês');
    fireEvent.change(eng, { target: { value: '5' } });

    clickTab('4. Prévia');
    expect(await screen.findByText('1 de 2 scores mudam, 1 vereditos mudam')).toBeTruthy();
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
    expect(screen.getByText('40 → 45')).toBeTruthy();
    expect(screen.getByText('Em dúvida → Aprovado')).toBeTruthy();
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
