import { useCallback, useId, useRef } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { TextInput } from '@ravileal/ui';
import { titleInitials, titleMetaCardLabel } from '../../../api/series';
import type { AnimeMetadataDTO } from '../../../api/types';
import { SUGGESTION_MIN_CHARS } from './suggestions';
import { useSuggestions } from './useSuggestions';

/**
 * The anime search field plus its suggestion listbox (T20.2, reworked by T42 and T48).
 *
 * It is the page's input (the library keeps one search term in one place) but the suggestions are
 * this component's own state: only the combobox knows which row is highlighted, and the panel below
 * must not re-render on every arrow key.
 *
 * The list is a WAI-ARIA combobox (`role="combobox"`, `aria-autocomplete="list"`, `aria-expanded`,
 * `aria-controls`, `aria-activedescendant`). T48 makes the suggestions **partial matches by word**
 * (`ble` → Bleach, `naru` → Naruto and Yagate Kimi ni Naru) and Enter opens the first one even
 * without an explicit highlight; the × button and Escape are the same "limpar tudo" (term, list,
 * focus back in the field).
 */

/** The English title when AniList has one, else the native one; omitted when neither exists. */
export function resultSubtitle(anime: AnimeMetadataDTO): string | undefined {
  if (anime.titleEnglish !== null && anime.titleEnglish !== '') return anime.titleEnglish;
  if (anime.titleNative !== null && anime.titleNative !== '') return anime.titleNative;
  return undefined;
}

/** One suggestion: the cover (or its initials), the romaji title, and the subtitle line. */
function Option({
  anime,
  id,
  selected,
  onChoose,
}: {
  anime: AnimeMetadataDTO;
  id: string;
  selected: boolean;
  onChoose: () => void;
}): ReactElement {
  const subtitle = [resultSubtitle(anime), titleMetaCardLabel(anime)]
    .filter((part): part is string => part !== undefined && part !== '')
    .join(' · ');

  return (
    <li
      id={id}
      role="option"
      aria-selected={selected}
      onMouseDown={(event) => {
        // Keep the input focused: the click is the choice, not a blur followed by a listbox that
        // already closed.
        event.preventDefault();
      }}
      onClick={onChoose}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '6px 8px',
        borderRadius: 8,
        cursor: 'pointer',
        background: selected ? 'var(--ui-surface-2)' : 'transparent',
      }}
    >
      {anime.coverImage === null ? (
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
      ) : (
        <img
          src={anime.coverImage}
          alt=""
          style={{ width: 32, height: 44, borderRadius: 4, objectFit: 'cover' }}
        />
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
        <span style={{ fontSize: 12, color: 'var(--muted)' }}>{subtitle}</span>
      </span>
    </li>
  );
}

export interface AnimeSearchComboboxProps {
  /** The term owned by the page (the panel below reads the same value). */
  value: string;
  onChange: (value: string) => void;
  /** Enter with no highlighted suggestion: run the full search now. */
  onSubmit: () => void;
  /** Enter/click on a suggestion: the page opens that entry (never adds it, T42). */
  onSelect: (anime: AnimeMetadataDTO) => void;
}

export function AnimeSearchCombobox({
  value,
  onChange,
  onSubmit,
  onSelect,
}: AnimeSearchComboboxProps): ReactElement {
  const list = useSuggestions(value.trim());
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optionId = (index: number): string => `${listId}-option-${index}`;
  const term = value.trim();

  const choose = useCallback(
    (index: number): void => {
      const picked = list.items[index];
      if (picked === undefined) return;
      list.setOpen(false);
      list.setActive(-1);
      onSelect(picked);
    },
    [list, onSelect],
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
    list.reset();
    onChange('');
    inputRef.current?.focus();
  }, [list, onChange]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const count = list.items.length;
    if (event.key === 'ArrowDown' && count > 0) {
      event.preventDefault();
      list.setOpen(true);
      list.setActive((current) => (current < count - 1 ? current + 1 : 0));
      return;
    }
    if (event.key === 'ArrowUp' && count > 0) {
      event.preventDefault();
      list.setOpen(true);
      list.setActive((current) => (current > 0 ? current - 1 : count - 1));
      return;
    }
    if (event.key === 'Home' && list.open) {
      event.preventDefault();
      list.setActive(0);
      return;
    }
    if (event.key === 'End' && list.open) {
      event.preventDefault();
      list.setActive(count - 1);
      return;
    }
    if (event.key === 'Enter') {
      // The page's form also handles Enter; a suggestion wins, and T48 makes that "the first one"
      // even when nothing was highlighted — Enter opens the best partial match instead of
      // re-running the search the dropdown already answered.
      event.preventDefault();
      if (count > 0) choose(list.active >= 0 ? list.active : 0);
      else onSubmit();
      return;
    }
    if (event.key === 'Escape') {
      // T48: Escape is the keyboard's "limpar tudo", not just "close the list".
      event.preventDefault();
      clearTerm();
    }
  };

  return (
    <div className="anime-search-combobox" style={{ position: 'relative', width: '100%' }}>
      <TextInput
        ref={inputRef}
        role="combobox"
        aria-label="Buscar anime no AniList"
        aria-autocomplete="list"
        aria-expanded={list.expanded}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-activedescendant={
          list.expanded && list.active >= 0 ? optionId(list.active) : undefined
        }
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => {
          // Focusing after a clear must not resurrect the list the clear just closed.
          if (term.length >= SUGGESTION_MIN_CHARS && list.items.length > 0) list.setOpen(true);
        }}
        onBlur={() => list.setOpen(false)}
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
        hidden={!list.expanded}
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
        {list.items.map((anime, index) => (
          <Option
            key={anime.anilistId}
            anime={anime}
            id={optionId(index)}
            selected={index === list.active}
            onChoose={() => choose(index)}
          />
        ))}
      </ul>
    </div>
  );
}
