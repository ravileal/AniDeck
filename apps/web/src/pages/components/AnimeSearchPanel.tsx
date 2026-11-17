import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { forwardRef } from 'react';
import { Alert, Button, EmptyState, Item, ItemGrid, Section, TextInput } from '@ravileal/ui';
import { Link } from 'react-router-dom';
import type { ApiError } from '../../api/client';
import { toApiError } from '../../api/client';
import {
  SUGGESTION_LIMIT,
  searchAnime,
  titleInitials,
  titleMetaCardLabel,
  titleMetaLabel,
} from '../../api/series';
import type { AddMode } from '../../api/series';
import type { AnimeMetadataDTO } from '../../api/types';
import type { SeriesModeTone } from './SeriesModeModal';
import { BookmarkPlusIcon, DownloadIcon, EyeIcon } from './icons';

/**
 * The AniList search of the library (task T20.2, reworked by T21.1, T26.4, T42 and T48).
 *
 * Two pieces, one file because they speak the same vocabulary:
 *
 * - `AnimeSearchCombobox` is the type-ahead: it owns the input and the listbox under it, asks the
 *   api after {@link SUGGESTION_DEBOUNCE_MS} of silence from at least {@link SUGGESTION_MIN_CHARS}
 *   characters, navigates with ↑/↓/Home/End and opens the highlighted entry with Enter. The list is
 *   a WAI-ARIA combobox (`role="combobox"`, `aria-autocomplete="list"`, `aria-expanded`,
 *   `aria-controls`, `aria-activedescendant`) and a suggestion cache keyed by the normalised prefix
 *   means deleting a character never pays another AniList call.
 *   T48 makes the suggestions **partial matches by word** (`ble` → Bleach, `naru` → Naruto and
 *   Yagate Kimi ni Naru) and Enter opens the first one even without an explicit highlight; the ×
 *   button and Escape are the same "limpar tudo" (term, list, focus back in the field).
 * - `AnimeSearchPanel` is the result grid below the sidebar search, unchanged in behaviour except
 *   for the T42 rule: **a result only opens**. The cover `+` and its mode dialog are gone — the one
 *   place that adds a series is the preview page, which offers the same three modes.
 *
 * `addModeRows` stays here because it is the search's own knowledge of what "add" can mean, and the
 * preview renders exactly these rows.
 */

export const SEARCH_DEBOUNCE_MS = 400;

/** T42: below this many characters the input is not a query and never reaches the api. */
export const SUGGESTION_MIN_CHARS = 2;

/** Shorter than the result debounce: a suggestion is a hint, not the search the user committed. */
export const SUGGESTION_DEBOUNCE_MS = 250;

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

// -- the suggestion cache ---------------------------------------------------------------

/** Normalised cache key: NFKC, collapsed spaces, lowercase — the api's own normalisation. */
const suggestionKey = (query: string): string =>
  query.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();

const fold = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();

/** Every query token occurs in one of the entry's title fields or synonyms. */
const namesEveryToken = (anime: AnimeMetadataDTO, tokens: readonly string[]): boolean => {
  const haystack = fold(
    [anime.titleRomaji, anime.titleEnglish ?? '', anime.titleNative ?? '', ...anime.synonyms].join(
      ' ',
    ),
  );
  return tokens.every((token) => haystack.includes(token));
};

/** The title fields a partial match may look at, folded and without empty entries (T48). */
const searchableTitles = (anime: AnimeMetadataDTO): string[] =>
  [anime.titleRomaji, anime.titleEnglish ?? '', anime.titleNative ?? '', ...anime.synonyms]
    .map((value) => fold(value).replace(/\s+/gu, ' ').trim())
    .filter((value) => value !== '');

/** The words of a folded title, so `ble` can match the start of `bleach` (T48). */
const titleWords = (value: string): string[] =>
  value.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '');

/**
 * T48 — how well one entry answers a typed prefix, with **partial matches by word**.
 *
 * The T42 combobox only surfaced what AniList answered for the whole term, so `ble` felt dead
 * until the user typed `bleach`. The score below is the ordering the dropdown needs:
 *
 * - `10` the whole title *is* the term;
 * - `9` the title starts with the term (`ble` → `Bleach`, `naru` → `Naruto`);
 * - `8` every typed token starts a word (`naru` → `Yagate Kimi ni Naru`);
 * - `6` every token occurs somewhere in a title (a word in the middle);
 * - `3` at least one token starts a word, so a multi-word query keeps the entries it half knows;
 * - `0` no token matches any title field or synonym.
 *
 * Synonyms count: a show whose English title is missing still has to answer its romaji nickname.
 */
