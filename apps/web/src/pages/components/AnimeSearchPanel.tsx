import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import {
  Alert,
  Button,
  EmptyState,
  IconButton,
  Item,
  ItemGrid,
  ListCard,
  ListRow,
  Modal,
  Section,
} from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { ApiError } from '../../api/client';
import { toApiError } from '../../api/client';
import { searchAnime, titleInitials, titleMetaLabel } from '../../api/series';
import type { AddMode } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';
import { ToneChip } from './SeriesModeModal';
import type { SeriesModeTone } from './SeriesModeModal';
import { BookmarkPlusIcon, DownloadIcon, EyeIcon, PlusIcon } from './icons';

/**
 * The AniList search block that lives inside the library (task T20.2, reworked by T21.1 and T26.4).
 *
 * Behaviour carried over from the old add dialog:
 * - typing searches after a 400 ms pause; the page's search form calls `submitNow()` on Enter, so
 *   the immediate submit stays the panel's decision;
 * - every new search aborts the previous request;
 * - a failed search keeps the current term and the last results, so the user can read the error and
 *   retry without retyping;
 * - `409 already_tracked` is *not* a toast: it is an inline message on the panel, because the series
 *   is already in the library and there is nothing to retry.
 *
 * T26.4 gives the add dialog the library's own vocabulary: the three rows are the same verbs, icons
 * and tones as the mode dialog, and the rows themselves know what a finished show cannot promise —
 * "seguir futuros episódios" is not offered for a `FINISHED`/`CANCELLED` entry, and "baixar tudo"
 * spells out that it also follows when the entry is `RELEASING`. A result card now opens its
 * preview (`/anilist/:id`, which offers "Abrir na biblioteca" once tracked) — the panel would
 * otherwise know the local id only after a failed add; the `+` stays outside the lead anchor so
 * adding never navigates.
 */

export const SEARCH_DEBOUNCE_MS = 400;

/** Gap of the result grid; the same 20 the library gallery uses. */
const RESULT_GRID_GAP = 20;

interface AddModeRow {
  mode: AddMode;
  label: string;
  description: string;
  tone: SeriesModeTone;
  icon: ReactElement;
}

/**
 * The add rows for one entry (T26.4). `all` is the sweep, `future` the follow, `none` the plain
 * bookmark — and the two exceptions are the point of the function:
 *
 * - `future` is meaningless once AniList says the show ended (`FINISHED`, `CANCELLED`): there is no
 *   next episode to follow, so offering it only produces a series that will never queue anything;
 * - a `RELEASING` show with a known episode count makes `all` do two things at once, and the label
 *   says so instead of letting the user discover the follow later.
 */
export function addModeRows(anime: AnimeMetadataDTO): AddModeRow[] {
  const status = anime.status ?? null;
  const canFollow = status !== 'FINISHED' && status !== 'CANCELLED';
  const sweepsAndFollows = status === 'RELEASING' && anime.episodesTotal !== null;

  const rows: AddModeRow[] = [
    {
      mode: 'all',
      label: sweepsAndFollows ? 'Baixar tudo e acompanhar' : 'Baixar tudo',
      description: sweepsAndFollows
        ? 'Baixa o que já saiu e continua acompanhando os próximos episódios'
        : 'Baixa também os episódios que já saíram',
      tone: 'accent',
      icon: <DownloadIcon />,
    },
  ];

  if (canFollow) {
    rows.push({
      mode: 'future',
      label: 'Baixar e acompanhar',
      description: 'Segue o que ainda vai ao ar, sem baixar o que já saiu',
      tone: 'info',
      icon: <EyeIcon />,
    });
  }

  rows.push({
    mode: 'none',
    label: 'Apenas adicionar',
    description: 'Entra na biblioteca sem baixar nada',
    tone: 'neutral',
    icon: <BookmarkPlusIcon />,
  });

  return rows;
}

