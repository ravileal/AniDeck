import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, IconButton, Item, Modal, Skeleton } from '@ravileal/ui';
import type { ItemGridLayout } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import { toApiError } from '../../api/client';
import {
  downloadEpisode,
  episodeFailureNotice,
  episodeLabel,
  fetchSeriesDetail,
  titleInitials,
  titleMetaCardLabel,
  watchEpisode,
} from '../../api/series';
import type { EpisodeDTO, SeriesDTO, SeriesDetailDTO, WatchEpisodeDTO } from '../../api/types';
import {
  BookmarkIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  DownloadIcon,
  EyeIcon,
  TrashIcon,
} from './icons';
import { PlayerModal } from './PlayerModal';
import type { PlaybackTarget } from './PlayerModal';

/**
 * One tracked series in the library (task T7.2, reworked by T26.4).
 *
 * The card is presentational: it renders the cover (initials when AniList has no image or the image
 * fails to load), the romaji title as the link to the detail screen, the one-line summary and the
 * mode marker. It is the kit's `Item` in two shapes.
 *
 * T26.4 turns the marker from a toggle into a door: `monitored` is one of five modes now (download
 * the backlog, download the rest, follow, add only, remove), so a boolean switch could only express
 * two of them and silently guessed the rest. The marker keeps `aria-pressed` — it still reports the
 * current state, which is what a screen reader needs before the dialog opens — but its click opens
 * the mode dialog instead of writing. The glyph states the same thing the state does: filled accent
 * bookmark while monitored, outline muted bookmark while not.
 *
 * In `grid` the marker rides the kit's `coverAction` slot (a sibling of the lead anchor, so the
 * cover and the title still navigate and the marker never does). In `list` the same `IconButton`
 * sits in the `actions` slot: a horizontal row has no cover corner to overlay, and keeping the same
 * control in both shapes is cheaper to learn than a switch that only exists in one of them.
 *
 * The airing countdown (T26.4) is a sibling of the meta line, not a rewrite of it: the label still
 * comes from `titleMetaCardLabel`, and the countdown is added only for a `RELEASING` series whose
 * `nextEpisodeAt` is in the future. `now` comes from the page, which owns the single 60 s ticker.
 *
 * T44 finishes the separation the marker started: the marker states (and opens) the monitoring
 * mode, while every *other* verb lives in the card's action menu beside it. Removing a series from
 * the library used to be one row inside the marker's dialog — behind a control labelled
 * "Monitorar" — and on a poster card that is the difference between a user finding the verb and
 * never suspecting it exists.
 */

export interface SeriesCardProps {
  series: SeriesDTO;
  /** Opens the mode dialog for this series; the page owns the open state and the write. */
  onOpenMode: (series: SeriesDTO) => void;
  /**
   * Opens the removal flow for this series (T44). The card only reports the choice; the page owns
   * the dialog (with its "and the files?" decision) and the write, exactly as it does for the mode
   * marker. A card rendered without it keeps the marker and no menu: an action menu with nothing
   * behind it would be a dead control.
   */
  onRemove?: (series: SeriesDTO) => void;
  /**
   * Called after one of the card's episode actions resolved (T49), so the page can re-read the
   * library — a download that just started changes nothing here yet, but the next read is what
   * keeps the card honest about the episode it just touched.
   */
  onLibraryChanged?: () => void;
  /**
   * `list` is the kit's horizontal row (`mediaPosition="start"`); anything else is the poster card,
   * because the gallery only varies between a grid of covers and a column of rows.
   */
  layout?: ItemGridLayout;
  /** Current time for the countdown, in epoch milliseconds. The page ticks it once a minute. */
  now?: number;
}

/** `E07` for a known next episode, `Próximo` when AniList only knows the date. */
const episodePrefix = (number: number | null): string =>
  number === null ? 'Próximo' : `E${String(number).padStart(2, '0')}`;

/**
 * The action menu's glyph: three dots, the shape every gallery uses for "the card's other verbs".
 * The stroke matches `./icons`; the glyph lives here because T44's lane owns this file only.
 */
function MoreIcon(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="5" cy="12" r="1.9" />
      <circle cx="12" cy="12" r="1.9" />
      <circle cx="19" cy="12" r="1.9" />
    </svg>
  );
}

