import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { Alert, Button, EmptyState, ListCard, ListRow, Section, Skeleton } from '@ravileal/ui';
import type { ApiError } from '../../api/client';
import { toApiError } from '../../api/client';
import { searchAnime, titleInitials, titleMetaLabel } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';

/**
 * The AniList search block that lives inside the library (task T20.2).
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
 * The mode belongs to the page (`onAdd` decides what to send); the panel only reports the picked
 * AniList entry.
 */

export const SEARCH_DEBOUNCE_MS = 400;

export interface AnimeSearchPanelHandle {
  /** Runs the pending search now, skipping the debounce (the page's Enter handling). */
  submitNow: () => void;
}

export interface AnimeSearchPanelProps {
  /** The term owned by the page's header search input. */
  term: string;
  onAdd: (anime: AnimeMetadataDTO) => Promise<void>;
  /** Lets the page keep the panel mounted while a search is still in flight. */
  onSearchingChange?: (searching: boolean) => void;
}

const thumbStyle = {
  width: 48,
  height: 68,
  flexShrink: 0,
  borderRadius: 6,
  objectFit: 'cover',
  background: 'var(--ui-surface)',
} as const;

const thumbFallbackStyle = {
  ...thumbStyle,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: 'var(--muted)',
  fontSize: 15,
  fontWeight: 700,
} as const;

const titleLineStyle = {
  fontSize: 12,
  color: 'var(--muted)',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
} as const;

/** One AniList result row; kept private because only this panel renders it. */
function SearchResultRow({
  anime,
  adding,
  disabled,
  onAdd,
}: {
  anime: AnimeMetadataDTO;
  adding: boolean;
  disabled: boolean;
  onAdd: (anime: AnimeMetadataDTO) => void;
}): ReactElement {
  return (
    <ListRow>
      {anime.coverImage !== null ? (
        <img src={anime.coverImage} alt="" loading="lazy" style={thumbStyle} />
      ) : (
        <div style={thumbFallbackStyle} aria-hidden="true">
          {titleInitials(anime.titleRomaji)}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
        <span style={{ fontWeight: 600 }}>{anime.titleRomaji}</span>
        {anime.titleEnglish !== null && anime.titleEnglish !== '' ? (
          <span style={titleLineStyle}>{anime.titleEnglish}</span>
        ) : null}
        {anime.titleNative !== null && anime.titleNative !== '' ? (
          <span style={titleLineStyle}>{anime.titleNative}</span>
        ) : null}
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>{titleMetaLabel(anime)}</span>
      </div>

      <Button
        size="sm"
        variant="secondary"
        loading={adding}
        disabled={disabled}
        onClick={() => onAdd(anime)}
      >
        Adicionar
      </Button>
    </ListRow>
  );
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

    const handleAdd = async (anime: AnimeMetadataDTO): Promise<void> => {
      setAddingId(anime.anilistId);
      setAddError(null);
      setInlineMessage(null);
      try {
        await onAdd(anime);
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
            <div
              role="status"
              aria-label="Buscando animes"
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              {[0, 1, 2].map((row) => (
                <div
                  key={row}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: 10,
                    border: '1px solid var(--ui-border)',
                    borderRadius: 10,
                    background: 'var(--ui-surface-2)',
                  }}
                >
                  <Skeleton width={48} height={68} radius={6} />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                    <Skeleton width="60%" height={14} />
                    <Skeleton width="40%" height={12} />
                    <Skeleton width="30%" height={12} />
                  </div>
                </div>
              ))}
            </div>
          ) : searchTerm === '' && error === null ? (
            <EmptyState
              title="Busque um anime no AniList"
              description="Os resultados trazem o título romaji e os episódios; escolha um para adicionar à biblioteca."
            />
          ) : results.length > 0 ? (
            <div role="list" aria-label="Resultados da busca">
              <ListCard>
                {results.map((anime) => (
                  <div key={anime.anilistId} role="listitem">
                    <SearchResultRow
                      anime={anime}
                      adding={addingId === anime.anilistId}
                      disabled={addingId !== null}
                      onAdd={(selected) => {
                        void handleAdd(selected);
                      }}
                    />
                  </div>
                ))}
              </ListCard>
            </div>
          ) : searched && error === null ? (
            <EmptyState
              title="Nenhum anime encontrado"
              description="Tente outro título, em romaji, inglês ou japonês."
            />
          ) : null}
        </div>
      </Section>
    );
  },
);