/** The English title when AniList has one, else the native one; omitted when neither exists. */
function resultSubtitle(anime: AnimeMetadataDTO): string | undefined {
  if (anime.titleEnglish !== null && anime.titleEnglish !== '') return anime.titleEnglish;
  if (anime.titleNative !== null && anime.titleNative !== '') return anime.titleNative;
  return undefined;
}

/**
 * The mode selector behind the cover's `+`. Private on purpose: the page never sees it, and the
 * picked row calls straight back into the panel's add handler.
 */
function AddModeDialog({
  anime,
  onClose,
  onPick,
}: {
  anime: AnimeMetadataDTO | null;
  onClose: () => void;
  onPick: (anime: AnimeMetadataDTO, mode: AddMode) => void;
}): ReactElement {
  const rows = anime === null ? [] : addModeRows(anime);

  return (
    <Modal
      open={anime !== null}
      title={anime === null ? '' : `Adicionar ${anime.titleRomaji}`}
      onClose={onClose}
    >
      <ListCard>
        {rows.map((row, index) => (
          <ListRow
            key={row.mode}
            borderBottom={index < rows.length - 1}
            ariaLabel={row.label}
            onClick={() => {
              if (anime !== null) onPick(anime, row.mode);
            }}
          >
            <ToneChip tone={row.tone}>{row.icon}</ToneChip>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>{row.label}</span>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>{row.description}</span>
            </div>
          </ListRow>
        ))}
      </ListCard>
    </Modal>
  );
}

export interface AnimeSearchPanelHandle {
  /** Runs the pending search now, skipping the debounce (the page's Enter handling). */
  submitNow: () => void;
}

export interface AnimeSearchPanelProps {
  /** The term owned by the page's header search input. */
  term: string;
  /** The page decides what to send; the panel reports the entry and the picked mode. */
  onAdd: (anime: AnimeMetadataDTO, mode: AddMode) => Promise<void>;
  /** Lets the page keep the panel mounted while a search is still in flight. */
  onSearchingChange?: (searching: boolean) => void;
}

