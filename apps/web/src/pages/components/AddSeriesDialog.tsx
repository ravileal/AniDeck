import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { Alert, Button, EmptyState, Modal, SearchInput, Skeleton, Switch } from '@ravileal/ui';
import type { ApiError } from '../../api/client';
import { toApiError } from '../../api/client';
import { addAnime, searchAnime, titleInitials, titleMetaLabel } from '../../api/series';
import type { AnimeMetadataDTO, SeriesDTO } from '../../api/types';

/**
 * AniList search + add-to-library dialog (task T7.2).
 *
 * Behaviour worth knowing:
 * - typing searches after a 400 ms pause; Enter submits immediately through the wrapping form;
 * - `Modal` owns the focus trap, Escape, backdrop and focus restore;
 * - a search keeps the current query and the last results when it fails, so the user can read the
 *   error and retry without retyping;
 * - `409 already_tracked` is *not* a toast: it is an inline message on the row list, because the
 *   series is already in the library and there is nothing to retry.
 */

export const SEARCH_DEBOUNCE_MS = 400;

export interface AddSeriesDialogProps {
  open: boolean;
  onClose: () => void;
  onAdded: (series: SeriesDTO) => void;
}

const resultRowStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  padding: 10,
  border: '1px solid var(--ui-border)',
  borderRadius: 10,
  background: 'var(--ui-surface-2)',
} as const;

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

/** One AniList result row; kept private because only this dialog renders it. */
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
    <li style={resultRowStyle}>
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
    </li>
  );
}

export function AddSeriesDialog({ open, onClose, onAdded }: AddSeriesDialogProps): ReactElement {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AnimeMetadataDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [addError, setAddError] = useState<ApiError | null>(null);
  const [inlineMessage, setInlineMessage] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const [addingId, setAddingId] = useState<number | null>(null);
  const [autoDownload, setAutoDownload] = useState(true);

  const requestRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const term = query.trim();

  const runSearch = useCallback(async (searchTerm: string): Promise<void> => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;

    setLoading(true);
    setError(null);
    setAddError(null);
    setInlineMessage(null);

    try {
      const found = await searchAnime(searchTerm, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setResults(found);
      setSearched(true);
      setLoading(false);
    } catch (reason) {
      if (controller.signal.aborted) return;
      // Keep `results` untouched: the requirement is that an api error never erases what the user
      // was already looking at.
      setError(toApiError(reason));
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    if (term === '') {
      requestRef.current?.abort();
      setLoading(false);
      setError(null);
      setResults([]);
      setSearched(false);
      return;
    }

    requestRef.current?.abort();
    setLoading(true);
    setInlineMessage(null);

    const timer = setTimeout(() => {
      void runSearch(term);
    }, SEARCH_DEBOUNCE_MS);
    timerRef.current = timer;

    return () => {
      clearTimeout(timer);
    };
  }, [open, term, runSearch]);

  // A closed dialog starts clean: reopening must not show the previous query or a stale 409.
  useEffect(() => {
    if (open) return;
    requestRef.current?.abort();
    setQuery('');
    setResults([]);
    setLoading(false);
    setError(null);
    setAddError(null);
    setInlineMessage(null);
    setSearched(false);
    setAddingId(null);
  }, [open]);

  // The switch is a per-add choice, not a stored setting: every opening starts at its default.
  useEffect(() => {
    if (open) setAutoDownload(true);
  }, [open]);

  const submitSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (term === '') return;
    void runSearch(term);
  };

  const handleAdd = async (anime: AnimeMetadataDTO): Promise<void> => {
    setAddingId(anime.anilistId);
    setAddError(null);
    setInlineMessage(null);
    try {
      const created = await addAnime(anime.anilistId, autoDownload);
      onAdded(created);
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
    <Modal open={open} title="Adicionar anime" onClose={onClose} maxWidth={600}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <form role="search" onSubmit={submitSearch}>
          <SearchInput
            value={query}
            onChange={setQuery}
            ariaLabel="Buscar anime no AniList"
            placeholder="Digite o título (romaji, inglês ou japonês)"
            clearLabel="Limpar busca"
          />
        </form>

        <Switch
          checked={autoDownload}
          onChange={setAutoDownload}
          label="Baixar automaticamente"
          description="Ao adicionar, baixa o melhor lançamento de cada episódio sem arquivo"
          ariaLabel="Baixar automaticamente"
        />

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
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (term !== '') void runSearch(term);
                }}
              >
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
              <div key={row} style={{ ...resultRowStyle, gap: 12 }}>
                <Skeleton width={48} height={68} radius={6} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
                  <Skeleton width="60%" height={14} />
                  <Skeleton width="40%" height={12} />
                  <Skeleton width="30%" height={12} />
                </div>
              </div>
            ))}
          </div>
        ) : term === '' && error === null ? (
          <EmptyState
            title="Busque um anime no AniList"
            description="Os resultados trazem o título romaji e os episódios; escolha um para adicionar à biblioteca."
          />
        ) : results.length > 0 ? (
          <ul
            aria-label="Resultados da busca"
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {results.map((anime) => (
              <SearchResultRow
                key={anime.anilistId}
                anime={anime}
                adding={addingId === anime.anilistId}
                disabled={addingId !== null}
                onAdd={(selected) => {
                  void handleAdd(selected);
                }}
              />
            ))}
          </ul>
        ) : searched && error === null ? (
          <EmptyState
            title="Nenhum anime encontrado"
            description="Tente outro título, em romaji, inglês ou japonês."
          />
        ) : null}
      </div>
    </Modal>
  );
}
