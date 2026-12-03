import { useEffect, useRef } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import { useSearchParams } from 'react-router-dom';

/**
 * The library search in the page header (T-H7).
 *
 * It owns no term of its own: `?q=` is the term, exactly as the rail's combobox reads and writes
 * it, so the field, the `AnimeSearchPanel` below and a hand-edited address all agree on one value.
 * A keystroke replaces the URL entry instead of pushing one per letter, and a pill's `?status=` is
 * carried through untouched — the same URL params are copied, never rebuilt.
 *
 * The `/` badge is a real shortcut: a keydown listener on `window` focuses the field from anywhere
 * on the page, and deliberately stands down while any editable element already has the keyboard —
 * a user typing a slash into another input means a slash, not a focus jump. Escape clears the term
 * and leaves the cursor where it was, so the user can keep typing a new one.
 *
 * The field is the mockup's 256×32: the magnifier names the control on the left, the badge
 * advertises the shortcut on the right, and the 8px radius matches the switcher beside it. The
 * width travels as a custom property so the phone block in `theme.css` can still give the field
 * the whole row without a second, larger measure.
 */

/**
 * Where a keystroke already belongs: an input, a textarea, a select or a contenteditable.
 */
const ownsTheKeyboard = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable === true
  );
};

/** The field's width, read by `.library-search` in `theme.css`. */
const SHELL_STYLE: CSSProperties = {
  position: 'relative',
  '--library-search-width': '256px',
} as CSSProperties;

const FIELD_STYLE: CSSProperties = {
  width: '100%',
  height: 32,
  padding: '0 34px 0 30px',
  border: '1px solid var(--ui-border)',
  borderRadius: 8,
  background: 'var(--ui-surface-2)',
  color: 'var(--ui-text)',
  fontFamily: 'inherit',
  fontSize: 13,
  lineHeight: 1.4,
  outline: 'none',
};

const BADGE_STYLE: CSSProperties = {
  position: 'absolute',
  right: 8,
  top: '50%',
  transform: 'translateY(-50%)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 18,
  height: 18,
  padding: '0 4px',
  border: '1px solid var(--ui-border)',
  borderRadius: 5,
  background: 'var(--ui-surface)',
  color: 'var(--ui-text-3)',
  fontFamily: 'inherit',
  fontSize: 12,
  lineHeight: 1,
  pointerEvents: 'none',
};

const GLYPH_STYLE: CSSProperties = {
  position: 'absolute',
  left: 9,
  top: '50%',
  transform: 'translateY(-50%)',
  display: 'inline-flex',
  color: 'var(--ui-text-3)',
  pointerEvents: 'none',
};

/** The magnifier: the field's own label, drawn in the header so the box needs no placeholder icon. */
function MagnifierGlyph(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m15.4 15.4 4.1 4.1" />
    </svg>
  );
}

export function LibrarySearch(): ReactElement {
  const [searchParams, setSearchParams] = useSearchParams();
  const inputRef = useRef<HTMLInputElement>(null);
  const term = searchParams.get('q') ?? '';

  const writeTerm = (next: string): void => {
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        if (next === '') params.delete('q');
        else params.set('q', next);
        return params;
      },
      { replace: true },
    );
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const bare = !event.metaKey && !event.ctrlKey && !event.altKey;
      if (event.key !== '/' || !bare || ownsTheKeyboard(event.target)) return;
      event.preventDefault();
      inputRef.current?.focus();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div className="library-search" style={SHELL_STYLE}>
      <span className="library-search-icon" aria-hidden="true" style={GLYPH_STYLE}>
        <MagnifierGlyph />
      </span>
      <input
        ref={inputRef}
        type="search"
        value={term}
        aria-label="Buscar na biblioteca"
        placeholder="Buscar na biblioteca"
        onChange={(event) => writeTerm(event.target.value)}
        onKeyDown={(event) => {
          // Escape is the field's own undo: it empties the term and keeps the focus, so the next
          // keystroke starts a fresh search instead of landing on another control.
          if (event.key !== 'Escape' || term === '') return;
          event.preventDefault();
          writeTerm('');
        }}
        style={FIELD_STYLE}
      />
      <kbd aria-hidden="true" className="library-search-key" style={BADGE_STYLE}>
        /
      </kbd>
    </div>
  );
}