/**
 * The card's explicit action menu (T44, extended by T49).
 *
 * This is the fix for the measured complaint: removal used to live *behind the monitor marker*, a
 * control whose label ("Monitorar …") announced the opposite of what its dialog also did. The marker
 * stays the monitor switch; the destructive verb moves into its own menu, whose accessible name
 * says whose actions it holds.
 *
 * A menu and not a bare button because the card will keep gaining verbs (T44 added the removal, T49
 * the episode list: "Baixar" / "Baixar e assistir" for one episode of this series). The kit ships a
 * `Menu`, but its trigger is a bordered text pill with a caret — too wide for the corner and for the
 * row's action slot — so the trigger here is the same `IconButton` the marker uses and the list is
 * the minimum a menu needs: `role="menu"`, `role="menuitem"`, Escape and a click outside to close.
 * The list closes before it hands the series to the page, so no dialog ever opens under an open menu.
 */
function CardActionMenu({
  series,
  onRemove,
  onEpisodes,
  variant,
}: {
  series: SeriesDTO;
  onRemove: (series: SeriesDTO) => void;
  /** Opens the card's episode menu (T49): the series' episodes, each with its two download verbs. */
  onEpisodes: (series: SeriesDTO) => void;
  variant: 'glass' | 'ghost';
}): ReactElement {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstItem = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // The menu opens under the trigger's own focus, so a keyboard user is already one Enter from
    // the verb; a pointer user keeps the click where they aimed it.
    firstItem.current?.focus();
    const onPointerDown = (event: MouseEvent): void => {
      if (root.current !== null && root.current.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const label = `Ações de ${series.titleRomaji}`;

  return (
    <span ref={root} style={{ position: 'relative', display: 'inline-flex' }}>
      <IconButton
        ref={trigger}
        variant={variant}
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title="Mais ações"
        onClick={() => setOpen((current) => !current)}
      >
        <MoreIcon />
      </IconButton>

      {open ? (
        <div
          role="menu"
          aria-label={label}
          style={{
            position: 'absolute',
            top: 'calc(100% + 6px)',
            right: 0,
            zIndex: 30,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 210,
            padding: 4,
            background: 'var(--ui-surface)',
            border: '1px solid var(--ui-border)',
            borderRadius: 10,
            boxShadow: 'var(--ui-shadow)',
          }}
        >
          <button
            ref={firstItem}
            type="button"
            role="menuitem"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: '100%',
              padding: '8px 10px',
              border: 'none',
              borderRadius: 7,
              background: 'none',
              color: 'var(--ui-text)',
              font: 'inherit',
              fontSize: 13,
              textAlign: 'left',
              cursor: 'pointer',
            }}
            onClick={() => {
              setOpen(false);
              onEpisodes(series);
            }}
          >
            <DownloadIcon />
            Episódios
          </button>

          <button
            type="button"
            role="menuitem"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: '100%',
              padding: '8px 10px',
              border: 'none',
              borderTop: '1px solid var(--ui-border)',
              borderRadius: 7,
              background: 'none',
              color: 'var(--ui-red)',
              font: 'inherit',
              fontSize: 13,
              textAlign: 'left',
              cursor: 'pointer',
            }}
            onClick={() => {
              setOpen(false);
              onRemove(series);
            }}
          >
            <TrashIcon />
            Remover da biblioteca
          </button>
        </div>
      ) : null}
    </span>
  );
}

/**
 * The episode list the card's menu opens (T49).
 *
 * The measured complaint was that "baixar / baixar e assistir" from the library was impossible and
 * only ever answered "não foi possível baixar". The menu exists to put both verbs where the user
 * already is, and both run the exact chain the series page runs — no second download path:
 *
 * - **Baixar** reads the episode's approved options and grabs the first row of the api's order with
 *   the season/episode selection that narrows a pack to the clicked file (`downloadEpisode`);
 * - **Baixar e assistir** posts `…/watch`, which guarantees the queue row through the same selection
 *   rule and answers the playback to open while it downloads.
 *
 * A failure names the reason (T49): `no_release` offers a fresh search, `release_blocked` prints the
 * api's stored blocklist reason, an unmonitored episode says so, and a transport/hub failure says
 * which one did not answer. The generic sentence is only the fallback for a reason this screen
 * cannot classify, and it always carries the api's own message.
 */