export const AnimeSearchPanel = forwardRef<AnimeSearchPanelHandle, AnimeSearchPanelProps>(
  function AnimeSearchPanel({ term, onAdd, onSearchingChange }, ref): ReactElement {
    const [results, setResults] = useState<AnimeMetadataDTO[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<ApiError | null>(null);
    const [addError, setAddError] = useState<ApiError | null>(null);
    const [inlineMessage, setInlineMessage] = useState<string | null>(null);
    const [searched, setSearched] = useState(false);
    const [addingId, setAddingId] = useState<number | null>(null);
    const [pending, setPending] = useState<AnimeMetadataDTO | null>(null);

    const requestRef = useRef<AbortController | null>(null);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const searchTerm = term.trim();

    useEffect(() => {
      onSearchingChange?.(loading);
    }, [loading, onSearchingChange]);

    const runSearch = useCallback(async (value: string): Promise<void> => {
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;

      setLoading(true);
      setError(null);
      setAddError(null);
      setInlineMessage(null);

      try {
        const found = await searchAnime(value, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setResults(found);
        setSearched(true);
        setLoading(false);
      } catch (reason) {
        if (controller.signal.aborted) return;
        // Keep `results` untouched: an api error never erases what the user was already reading.
        setError(toApiError(reason));
        setLoading(false);
      }
    }, []);

    const submitNow = useCallback((): void => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (searchTerm !== '') void runSearch(searchTerm);
    }, [runSearch, searchTerm]);

    useImperativeHandle(ref, () => ({ submitNow }), [submitNow]);

    useEffect(() => {
      if (searchTerm === '') {
        requestRef.current?.abort();
        setLoading(false);
        setError(null);
        setAddError(null);
        setInlineMessage(null);
        setResults([]);
        setSearched(false);
        return;
      }

      requestRef.current?.abort();
      setLoading(true);
      setInlineMessage(null);

      const timer = setTimeout(() => {
        void runSearch(searchTerm);
      }, SEARCH_DEBOUNCE_MS);
      timerRef.current = timer;

      return () => {
        clearTimeout(timer);
      };
    }, [runSearch, searchTerm]);

    const handleAdd = async (anime: AnimeMetadataDTO, mode: AddMode): Promise<void> => {
      setAddingId(anime.anilistId);
      setAddError(null);
      setInlineMessage(null);
      try {
        await onAdd(anime, mode);
      } catch (reason) {
        const apiError = toApiError(reason);
        if (apiError.status === 409 && apiError.code === 'already_tracked') {
          setInlineMessage('Já está na biblioteca');
        } else {
          setAddError(apiError);
        }
      } finally {
        setAddingId(null);
      }
    };

    const handlePickMode = (anime: AnimeMetadataDTO, mode: AddMode): void => {
      // The picked row *is* the choice: close first, then add.
      setPending(null);
      void handleAdd(anime, mode);
    };

    const renderResult = (anime: AnimeMetadataDTO): ReactElement => (
      <Item
        variant="poster"
        media={{
          src: anime.coverImage,
          initials: titleInitials(anime.titleRomaji),
          alt: '',
        }}
        title={anime.titleRomaji}
        subtitle={resultSubtitle(anime)}
        meta={titleMetaLabel(anime)}
        // The card opens the preview: `/anilist/:id` resolves the tracked series itself (it shows
        // "Abrir na biblioteca" when the entry is already tracked), so the panel does not need the
        // local id before adding. The `+` is a sibling of this lead anchor, and it also stops the
        // click from bubbling, so adding never navigates.
        href={`/anilist/${anime.anilistId}`}
        renderLink={({ href, className, children }) => (
          <Link to={href} className={className}>
            {children}
          </Link>
        )}
        coverAction={
          <IconButton
            variant="glass"
            size="sm"
            aria-label={`Adicionar ${anime.titleRomaji}`}
            disabled={addingId !== null}
            loading={addingId === anime.anilistId}
            onClick={(event) => {
              event.stopPropagation();
              setPending(anime);
            }}
          >
            <PlusIcon />
          </IconButton>
        }
      />
    );

    return (
      <Section
        title="Busca no AniList"
        subtitle="Resultados do AniList para o termo digitado na barra acima."
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {inlineMessage !== null ? (
            <Alert tone="warning" role="status">
              {inlineMessage}
            </Alert>
          ) : null}

          {error !== null ? (
            <Alert
              tone="danger"
              title="Não foi possível buscar no AniList"
              action={
                <Button size="sm" variant="secondary" onClick={submitNow}>
                  Tentar novamente
                </Button>
              }
            >
              {error.message}
            </Alert>
          ) : null}

          {addError !== null ? (
            <Alert tone="danger" title="Não foi possível adicionar">
              {addError.message}
            </Alert>
          ) : null}

          {loading ? (
            <div role="status" aria-label="Buscando animes">
              <ItemGrid
                items={results}
                layout="grid"
                gap={RESULT_GRID_GAP}
                getKey={(anime) => anime.anilistId}
                renderItem={renderResult}
                loading
                skeletonCount={6}
              />
            </div>
          ) : searchTerm === '' && error === null ? (
            <EmptyState
              title="Busque um anime no AniList"
              description="Os resultados trazem o título romaji e os episódios; escolha um para adicionar à biblioteca."
            />
          ) : results.length > 0 ? (
            <ItemGrid
              items={results}
              layout="grid"
              gap={RESULT_GRID_GAP}
              getKey={(anime) => anime.anilistId}
              renderItem={renderResult}
            />
          ) : searched && error === null ? (
            <EmptyState
              title="Nenhum anime encontrado"
              description="Tente outro título, em romaji, inglês ou japonês."
            />
          ) : null}

          <AddModeDialog anime={pending} onClose={() => setPending(null)} onPick={handlePickMode} />
        </div>
      </Section>
    );
  },
);
