import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { useParams } from 'react-router-dom';
import { toApiError } from '../api/client';
import { getPlayback, playbackErrorMessage, playerSrc } from '../api/playback';
import { fetchSeriesDetail } from '../api/series';
import type { EpisodeDTO, PlaybackDTO, PlaybackSubtitleState, SeriesDetailDTO } from '../api/types';
import { useApi } from '../state/useApi';
import { useTvFocus } from './useTvFocus';
import type { TvFocus } from './useTvFocus';
import { tvNavigation } from './tvNavigation';
import { tvFocusMemory, tvSeriesFocus } from './tvFocusMemory';

/**
 * `/tv/series/:id` — one series on the television (task T37, F3).
 *
 * Two things and nothing else: a clean header (the series' display name, its year and how many
 * episodes it holds) and the episodes themselves as cards the ring can walk. Each card says
 * `SxxEyy`, the episode's title when AniList has one, and the subtitle verdict the api will give
 * this episode right now — `PT-BR`, `ao vivo` or `sem legenda`. OK on a playable episode opens the
 * player on a *whole page* (`location.href`), never the desktop's modal: the plan's decision 3.
 *
 * The screen reads `GET /api/v1/series/:id` once, then `GET /api/v1/episodes/:id/playback` for the
 * episodes that can possibly play (`hasFile` or a queue row covering them). An episode with neither
 * cannot have an answer better than `sem arquivo`, and asking the api 167 times for Inuyasha to hear
 * that would be a request storm on a device that has one job. Every other episode keeps its badge
 * from the *status* it already carries, so the screen is still complete without the player.
 *
 * Back (Escape/461) goes up one level with `tvNavigation.back()`; the shelf it lands on restores
 * the ring to the card that was opened, because leaving to the player is a whole-page navigation
 * and the SPA's state does not survive it (`tvFocusMemory`).
 */

