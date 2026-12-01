import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config/config.js';
import { MAX_CUE_CHARS, splitCue, TranslatorClient } from './series.translation.js';

/**
 * The synopsis translator client (T41): the same `POST /cues` the player uses for subtitles, one
 * text cue in and the translated text out. Every failure is a `null` — the refresh then keeps the
 * original description — so the specs pin the contract and the failure path, with `fetch` stubbed.
 */

const client = (env: Record<string, string> = {}): TranslatorClient =>
  new TranslatorClient(
    loadConfig({
      TRANSLATOR_URL: 'http://translator.test:8080',
      ...env,
    }),
  );

const jsonResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as unknown as Response;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TranslatorClient', () => {
  it('posts one cue to /cues and answers the translated text', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(200, { cues: [{ id: '0', start: 0, end: 0, text: 'Sinopse traduzida.' }] }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const translated = await client().translate('Translated synopsis.');

    expect(translated).toBe('Sinopse traduzida.');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://translator.test:8080/cues');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      cues: [{ id: '0', start: 0, end: 0, text: 'Translated synopsis.' }],
    });
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');
  });

  it('splits a synopsis longer than one cue, keeping every sentence', async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { cues: { text: string }[] };
      return Promise.resolve(
        jsonResponse(200, {
          cues: body.cues.map((cue, index) => ({ ...cue, id: String(index) })),
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const long = `${'a'.repeat(3_000)}. ${'b'.repeat(2_000)}.`;
    const translated = await client().translate(long);

    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    expect(translated).toContain('a');
    expect(translated).toContain('b');
  });

  it.each([
    ['a refusing translator', () => Promise.resolve(jsonResponse(503, { error: 'model' }))],
    ['a malformed answer', () => Promise.resolve(jsonResponse(200, { cues: [] }))],
    ['a transport error', () => Promise.reject(new TypeError('fetch failed'))],
  ])('answers null for %s', async (_label, answer) => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(answer));

    await expect(client().translate('A synopsis.')).resolves.toBeNull();
  });

  it('never calls the translator for blank text', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(client().translate('   ')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('splitCue — the split modes', () => {
  it('answers no cue at all for a blank text', () => {
    expect(splitCue('')).toEqual([]);
    expect(splitCue('   ')).toEqual([]);
  });

  it('keeps a synopsis that fits one cue as one chunk', () => {
    expect(splitCue('  A short synopsis.  ')).toEqual(['A short synopsis.']);
  });

  it('packs a long synopsis on sentence boundaries, never past the cue ceiling', () => {
    const sentences = Array.from({ length: 200 }, (_, index) => `Sentence ${index} is here.`);
    const chunks = splitCue(sentences.join(' '));

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= MAX_CUE_CHARS)).toBe(true);
    // Every sentence survives, in order: packing may not drop or reorder text.
    expect(chunks.join(' ')).toBe(sentences.join(' '));
  });

  it('breaks an oversized single sentence on words', () => {
    const sentence = `${'word '.repeat(Math.ceil(MAX_CUE_CHARS / 2))}end.`;
    const chunks = splitCue(sentence);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= MAX_CUE_CHARS)).toBe(true);
    expect(chunks.join(' ')).toBe(sentence.trim());
  });

  it('keeps a token longer than one cue as its own chunk', () => {
    const token = 'x'.repeat(MAX_CUE_CHARS + 5);
    expect(splitCue(`a ${token} b`)).toEqual(['a', token, 'b']);
  });
});