/** One row's two verbs; the pair is what the card menu offers for every episode. */
type EpisodeAction = 'download' | 'watch';

/** What the dialog paints under the list after an action, success or failure alike. */
interface EpisodeNotice {
  tone: 'success' | 'danger';
  title: string;
  description: string;
  /** True only for a failure the next "Procurar de novo" could fix. */
  retryable: boolean;
}

/** Skeleton rows painted while the episode read is in flight — never a guessed episode list. */
const EPISODE_SKELETON_ROWS = 3;

/** `Pronto para baixar`, `Na fila` — the one fact that decides what the row's buttons may offer. */
export const episodeAvailability = (episode: EpisodeDTO): string => {
  if (episode.hasFile) return 'Já está na biblioteca';
  const download = episode.download ?? null;
  // T71: the player's preparation leg is its own sentence. A row the api is still preparing must
  // not read as "na fila" (it is not waiting for the download client yet) and never as a failure.
  if (download?.phase === 'preparing') return 'Preparando o download';
  if (download?.phase === 'failed' && (download.prepareError ?? null) !== null) {
    return 'O player não aceitou o torrent';
  }
  if (download !== null) {
    // A terminal row is not "in the queue": saying so would make a cancelled or failed download
    // look like it is still coming (T49, seen live with a cancelled row before the re-grab).
    if (download.state === 'failed') return 'O último download falhou';
    if (download.state === 'cancelled') return 'O último download foi cancelado';
    if (download.state === 'swapped') return 'O último torrent foi trocado';
    // T53: `importing` is the importer working right now, and `imported` is a row that already
    // finished — its file is gone, so the episode is downloadable again, not "na fila". Reading
    // the two as one state is what kept a deleted episode painted as still downloading.
    if (download.state === 'importing') return 'Importando o arquivo';
    if (download.state === 'imported') return 'Pronto para baixar';
    return 'Na fila de downloads';
  }
  if (episode.aired === true) return 'Pronto para baixar';
  return 'Ainda não foi ao ar';
};

/**
 * What the player opens after "Baixar e assistir": the episode itself when the api gave it an id
 * (that route also reports progress), else the queue row the watch call produced. `null` only for
 * a synthetic episode with no queue row at all — there is nothing the player could be pointed at.
 */
export const episodePlaybackTarget = (
  series: SeriesDTO,
  episode: EpisodeDTO,
  answer: WatchEpisodeDTO,
): PlaybackTarget | null => {
  const title = `${series.titleRomaji} · ${episodeLabel(episode)}`;
  if (episode.id !== null) return { kind: 'episode', id: episode.id, title };
  if (answer.queueItemId !== null) return { kind: 'queue', id: answer.queueItemId, title };
  return null;
};

export interface SeriesEpisodeMenuProps {
  series: SeriesDTO;
  onClose: () => void;
  /** The page re-reads the library after a write, so the next render is not stale. */
  onLibraryChanged?: () => void;
  /** Opens the player for the episode the watch call answered; the card owns the modal. */
  onPlay: (target: PlaybackTarget) => void;
}

