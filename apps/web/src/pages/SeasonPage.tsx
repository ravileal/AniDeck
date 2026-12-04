import { useCallback, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  IconButton,
  Item,
  ItemGrid,
  PageHeader,
  Tabs,
  useToast,
} from '@ravileal/ui';
import { Link } from 'react-router-dom';
import { toApiError } from '../api/client';
import {
  SEASONAL_TAB_LIMIT,
  addAnimeToLibrary,
  currentSeasonWindow,
  fetchSeasonalAnime,
  fetchSeries,
  nextSeasonWindow,
  titleInitials,
  titleMetaCardLabel,
} from '../api/series';
import type { AnimeMetadataDTO, MediaSeason } from '../api/types';
import { useApi } from '../state/useApi';
import { PlusIcon } from './components/icons';
import { SeasonCardSubtitle, SeasonCardTitle } from './components/season-card/textBlock';

/**
 * `/season` — the Temporada tab (task T48 §2).
 *
 * Two halves of the same calendar: the animes **airing today** in the current cour, and an
 * alternator for the **next** cour. Both read the T42 discovery route
 * (`GET /api/v1/metadata/season?season=&year=`), never a write; adding is the explicit second verb
 * of this screen and it goes through `POST /api/v1/series` with mode `future` — a seasonal discovery
 * follows the airing scan and never sweeps a backlog.
 *
 * Two rules from the spec shape the cards:
 *
 * - **Every card opens the preview** (`/anilist/:id`), never creates a series by itself. "Adicionar"
 *   is the one extra control, on the cover corner so it stays outside the link.
 * - **A series already in the library is visibly distinct and loses the add button.** The page
 *   reads `GET /api/v1/series` once and joins by `anilistId`; a successful add joins the same set
 *   optimistically, so the button disappears the moment the api answered.
 *
 * "Lançando hoje" is read from AniList's own schedule (`airDates`, already in the metadata
 * contract): an entry draws today when one of its airing instants falls on the local day. An airing
 * entry whose schedule AniList did not send stays visible — hiding it would be a worse lie than
 * showing a show the cour lists as airing.
 */

export type SeasonTab = 'current' | 'next';

/** PT-BR names of AniList's four seasons, for the tab's subtitle. */
const SEASON_LABELS: Record<MediaSeason, string> = {
  WINTER: 'Inverno',
  SPRING: 'Primavera',
  SUMMER: 'Verão',
  FALL: 'Outono',
};

/** The window a tab asks the route for; the calendar is the only clock in the decision. */
export const seasonWindowForTab = (
  tab: SeasonTab,
  now: Date = new Date(),
): { season: MediaSeason; year: number } =>
  tab === 'current' ? currentSeasonWindow(now) : nextSeasonWindow(now);

/** `Verão de 2026` — the line under the title. */
export const seasonWindowLabel = (window: { season: MediaSeason; year: number }): string =>
  `${SEASON_LABELS[window.season]} de ${window.year}`;

/** `true` when both instants land on the same local calendar day. */
const sameDay = (instant: Date, now: Date): boolean =>
  instant.getFullYear() === now.getFullYear() &&
  instant.getMonth() === now.getMonth() &&
  instant.getDate() === now.getDate();

/**
 * `true` when the entry belongs to the "airing today" list.
 *
 * The entry has to be `RELEASING` first: a finished or announced show is not on air today, whatever
 * its old schedule says (`NOT_YET_RELEASED` is the next tab's business). Within that, any `airDates`
 * instant on today's local day admits it; an airing entry whose schedule AniList did not send is
 * admitted too, because the cour page cannot know which weekday it airs and dropping it would hide
 * a show that is on air.
 */
export function airsToday(anime: AnimeMetadataDTO, now: Date = new Date()): boolean {
  // Only an on-air cour entry can be "lançando hoje": a finished or announced show that happens to
  // carry a date is not airing, whatever the schedule says.
  if (anime.status !== 'RELEASING') return false;

  const instants = Object.values(anime.airDates ?? {})
    .map((value) => new Date(value))
    .filter((date) => !Number.isNaN(date.getTime()));

  if (instants.length === 0) return true;
  return instants.some((instant) => sameDay(instant, now));
}

/** The English title when AniList has one, else the native one; omitted when neither exists. */
function subtitleOf(anime: AnimeMetadataDTO): string | undefined {
  if (anime.titleEnglish !== null && anime.titleEnglish !== '') return anime.titleEnglish;
  if (anime.titleNative !== null && anime.titleNative !== '') return anime.titleNative;
  return undefined;
}