export function partialMatchScore(anime: AnimeMetadataDTO, query: string): number {
  const term = fold(query).replace(/\s+/gu, ' ').trim();
  if (term === '') return 0;
  const tokens = term.split(' ').filter((token) => token !== '');
  if (tokens.length === 0) return 0;

  let best = 0;
  for (const title of searchableTitles(anime)) {
    const words = titleWords(title);
    let score = 0;
    if (title === term) score = 10;
    else if (title.startsWith(term)) score = 9;
    else if (tokens.every((token) => words.some((word) => word.startsWith(token)))) score = 8;
    else if (tokens.every((token) => title.includes(token))) score = 6;
    else if (tokens.some((token) => words.some((word) => word.startsWith(token)))) score = 3;
    if (score > best) best = score;
  }
  return best;
}

/**
 * The dropdown's order (T48): partial matches first, by the score above, then the api's own
 * `matchScore`, then the order AniList answered. Entries that match no word at all are dropped —
 * an answer for `ble` that does not contain `ble` anywhere is noise, not a suggestion — unless
 * nothing matched, in which case the api's list is kept so the dropdown is never emptier than the
 * search it mirrors.
 */
export function rankSuggestions(
  anime: readonly AnimeMetadataDTO[],
  query: string,
): AnimeMetadataDTO[] {
  const scored = anime.map((entry, index) => ({
    entry,
    index,
    score: partialMatchScore(entry, query),
  }));
  const matched = scored.filter((item) => item.score > 0);
  return (matched.length > 0 ? matched : scored)
    .sort(
      (left, right) =>
        right.score - left.score ||
        (right.entry.matchScore ?? 0) - (left.entry.matchScore ?? 0) ||
        left.index - right.index,
    )
    .map((item) => item.entry);
}

/**
 * A previous answer that already covers the typed prefix.
 *
 * Exact key first; then any cached longer query that starts with this one, filtered to the entries
 * whose titles still name every typed token. Typing `yagate kimi` after `yagate kimi ni naru` was
 * answered therefore paints suggestions instantly, and the cache never shows an entry that stopped
 * matching the shorter text.
 */
export function suggestionFromCache(
  cache: ReadonlyMap<string, readonly AnimeMetadataDTO[]>,
  query: string,
): AnimeMetadataDTO[] | null {
  const key = suggestionKey(query);
  if (key === '') return null;
  const exact = cache.get(key);
  if (exact !== undefined) return [...exact];

  const tokens = key.split(' ').filter((token) => token !== '');
  for (const [cachedKey, results] of cache) {
    if (!cachedKey.startsWith(key)) continue;
    const filtered = results.filter((anime) => namesEveryToken(anime, tokens));
    // T48: a shorter prefix keeps the entries that still match, re-ordered for the shorter term
    // (the cached answer was ranked for the longer one).
    if (filtered.length > 0) return rankSuggestions(filtered, query);
  }
  return null;
}

// -- the combobox -----------------------------------------------------------------------

export interface AnimeSearchComboboxProps {
  /** The term owned by the page (the panel below reads the same value). */
  value: string;
  onChange: (value: string) => void;
  /** Enter with no highlighted suggestion: run the full search now. */
  onSubmit: () => void;
  /** Enter/click on a suggestion: the page opens that entry (never adds it, T42). */
  onSelect: (anime: AnimeMetadataDTO) => void;
}

/**
 * The search field plus its suggestion listbox.
 *
 * It is the page's input (the library keeps one search term in one place) but the suggestions are
 * this component's own state: only the combobox knows which row is highlighted, and the panel below
 * must not re-render on every arrow key.
 */