export function SeriesEpisodeMenu({
  series,
  onClose,
  onLibraryChanged,
  onPlay,
}: SeriesEpisodeMenuProps): ReactElement {
  const [detail, setDetail] = useState<SeriesDetailDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<EpisodeNotice | null>(null);
  const [retry, setRetry] = useState<{ number: number; action: EpisodeAction } | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    fetchSeriesDetail(series.id, { signal: controller.signal }).then(
      (result) => {
        if (!active) return;
        setDetail(result);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!active || controller.signal.aborted) return;
        setLoadError(toApiError(reason).message);
        setLoading(false);
      },
    );

    return () => {
      active = false;
      controller.abort();
    };
  }, [series.id, reloadToken]);

  // The same season filter the series screen applies: one tracked item is one season (T9.15).
  const episodes = useMemo<EpisodeDTO[]>(() => {
    if (detail === null) return [];
    return detail.episodes
      .filter((episode) => episode.season === detail.season)
      .sort((left, right) => left.number - right.number);
  }, [detail]);

  const run = useCallback(
    async (episode: EpisodeDTO, action: EpisodeAction): Promise<void> => {
      setBusy(`${episode.number}:${action}`);
      setNotice(null);
      setRetry(null);

      try {
        if (action === 'download') {
          const outcome = await downloadEpisode(series.id, episode.season, episode.number);
          if (!outcome.ok) {
            const failure = episodeFailureNotice(outcome.error);
            setNotice({ tone: 'danger', ...failure, retryable: failure.retry });
            setRetry(failure.retry ? { number: episode.number, action } : null);
            return;
          }
          setNotice({
            tone: 'success',
            title: 'Download na fila',
            description: `${episodeLabel(episode)} entrou na fila de downloads.`,
            retryable: false,
          });
        } else {
          const answer = await watchEpisode(series.id, episode.season, episode.number);
          if ((answer.playback?.mode ?? 'none') === 'none') {
            // The download is real even when the player cannot serve it yet: say so instead of
            // opening a surface that would only paint "nada para reproduzir".
            setNotice({
              tone: 'success',
              title: 'Download iniciado',
              description: `${episodeLabel(episode)} entrou na fila. O player abre quando o arquivo chegar.`,
              retryable: false,
            });
          } else {
            const target = episodePlaybackTarget(series, episode, answer);
            setNotice({
              tone: 'success',
              title: 'Abrindo o player',
              description: `Reproduzindo ${episodeLabel(episode)}.`,
              retryable: false,
            });
            if (target !== null) onPlay(target);
          }
        }
        onLibraryChanged?.();
      } catch (reason: unknown) {
        const failure = episodeFailureNotice(toApiError(reason));
        setNotice({ tone: 'danger', ...failure, retryable: failure.retry });
        setRetry(failure.retry ? { number: episode.number, action } : null);
      } finally {
        setBusy(null);
      }
    },
    [onLibraryChanged, onPlay, series],
  );

  const retryLastAction = useCallback((): void => {
    if (retry === null) return;
    const episode = episodes.find((candidate) => candidate.number === retry.number);
    if (episode === undefined) return;
    void run(episode, retry.action);
  }, [episodes, retry, run]);

  const skeleton = (
    <div role="status" aria-label="Carregando episódios">
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
        {Array.from({ length: EPISODE_SKELETON_ROWS }, (_, index) => (
          <li key={`skeleton-${index}`} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <Skeleton width="38%" height={12} />
            <Skeleton width={78} height={26} radius={7} />
            <Skeleton width={132} height={26} radius={7} />
          </li>
        ))}
      </ul>
    </div>
  );

  const body = ((): ReactElement => {
    if (loading) return skeleton;
    if (loadError !== null) {
      return (
        <Alert
          tone="danger"
          title="Não foi possível ler os episódios"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setReloadToken((current) => current + 1)}
            >
              Tentar novamente
            </Button>
          }
        >
          {loadError}
        </Alert>
      );
    }
    if (episodes.length === 0) {
      return (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--ui-text-2)' }}>
          O AniList não informou nenhum episódio para esta série.
        </p>
      );
    }

    return (
      <ul
        aria-label={`Episódios de ${series.titleRomaji}`}
        style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 8 }}
      >
        {episodes.map((episode) => {
          const label = episodeLabel(episode);
          const downloadKey = `${episode.number}:download`;
          const watchKey = `${episode.number}:watch`;
          return (
            <li
              key={episode.number}
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
                padding: '8px 10px',
                border: '1px solid var(--ui-border)',
                borderRadius: 8,
              }}
            >
              <span
                style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 150 }}
              >
                <span style={{ fontWeight: 600 }}>{label}</span>
                <span style={{ fontSize: 12, color: 'var(--ui-text-2)' }}>
                  {episodeAvailability(episode)}
                </span>
              </span>
              <Button
                size="sm"
                variant="secondary"
                loading={busy === downloadKey}
                loadingLabel="Baixando"
                disabled={busy !== null || episode.hasFile}
                aria-label={`Baixar ${label}`}
                onClick={() => void run(episode, 'download')}
              >
                Baixar
              </Button>
              <Button
                size="sm"
                variant="primary"
                loading={busy === watchKey}
                loadingLabel="Abrindo"
                disabled={busy !== null}
                aria-label={`Baixar e assistir ${label}`}
                onClick={() => void run(episode, 'watch')}
              >
                Baixar e assistir
              </Button>
            </li>
          );
        })}
      </ul>
    );
  })();

  return (
    <Modal open title={`Episódios de ${series.titleRomaji}`} maxWidth={560} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--ui-text-2)' }}>
          Baixar usa o mesmo caminho da página da série. Baixar e assistir abre o player enquanto o
          episódio baixa.
        </p>

        {notice === null ? null : (
          <Alert
            tone={notice.tone}
            title={notice.title}
            action={
              notice.retryable && retry !== null ? (
                <Button variant="secondary" size="sm" onClick={retryLastAction}>
                  Procurar de novo
                </Button>
              ) : undefined
            }
          >
            {notice.description}
          </Alert>
        )}

        {body}

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="secondary" size="sm" onClick={onClose}>
            Fechar
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * The status tag a card wears (T48 §3), in the spec's own three words.
 *
 * `airingStatus` is AniList's verbatim value and the tag translates it once, here, so the gallery
 * has one vocabulary: an announced show is `anunciado`, an on-air one is `em exibição`, a closed one
 * is `finalizado`. The two extra AniList states keep their honest names instead of borrowing one of
 * the three: a cancelled show is `cancelado` and a paused one `em hiato`. A row stored before the
 * column existed (`null`) draws no tag at all — an unknown state is not a claim.
 */