export function SeasonPage(): ReactElement {
  const toast = useToast();
  const [tab, setTab] = useState<SeasonTab>('current');
  const [adding, setAdding] = useState<number | null>(null);
  const [added, setAdded] = useState<readonly number[]>([]);
  const [addError, setAddError] = useState<string | null>(null);
  // One clock for the mount: a season and a local day do not change while the tab is open.
  const [now] = useState(() => new Date());

  const window = seasonWindowForTab(tab, now);
  const seasonal = useApi(
    (signal) => fetchSeasonalAnime(window, { signal }, SEASONAL_TAB_LIMIT),
    [tab],
  );
  const library = useApi((signal) => fetchSeries({ signal }));

  /** `anilistId`s the tracker already has, joined by the metadata's stable key. */
  const tracked = useMemo(
    () => new Set((library.data ?? []).map((series) => series.anilistId)),
    [library.data],
  );
  const addedSet = useMemo(() => new Set(added), [added]);

  const items = seasonal.data ?? [];
  const visible = tab === 'current' ? items.filter((anime) => airsToday(anime, now)) : items;

  const handleAdd = useCallback(
    (anime: AnimeMetadataDTO): void => {
      if (adding !== null) return;
      setAdding(anime.anilistId);
      setAddError(null);

      void addAnimeToLibrary(anime.anilistId, 'future').then(
        () => {
          setAdding(null);
          setAdded((current) =>
            current.includes(anime.anilistId) ? current : [...current, anime.anilistId],
          );
          toast.showToast({
            title: 'Adicionado à biblioteca',
            description: `${anime.titleRomaji} · acompanhando os próximos episódios`,
            tone: 'success',
          });
        },
        (reason: unknown) => {
          setAdding(null);
          setAddError(toApiError(reason).message);
        },
      );
    },
    [adding, toast],
  );

  const renderAnime = (anime: AnimeMetadataDTO): ReactElement => {
    const owned = tracked.has(anime.anilistId) || addedSet.has(anime.anilistId);
    const busy = adding === anime.anilistId;

    return (
      <Item
        className={owned ? 'season-card is-owned' : 'season-card'}
        // The distinct surface the spec asks for: an owned entry reads as a shelf item, not as a
        // suggestion. The badge says it in words too, so the difference is never colour alone.
        style={
          owned
            ? {
                background: 'var(--ui-surface-2)',
                outline: '2px solid var(--ui-accent)',
                outlineOffset: -2,
                borderRadius: 12,
              }
            : undefined
        }
        variant="poster"
        size="sm"
        media={{
          src: anime.coverImage,
          initials: titleInitials(anime.titleRomaji),
          alt: '',
        }}
        title={<SeasonCardTitle title={anime.titleRomaji} />}
        subtitle={<SeasonCardSubtitle title={subtitleOf(anime) ?? ''} />}
        meta={titleMetaCardLabel(anime)}
        badge={
          owned ? (
            <Badge tone="success" variant="soft">
              Na biblioteca
            </Badge>
          ) : undefined
        }
        coverAction={
          owned ? undefined : (
            <IconButton
              variant="glass"
              size="sm"
              aria-label={`Adicionar ${anime.titleRomaji} à biblioteca`}
              title="Adicionar à biblioteca"
              loading={busy}
              disabled={adding !== null && !busy}
              onClick={() => handleAdd(anime)}
            >
              <PlusIcon />
            </IconButton>
          )
        }
        href={`/anilist/${anime.anilistId}`}
        renderLink={({ href, className, children }) => (
          <Link to={href} className={className}>
            {children}
          </Link>
        )}
      />
    );
  };

  const emptyTitle =
    tab === 'current'
      ? 'Nenhum anime estreia hoje'
      : 'Nenhum anime anunciado para a próxima temporada';
  const emptyDescription =
    tab === 'current'
      ? 'A temporada atual não tem estreia para hoje na página do AniList.'
      : 'O AniList ainda não listou animes para esta temporada.';

  return (
    <section className="season-page" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <PageHeader
        title="Temporada"
        subtitle={`${seasonWindowLabel(window)} · lançando hoje e o que vem depois`}
      />

      <Tabs
        ariaLabel="Temporada"
        value={tab}
        items={[
          { id: 'current', label: 'Lançando hoje' },
          { id: 'next', label: 'Próxima temporada' },
        ]}
        onChange={(id) => setTab(id === 'next' ? 'next' : 'current')}
      />

      {addError !== null ? (
        <Alert tone="danger" title="Não foi possível adicionar à biblioteca">
          {addError}
        </Alert>
      ) : null}

      {seasonal.error !== null ? (
        <Alert
          tone="danger"
          title="Não foi possível carregar a temporada"
          action={
            <Button variant="secondary" size="sm" onClick={seasonal.reload}>
              Tentar novamente
            </Button>
          }
        >
          {seasonal.error.message}
        </Alert>
      ) : seasonal.loading && items.length === 0 ? (
        <div role="status" aria-label="Carregando temporada">
          <ItemGrid
            items={[]}
            layout="grid"
            gap={16}
            columns={5}
            renderItem={renderAnime}
            loading
            skeletonCount={10}
          />
        </div>
      ) : (
        <div role="group" aria-label={tab === 'current' ? 'Lançando hoje' : 'Próxima temporada'}>
          <ItemGrid
            items={visible}
            layout="grid"
            gap={16}
            columns={5}
            getKey={(anime) => anime.anilistId}
            renderItem={renderAnime}
            empty={<EmptyState title={emptyTitle} description={emptyDescription} />}
          />
        </div>
      )}
    </section>
  );
}
