import type { ReactElement } from 'react';
import type { AnimePreviewDTO } from '../../api/types';
import type { TvFocusApi, TvStopMap } from '../useTvFocus';

/**
 * The preview screen's text and its painted pieces, outside the page.
 *
 * The page is the flow (read the entry, add it, leave for the shelf); this module is everything it
 * paints and the words it paints with. Splitting them keeps the screen's stop map a statement of its
 * own — one vertical column, said once — instead of a comment in the middle of its render.
 */

/** What one stop of the preview does. `null` run means the action is painted disabled. */
export interface PreviewStop {
  key: string;
  label: string;
  description: string;
  run: (() => void) | null;
  tone: 'neutral' | 'accent' | 'info' | 'danger';
}

/** `2018 · TV · 13 episódios`, with every unknown part left out. */
export function previewMeta(entry: {
  year: number | null;
  format: string | null;
  episodesTotal: number | null;
}): string {
  const episodes =
    entry.episodesTotal === null
      ? null
      : `${entry.episodesTotal} ${entry.episodesTotal === 1 ? 'episódio' : 'episódios'}`;
  return [entry.year === null ? null : String(entry.year), entry.format, episodes]
    .filter((part): part is string => part !== null && part.trim() !== '')
    .join(' · ');
}

/** The title the screen leads with: romaji, then English, then native. */
export function previewTitle(entry: AnimePreviewDTO | null): string {
  if (entry === null) return 'Anime';
  for (const title of [entry.titleRomaji, entry.titleEnglish, entry.titleNative]) {
    if (typeof title === 'string' && title.trim() !== '') return title.trim();
  }
  return 'Anime';
}

/**
 * The screen's stop graph: one row, declared as the vertical column it is.
 *
 * Without the map the generic shelf walk treated ←/→ as a ring — `→` on «Apenas adicionar» wrapped
 * to «Voltar» — which is a horizontal walk in a screen that has no horizontal neighbour: the ring
 * floated through a vertical list. The map says so in one line: ↑/↓ walk the buttons, ←/→ have
 * nowhere to go and clamp.
 */
export const previewStopMap = (count: number): TvStopMap => [{ axis: 'vertical', count }];

/** The stop's spoken name: its label, and its sentence when it has one. */
const stopLabel = (stop: PreviewStop): string =>
  stop.description === '' ? stop.label : `${stop.label}: ${stop.description}`;

/** The blurred cover behind the screen; nothing at all when AniList has no image. */
export function PreviewBackdrop({ cover }: { cover: string | null }): ReactElement | null {
  if (cover === null) return null;
  return (
    <div className="tv-preview-backdrop" aria-hidden="true">
      <img className="tv-preview-backdrop-image" src={cover} alt="" />
      <div className="tv-preview-scrim" />
    </div>
  );
}

/** The poster, or the two letters of the title when there is no cover to paint. */
export function PreviewPoster({
  cover,
  title,
}: {
  cover: string | null;
  title: string;
}): ReactElement {
  if (cover === null) {
    return (
      <div className="tv-preview-poster tv-preview-poster-fallback" aria-hidden="true">
        {title.slice(0, 2).toUpperCase()}
      </div>
    );
  }
  return <img className="tv-preview-poster" src={cover} alt="" data-tv-preview-cover />;
}

/** The three sentences the screen can owe the viewer while the read or the add is in flight. */
export function PreviewNotices({
  loading,
  error,
  addError,
}: {
  loading: boolean;
  error: string | null;
  addError: string | null;
}): ReactElement {
  return (
    <>
      {loading ? (
        <p className="tv-preview-status" role="status">
          Carregando…
        </p>
      ) : null}
      {error === null ? null : (
        <p className="tv-preview-status" role="alert">
          Não foi possível carregar a prévia: {error}
        </p>
      )}
      {addError === null ? null : (
        <p className="tv-preview-status" role="alert">
          Não foi possível adicionar: {addError}
        </p>
      )}
    </>
  );
}

/** The row of large buttons the ring walks, one per stop of the preview. */
export function PreviewActions({
  stops,
  adding,
  ring,
}: {
  stops: readonly PreviewStop[];
  adding: boolean;
  ring: TvFocusApi;
}): ReactElement {
  return (
    <div className="tv-preview-actions" role="group" aria-label="Ações da prévia">
      {stops.map((stop, index) => (
        <button
          type="button"
          key={stop.key}
          className="tv-preview-action"
          data-tv-card
          data-action-id={stop.key}
          data-tone={stop.tone}
          data-focused={ring.isFocused(0, index) ? 'true' : 'false'}
          tabIndex={-1}
          ref={ring.registerCard(0, index)}
          onClick={() => {
            ring.focusOn(0, index);
            stop.run?.();
          }}
          aria-label={stopLabel(stop)}
          aria-disabled={stop.run === null ? 'true' : undefined}
        >
          <span className="tv-preview-action-label">
            {adding && stop.key !== 'back' ? 'Adicionando…' : stop.label}
          </span>
          <span className="tv-preview-action-description">{stop.description}</span>
        </button>
      ))}
    </div>
  );
}