export interface SeriesStatusTag {
  /** Class suffix (`anunciado`, `em-exibicao`, …) so a stylesheet can colour it. */
  key: string;
  label: string;
  color: string;
  icon: ReactElement;
}

export function seriesStatusTag(series: SeriesDTO): SeriesStatusTag | null {
  switch (series.airingStatus ?? null) {
    case 'NOT_YET_RELEASED':
      return {
        key: 'anunciado',
        label: 'anunciado',
        color: 'var(--ui-blue)',
        icon: <ClockIcon />,
      };
    case 'RELEASING':
      return {
        key: 'em-exibicao',
        label: 'em exibição',
        color: 'var(--ui-accent)',
        icon: <EyeIcon />,
      };
    case 'FINISHED':
      return {
        key: 'finalizado',
        label: 'finalizado',
        color: 'var(--ui-text-3)',
        icon: <CheckIcon />,
      };
    case 'CANCELLED':
      return {
        key: 'cancelado',
        label: 'cancelado',
        color: 'var(--ui-red)',
        icon: <CloseIcon />,
      };
    case 'HIATUS':
      return {
        key: 'em-hiato',
        label: 'em hiato',
        color: 'var(--ui-orange, var(--ui-text-2))',
        icon: <ClockIcon />,
      };
    default:
      return null;
  }
}

/**
 * The short "how long" the card prints (T48 §3): `3d 4h`, `4h 12min`, `12min`.
 *
 * Minutes are rounded (not floored) because the label answers "how long", and a countdown that
 * reads `4h 0min` for another 59 seconds is a small lie the rounding removes. The minute unit drops
 * out once days are on the label — that is what makes it a *short* countdown, and the exact airing
 * time stays one hover away in the element's `title`.
 */