/** What a card prints for one episode. */
export interface TvEpisodeCard {
  /** Stable key for React and for the focus memory (`4:1`). */
  key: string;
  /** `S04E01` — the code the viewer reads first. */
  code: string;
  /** Episode title, or the plain `Episódio 1` when AniList has none. */
  title: string;
  /** `PT-BR`, `ao vivo`, `sem legenda`, or the reason there is nothing to play. */
  badge: string;
  /** `true` when the badge is the subtitle verdict, so the markup can tone it as a seal. */
  seal: boolean;
  /** CSS hook for the badge: the seal's tone, or `muted` for a reason. */
  tone: 'success' | 'warning' | 'neutral' | 'muted';
  /** Absolute player URL; `null` when this episode cannot play right now. */
  playerUrl: string | null;
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

/** `S04E01`: the season is part of the code because one tracked item is one season (T9.15). */
export const episodeCode = (season: number, number: number): string =>
  `S${pad2(season)}E${pad2(number)}`;

/** Stable identity of an episode across synthetic and persisted rows, same as the desktop's. */
export const episodeKey = (episode: EpisodeDTO): string => `${episode.season}:${episode.number}`;

/**
 * The short subtitle seal a 320px card can carry: the same verdict `playbackSubtitleBadge` paints in
 * the desktop modal, abbreviated — `tradução ao vivo` does not fit under a card title, and on a TV
 * the whole point of the word is that the translation is happening as it plays.
 */
export function episodeSeal(state: PlaybackSubtitleState | null | undefined): {
  label: string;
  tone: 'success' | 'warning' | 'neutral';
} {
  switch (state) {
    case 'ptbr':
      return { label: 'PT-BR', tone: 'success' };
    case 'live':
      return { label: 'ao vivo', tone: 'warning' };
    default:
      return { label: 'sem legenda', tone: 'neutral' };
  }
}

/**
 * Why an episode has nothing to play, in the words the card shows. `hasFile` false with no queue row
 * is the common case on a partially downloaded series; an unaired episode is not a defect and says
 * so instead of looking like a failure.
 */
export function episodeReason(episode: EpisodeDTO): string {
  if (episode.download !== null && episode.download !== undefined) return 'baixando';
  if (episode.aired !== true) return 'ainda não foi ao ar';
  return 'sem arquivo';
}

/**
 * The playback read that is worth making: an episode with no file and no queue row has no torrent
 * and no `episode_files` row behind it, so the api can only answer `enabled:false`.
 */
export function hasPlaybackCandidate(episode: EpisodeDTO): boolean {
  if (episode.id === null) return false;
  return episode.hasFile === true || (episode.download ?? null) !== null;
}

/**
 * One episode as a card. `playback` is the api's answer for it (`null` while the read is in flight
 * or when it was not worth asking for); the header facts are the series' own.
 */
export function episodeCard(episode: EpisodeDTO, playback: PlaybackDTO | null): TvEpisodeCard {
  const code = episodeCode(episode.season, episode.number);
  const title =
    episode.title === null || episode.title.trim() === ''
      ? `Episódio ${episode.number}`
      : episode.title.trim();

  // `enabled` is the api's verdict and it wins over a URL that happens to be assembleable.
  const url = playback === null || playback.enabled !== true ? null : playerSrc(playback);
  if (url !== null) {
    const seal = episodeSeal(playback?.subtitle?.state ?? null);
    return {
      key: episodeKey(episode),
      code,
      title,
      badge: seal.label,
      seal: true,
      tone: seal.tone,
      playerUrl: url,
    };
  }

  // The api's own sentence wins over a guess: `file_missing` is a fact about the disk, while
  // `sem arquivo` is only what an episode without any file would say.
  const reason = playback?.reason?.trim() ?? '';
  const badge =
    reason !== ''
      ? reason
      : playback !== null && playback.enabled !== true
        ? 'sem arquivo para assistir'
        : episodeReason(episode);
  return {
    key: episodeKey(episode),
    code,
    title,
    badge,
    seal: false,
    tone: 'muted',
    playerUrl: null,
  };
}

/** The header's second line: `2026 · 13 episódios`, with the api's count preferred over AniList's. */
export function seriesMetaLine(detail: SeriesDetailDTO): string {
  const total = detail.episodes.length > 0 ? detail.episodes.length : (detail.episodesTotal ?? 0);
  const year = detail.year === null ? 'ano desconhecido' : String(detail.year);
  const episodes =
    total === 0 ? 'nenhum episódio' : `${total} ${total === 1 ? 'episódio' : 'episódios'}`;
  return [year, episodes].join(' · ');
}

export function TvSeriesPage(): ReactElement {
  const { id } = useParams<{ id: string }>();
  const seriesId = Number(id);
  const detail = useApi((signal) => fetchSeriesDetail(seriesId, { signal }), [seriesId]);

  const episodes = useMemo<EpisodeDTO[]>(() => detail.data?.episodes ?? [], [detail.data]);

  /**
   * Playback per episode, read once per episode list. Keyed on the ids (not the array) so the
   * effect cannot re-run on an unrelated re-render, exactly like the shelf's queue reads.
   */
  const playbackKey = episodes
    .filter(hasPlaybackCandidate)
    .map((episode) => episode.id)
    .join(',');
  const [playbacks, setPlaybacks] = useState<Readonly<Record<number, PlaybackDTO>>>({});
  /**
   * The shelf waits for the playback reads. The ring's first stop is the first episode that can
   * play, and that is only knowable when the answers are in: painting the cards first would park
   * the focus on an episode the api cannot play, and the ring never yanks itself off a card the
   * viewer is already on.
   *
   * `answeredKey` is *which* episode list was answered, not a boolean: a flag flipped inside the
   * effect leaves one render in which the cards exist and the flag still says "answered" — long
   * enough for the ring to focus the first card. Comparing keys makes the answer's freshness a
   * property of the render itself.
   */
  const [answeredKey, setAnsweredKey] = useState<string | null>(null);
  const settled = playbackKey === '' || answeredKey === playbackKey;

  useEffect(() => {
    if (playbackKey === '') return;

    let active = true;
    const controller = new AbortController();

    void Promise.all(
      playbackKey.split(',').map(async (rawId): Promise<readonly [number, PlaybackDTO]> => {
        const episodeId = Number(rawId);
        try {
          return [
            episodeId,
            await getPlayback('episode', episodeId, { signal: controller.signal }),
          ];
        } catch (reason: unknown) {
          // A failed read must not hide the card: the episode is still listed, and the sentence the
          // api/player gave is the honest badge.
          const message = controller.signal.aborted ? '' : playbackErrorMessage(toApiError(reason));
          return [
            episodeId,
            {
              enabled: false,
              mode: 'file',
              hash: null,
              file_index: null,
              title: '',
              hls_url: null,
              subtitle: { state: 'none', source: 'none' } as PlaybackDTO['subtitle'],
              reason: message === '' ? 'sem arquivo' : message,
            },
          ] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      const next: Record<number, PlaybackDTO> = {};
      for (const [episodeId, answer] of entries) next[episodeId] = answer;
      setPlaybacks(next);
      setAnsweredKey(playbackKey);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [playbackKey]);

  const cards = useMemo<TvEpisodeCard[]>(
    () =>
      episodes.map((episode) =>
        episodeCard(episode, episode.id === null ? null : (playbacks[episode.id] ?? null)),
      ),
    [episodes, playbacks],
  );

  /** The stop the viewer left, written before going to the player (a fresh document on return). */
  const remembered = useRef<string | null>(tvFocusMemory.recall(tvSeriesFocus(seriesId)));
  const initial = useMemo<TvFocus | null>(() => {
    const rememberedKey = remembered.current;
    if (rememberedKey !== null) {
      const index = cards.findIndex((card) => card.key === rememberedKey);
      if (index >= 0) return { row: 0, index };
    }
    // The first thing worth pressing OK on: a season whose opening files are missing
    // (`file_missing`) must not open with the ring parked on a card that swallows the press.
    const first = cards.findIndex((card) => card.playerUrl !== null);
    return first < 0 ? null : { row: 0, index: first };
  }, [cards]);

  const activate = useCallback(
    (focus: TvFocus): void => {
      const card = cards[focus.index];
      if (card === undefined || card.playerUrl === null) return;
      // Written *before* leaving: the player is another origin, so the return is a new document.
      tvFocusMemory.remember(tvSeriesFocus(seriesId), card.key);
      tvNavigation.open(card.playerUrl);
    },
    [cards, seriesId],
  );

  const ring = useTvFocus({
    rows: [cards.length],
    // The keys wait for the shelf: the cards are not in the DOM before `settled`, and a ring that
    // moved first would be focusing a button that does not exist.
    enabled: settled,
    initial,
    onActivate: activate,
    onBack: () => tvNavigation.back(),
  });

  const loading = detail.loading && detail.data === null;
  const title = detail.data?.titleRomaji ?? 'Série';

  return (
    <section className="tv-page" aria-label="Série da TV">
      <header className="tv-page-header">
        <h1 className="tv-page-title">{title}</h1>
        {detail.data === null ? null : (
          <p className="tv-page-meta">{seriesMetaLine(detail.data)}</p>
        )}
        <p className="tv-page-hint">
          Setas para navegar · OK para assistir · Voltar para a estante
        </p>
      </header>

      {detail.error !== null ? (
        <p className="tv-page-status" role="alert">
          Não foi possível carregar a série: {detail.error.message}
        </p>
      ) : null}

      {loading || (detail.error === null && !settled) ? (
        <p className="tv-page-status" role="status">
          Carregando…
        </p>
      ) : null}

      {!loading && detail.error === null && cards.length === 0 ? (
        <p className="tv-page-status" role="status">
          Esta série ainda não tem episódios.
        </p>
      ) : null}

      {cards.length === 0 || !settled ? null : (
        <section className="tv-shelf" aria-label="Episódios">
          <h2 className="tv-shelf-heading">Episódios</h2>
          <div className="tv-shelf-track" data-tv-shelf>
            {cards.map((card, index) => (
              <button
                type="button"
                key={card.key}
                className="tv-card tv-episode-card"
                data-tv-card
                data-card-id={card.key}
                data-focused={ring.isFocused(0, index) ? 'true' : 'false'}
                data-playable={card.playerUrl === null ? 'false' : 'true'}
                tabIndex={-1}
                ref={ring.registerCard(0, index)}
                onClick={() => activate({ row: 0, index })}
                aria-label={`${card.code}, ${card.title}, ${card.badge}`}
              >
                <span className="tv-card-body">
                  <span className="tv-episode-code">{card.code}</span>
                  <span className="tv-card-title">{card.title}</span>
                  <span className="tv-card-badge" data-tone={card.tone}>
                    {card.badge}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}
