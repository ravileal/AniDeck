import type { Provider } from '@nestjs/common';
import { APP_CONFIG } from '../config/config.module.js';
import type { AppConfig } from '../config/config.js';

/**
 * The stack translator, as the metadata refresh needs it (T41).
 *
 * The translator is already the subtitle pipeline's en→pt-BR engine, and its `POST /cues` contract
 * is text-in/text-out: the same shape the player sends while translating subtitles live. The
 * synopsis is one cue with an empty timing, so no new translator route and no second model are
 * introduced — the tracker reuses the running service.
 *
 * Failure is always a value, never an exception: a synopsis that cannot be translated must not fail
 * the metadata refresh, and the DTO falls back to the original description.
 */

/** DI token; inject with `@Inject(TRANSLATOR_CLIENT)`. */
export const TRANSLATOR_CLIENT = Symbol('ANIME_TRACKER_TRANSLATOR_CLIENT');

/** Budget of one translation call. A 2 000-character synopsis is well under the model's latency. */
export const TRANSLATOR_TIMEOUT_MS = 30_000;

/** The translator's maximum cue length (`MAX_CUE_BYTES` on its side); longer text is split. */
const MAX_CUE_CHARS = 3_500;

export interface TranslatorPort {
  /** The text in pt-BR, or `null` when the translator is unavailable or refused the request. */
  translate(text: string): Promise<string | null>;
}

export class TranslatorClient implements TranslatorPort {
  private readonly url: string;

  constructor(config: AppConfig) {
    this.url = config.translatorUrl.replace(/\/+$/, '');
  }

  async translate(text: string): Promise<string | null> {
    if (this.url === '') return null;
    const chunks = splitCue(text);
    if (chunks.length === 0) return null;

    const translated: string[] = [];
    for (const chunk of chunks) {
      const answer = await this.translateChunk(chunk);
      if (answer === null) return null;
      translated.push(answer);
    }
    // No cap here: the input is the stored description (already capped by the metadata mapper),
    // and a translated synopsis must stay complete for the hero block that prints it.
    return translated.join(' ').replace(/\s+/g, ' ').trim();
  }

  private async translateChunk(text: string): Promise<string | null> {
    try {
      const response = await fetch(`${this.url}/cues`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ cues: [{ id: '0', start: 0, end: 0, text }] }),
        signal: AbortSignal.timeout(TRANSLATOR_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const body: unknown = await response.json();
      const cues = asRecord(body).cues;
      if (!Array.isArray(cues) || cues.length === 0) return null;
      const answer = asRecord(cues[0]).text;
      if (typeof answer !== 'string' || answer.trim() === '') return null;
      return answer.trim();
    } catch {
      return null;
    }
  }
}

/** Real provider: one client per process, reading the configured stack address. */
export const translatorClientProvider: Provider = {
  provide: TRANSLATOR_CLIENT,
  useFactory: (config: AppConfig): TranslatorPort => new TranslatorClient(config),
  inject: [APP_CONFIG],
};

/**
 * Splits an oversized synopsis on sentence boundaries, then on spaces, so a cue never exceeds the
 * translator's own 4 KB ceiling. Ordinary synopses are one chunk and take one call.
 */
const splitCue = (text: string): string[] => {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  if (trimmed.length <= MAX_CUE_CHARS) return [trimmed];

  const chunks: string[] = [];
  let current = '';
  for (const sentence of trimmed.split(/(?<=[.!?…])\s+/)) {
    if (sentence.length > MAX_CUE_CHARS) {
      if (current !== '') {
        chunks.push(current);
        current = '';
      }
      for (const word of sentence.split(/\s+/)) {
        if (current.length + word.length + 1 > MAX_CUE_CHARS && current !== '') {
          chunks.push(current);
          current = '';
        }
        current = current === '' ? word : `${current} ${word}`;
      }
      continue;
    }
    if (current.length + sentence.length + 1 > MAX_CUE_CHARS && current !== '') {
      chunks.push(current);
      current = '';
    }
    current = current === '' ? sentence : `${current} ${sentence}`;
  }
  if (current !== '') chunks.push(current);
  return chunks;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