export function AnimeSearchCombobox({
  value,
  onChange,
  onSubmit,
  onSelect,
}: AnimeSearchComboboxProps): ReactElement {
  const [suggestions, setSuggestions] = useState<AnimeMetadataDTO[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  const requestRef = useRef<AbortController | null>(null);
  const cacheRef = useRef(new Map<string, AnimeMetadataDTO[]>());
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optionId = (index: number): string => `${listId}-option-${index}`;
  const term = value.trim();

  useEffect(() => {
    if (term.length < SUGGESTION_MIN_CHARS) {
      requestRef.current?.abort();
      setSuggestions([]);
      setOpen(false);
      setActive(-1);
      return;
    }

    const cached = suggestionFromCache(cacheRef.current, term);
    if (cached !== null) {
      setSuggestions(cached.slice(0, SUGGESTION_LIMIT));
      setOpen(true);
      setActive(-1);
      return;
    }

    const timer = setTimeout(() => {
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      void searchAnime(term, { signal: controller.signal }).then(
        (found) => {
          if (controller.signal.aborted) return;
          // T48: the dropdown ranks by partial word match before it paints, so `ble` leads with
          // Bleach even when AniList answered a longer, popularity-ordered page.
          const ranked = rankSuggestions(found, term);
          cacheRef.current.set(suggestionKey(term), ranked);
          setSuggestions(ranked.slice(0, SUGGESTION_LIMIT));
          setOpen(true);
          setActive(-1);
        },
        () => {
          // A failed suggestion is silent: the panel below has the retry and the message. A
          // type-ahead that paints an error on every keystroke would be worse than no type-ahead.
          if (controller.signal.aborted) return;
          setSuggestions([]);
          setOpen(false);
        },
      );
    }, SUGGESTION_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [term]);

  useEffect(
    () => () => {
      requestRef.current?.abort();
    },
    [],
  );

  const choose = useCallback(
    (index: number): void => {
      const picked = suggestions[index];
      if (picked === undefined) return;
      setOpen(false);
      setActive(-1);
      onSelect(picked);
    },
    [onSelect, suggestions],
  );

  /**
   * T48 — the one "limpar tudo" path, shared by the × button and by Escape.
   *
   * It zeroes the term, throws away the pending suggestions (a list that survived a cleared field
   * would offer entries for a query nobody can see), closes the listbox and puts the caret back in
   * the field. The page owns the term, so `onChange('')` is also what takes the library back to
   * its unfiltered state.
   */
  const clearTerm = useCallback((): void => {
    requestRef.current?.abort();
    onChange('');
    setSuggestions([]);
    setOpen(false);
    setActive(-1);
    inputRef.current?.focus();
  }, [onChange]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      if (suggestions.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActive((current) => (current < suggestions.length - 1 ? current + 1 : 0));
      return;
    }
    if (event.key === 'ArrowUp') {
      if (suggestions.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActive((current) => (current > 0 ? current - 1 : suggestions.length - 1));
      return;
    }
    if (event.key === 'Home' && open) {
      event.preventDefault();
      setActive(0);
      return;
    }
    if (event.key === 'End' && open) {
      event.preventDefault();
      setActive(suggestions.length - 1);
      return;
    }
    if (event.key === 'Enter') {
      // The page's form also handles Enter; a suggestion wins, and T48 makes that "the first
      // one" even when nothing was highlighted — Enter opens the best partial match instead of
      // re-running the search the dropdown already answered.
      event.preventDefault();
      if (suggestions.length > 0) choose(active >= 0 ? active : 0);
      else onSubmit();
      return;
    }
    if (event.key === 'Escape') {
      // T48: Escape is the keyboard's "limpar tudo", not just "close the list".
      event.preventDefault();
      clearTerm();
    }
  };

  const expanded = open && suggestions.length > 0;

  return (
    <div className="anime-search-combobox" style={{ position: 'relative', width: '100%' }}>
      <TextInput
        ref={inputRef}
        role="combobox"
        aria-label="Buscar anime no AniList"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => {
          // Focusing after a clear must not resurrect the list the clear just closed.
          if (term.length >= SUGGESTION_MIN_CHARS && suggestions.length > 0) setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        placeholder="Busque um anime (romaji, inglês ou japonês)"
        clearLabel="Limpar busca"
        onClear={clearTerm}
      />

      {/*
        The listbox is always in the DOM so `aria-controls` never points at nothing; `hidden` keeps
        it out of the accessibility tree and out of the tab order while there is nothing to show.
      */}
      <ul
        id={listId}
        role="listbox"
        aria-label="Sugestões de anime"
        hidden={!expanded}
        style={{
          position: 'absolute',
          top: 'calc(100% + 4px)',
          left: 0,
          right: 0,
          zIndex: 30,
          margin: 0,
          padding: 4,
          listStyle: 'none',
          background: 'var(--ui-surface)',
          border: '1px solid var(--ui-border)',
          borderRadius: 10,
          boxShadow: '0 12px 28px rgba(0, 0, 0, 0.28)',
          maxHeight: 360,
          overflowY: 'auto',
        }}
      >
        {suggestions.map((anime, index) => (
          <li
            key={anime.anilistId}
            id={optionId(index)}
            role="option"
            aria-selected={index === active}
            onMouseDown={(event) => {
              // Keep the input focused: the click is the choice, not a blur followed by a
              // listbox that already closed.
              event.preventDefault();
            }}
            onClick={() => choose(index)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '6px 8px',
              borderRadius: 8,
              cursor: 'pointer',
              background: index === active ? 'var(--ui-surface-2)' : 'transparent',
            }}
          >
            {anime.coverImage !== null ? (
              <img
                src={anime.coverImage}
                alt=""
                style={{ width: 32, height: 44, borderRadius: 4, objectFit: 'cover' }}
              />
            ) : (
              <span
                aria-hidden="true"
                style={{
                  width: 32,
                  height: 44,
                  borderRadius: 4,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'var(--ui-surface-2)',
                  color: 'var(--muted)',
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                {titleInitials(anime.titleRomaji)}
              </span>
            )}
            <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span
                style={{
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {anime.titleRomaji}
              </span>
              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                {[resultSubtitle(anime), titleMetaCardLabel(anime)]
                  .filter((part): part is string => part !== undefined && part !== '')
                  .join(' · ')}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// -- the result panel -------------------------------------------------------------------

export interface AnimeSearchPanelHandle {
  /** Runs the pending search now, skipping the debounce (the page's Enter handling). */
  submitNow: () => void;
}

export interface AnimeSearchPanelProps {
  /** The term owned by the page's header search input. */
  term: string;
  /** Lets the page keep the panel mounted while a search is still in flight. */
  onSearchingChange?: (searching: boolean) => void;
}

export const AnimeSearchPanel = forwardRef<AnimeSearchPanelHandle, AnimeSearchPanelProps>(
  function AnimeSearchPanel({ term, onSearchingChange }, ref): ReactElement {
    const [results, setResults] = useState<AnimeMetadataDTO[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<ApiError | null>(null);
    const [searched, setSearched] = useState(false);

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
      if (searchTerm.length >= SUGGESTION_MIN_CHARS) void runSearch(searchTerm);
    }, [runSearch, searchTerm]);

    useImperativeHandle(ref, () => ({ submitNow }), [submitNow]);

    useEffect(() => {
      // One character is not a query (T42): the combobox applies the same floor, and neither half
      // of the search should spend an AniList call on it.
      if (searchTerm.length < SUGGESTION_MIN_CHARS) {
        requestRef.current?.abort();
        setLoading(false);
        setError(null);
        setResults([]);
        setSearched(false);
        return;
      }

      requestRef.current?.abort();
      setLoading(true);

      const timer = setTimeout(() => {
        void runSearch(searchTerm);
      }, SEARCH_DEBOUNCE_MS);
      timerRef.current = timer;

      return () => {
        clearTimeout(timer);
      };
    }, [runSearch, searchTerm]);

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
        // T42: the whole card is "open the preview". `/anilist/:id` resolves the tracked series
        // itself (it shows "Abrir na biblioteca" when the entry already exists), so the search
        // needs no local id and never creates one — the add verb lives on that page only.
        href={`/anilist/${anime.anilistId}`}
        renderLink={({ href, className, children }) => (
          <Link to={href} className={className}>
            {children}
          </Link>
        )}
      />
    );

    return (
      <Section
        title="Busca no AniList"
        subtitle="Resultados do AniList para o termo digitado na barra acima."
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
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
          ) : searchTerm.length < SUGGESTION_MIN_CHARS && error === null ? (
            <EmptyState
              title="Busque um anime no AniList"
              description="Os resultados trazem o título romaji e os episódios; abra um para ver a ficha e adicionar à biblioteca."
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
        </div>
      </Section>
    );
  },
);