export function remainingLabel(remainingMs: number): string {
  const minutes = Math.max(1, Math.round(remainingMs / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;

  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}min` : `${hours}h`;
  return `${mins}min`;
}

/**
 * `E07 em 3d 4h`, `Estreia em 12min`, or `null` when there is nothing to count down to. Pure so the
 * text can be pinned in a test with a fixed clock; the page supplies `now` from its single interval.
 *
 * Two statuses have a countdown (T48 §3): an airing series counts to its next episode, and an
 * announced one counts to the premiere when AniList answered a date (`nextEpisodeAt`, the same
 * field the tracker already stores). A finished/cancelled show has nothing left to wait for.
 */
export function airingCountdown(series: SeriesDTO, now: number): string | null {
  const status = series.airingStatus ?? null;
  const airing = status === 'RELEASING';
  const announced = status === 'NOT_YET_RELEASED';
  if (!airing && !announced) return null;

  const at = series.nextEpisodeAt;
  if (typeof at !== 'string' || at === '') return null;

  const target = Date.parse(at);
  if (!Number.isFinite(target)) return null;

  const remaining = target - now;
  if (remaining <= 0)
    return airing ? `${episodePrefix(series.nextEpisodeNumber ?? null)} agora` : null;

  const short = remainingLabel(remaining);
  return announced
    ? `Estreia em ${short}`
    : `${episodePrefix(series.nextEpisodeNumber ?? null)} em ${short}`;
}

export function SeriesCard({
  series,
  onOpenMode,
  onRemove,
  onLibraryChanged,
  layout = 'grid',
  now = Date.now(),
}: SeriesCardProps): ReactElement {
  const isList = layout === 'list';
  const monitored = series.monitored;
  /** Which dialog the card's menu opened; both are card-local, the page owns only the removal. */
  const [episodesOpen, setEpisodesOpen] = useState(false);
  const [playTarget, setPlayTarget] = useState<PlaybackTarget | null>(null);

  // One element for both shapes: same accessible name, same reported state, same glyph. Only the
  // surface differs — a glass button overlays a cover, a ghost one sits in a row's action slot.
  const marker = (
    <IconButton
      variant={isList ? 'ghost' : 'glass'}
      size="sm"
      aria-pressed={monitored}
      aria-label={`Monitorar ${series.titleRomaji}`}
      title={monitored ? 'Baixar e acompanhar' : 'Sem monitoramento'}
      style={{ color: monitored ? 'var(--ui-accent)' : 'var(--ui-text-3)' }}
      onClick={() => onOpenMode(series)}
    >
      <BookmarkIcon filled={monitored} />
    </IconButton>
  );

  // T44: the marker monitors, the menu acts. Both ride the same slot — the cover corner in the
  // poster card, the action slot in the row — so the pair is the same control group in both shapes.
  // T49 adds the episode list to the same menu: the two download verbs belong beside the removal,
  // not behind a screen the user has to find first.
  const controls =
    onRemove === undefined ? (
      marker
    ) : (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {marker}
        <CardActionMenu
          series={series}
          onRemove={onRemove}
          onEpisodes={() => setEpisodesOpen(true)}
          variant={isList ? 'ghost' : 'glass'}
        />
      </span>
    );

  const statusTag = seriesStatusTag(series);
  const countdown = airingCountdown(series, now);
  // The kit decorates a bare string meta (it splits on `·` and draws real dots); a node is passed
  // through as is, so the countdown travels beside the same label inside the same line.
  const meta =
    countdown === null ? (
      titleMetaCardLabel(series)
    ) : (
      <>
        {titleMetaCardLabel(series)}
        <span
          className="series-card-countdown"
          title={series.nextEpisodeAt ?? undefined}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            marginLeft: 8,
            color: 'var(--ui-blue)',
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}
        >
          <ClockIcon />
          {countdown}
        </span>
      </>
    );

  return (
    <>
      <Item
        media={{
          src: series.coverImage,
          initials: titleInitials(series.titleRomaji),
          alt: '',
        }}
        variant={isList ? 'surface' : 'poster'}
        mediaPosition={isList ? 'start' : 'top'}
        size={isList ? 'md' : undefined}
        title={series.titleRomaji}
        subtitle={
          statusTag === null ? undefined : (
            <span
              className={`series-card-status series-card-status--${statusTag.key}`}
              data-status={statusTag.key}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                color: statusTag.color,
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              {statusTag.icon}
              {statusTag.label}
            </span>
          )
        }
        meta={meta}
        coverAction={isList ? undefined : controls}
        href={`/series/${series.id}`}
        renderLink={({ href, className, children }) => (
          <Link to={href} className={className}>
            {children}
          </Link>
        )}
        actions={isList ? controls : undefined}
        interactive
      />

      {episodesOpen ? (
        <SeriesEpisodeMenu
          series={series}
          onClose={() => setEpisodesOpen(false)}
          {...(onLibraryChanged === undefined ? {} : { onLibraryChanged })}
          onPlay={setPlayTarget}
        />
      ) : null}

      <PlayerModal target={playTarget} onClose={() => setPlayTarget(null)} />
    </>
  );
}
