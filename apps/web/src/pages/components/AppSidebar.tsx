import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { AnimeMetadataDTO } from '../../api/types';
import { AnimeSearchCombobox } from './AnimeSearchPanel';

/**
 * The app's navigation rail (task T48).
 *
 * Six complaints asked for the same thing: the app stopped being a single page with a header and
 * became a shell. This file is the left half of that shell:
 *
 * - **Collapsed by default, icons only.** The rail costs 64px, so the library keeps its width; the
 *   labels and the search field appear when the pointer enters it, when it receives keyboard focus,
 *   or when the toggle pins it open.
 * - **The anime search lives here**, not in a page header. It writes the term to `?q=` on `/`, so
 *   the library reads one term from one place (the URL) and "limpar tudo" is simply an empty URL.
 *   A suggestion opens the preview (`/anilist/:id`) and never adds anything (the T42 rule).
 * - **Biblioteca, Temporada, Fila and Regras are its items**, in that order. Biblioteca is `/`,
 *   which stays the app's home screen; the queue and the rules keep their old routes.
 *
 * The old `AppHeader`/`SegmentedControl` pair is gone from the desktop shell: its switcher became
 * this nav, its brand became the mark at the top, and its config chips moved to the rail's footer
 * (visible when expanded). TV mode renders no sidebar at all — the 10-foot screens own their
 * chrome, and `/tv` keeps its own search bar (T37).
 */

/** One rail entry: the route it opens and the glyph it shows while collapsed. */
export interface SidebarSection {
  value: string;
  label: string;
  icon: ReactElement;
}

/** The four sections, in the order they sit in the rail. `/` first: it is the home screen. */
export const SIDEBAR_SECTIONS: readonly SidebarSection[] = [
  { value: '/', label: 'Biblioteca', icon: <LibraryIcon /> },
  { value: '/season', label: 'Temporada', icon: <SeasonIcon /> },
  { value: '/queue', label: 'Fila', icon: <QueueIcon /> },
  { value: '/scoring', label: 'Regras', icon: <RulesIcon /> },
];

/**
 * Which rail item owns a location.
 *
 * The exact screens keep themselves; a series detail (or the 404) belongs to the library it was
 * opened from, so exactly one item is always current. `/scoring` is exact because
 * `/series/:id/scoring` is a library screen, not the global rules.
 */
export function sectionOf(pathname: string): string {
  if (pathname === '/season' || pathname.startsWith('/season/')) return '/season';
  if (pathname === '/queue' || pathname.startsWith('/queue/')) return '/queue';
  if (pathname === '/scoring') return '/scoring';
  return '/';
}

/** The library URL for a search term: `/` with `?q=`, or bare `/` when the term is empty. */
export function libraryPathForTerm(term: string): string {
  if (term === '') return '/';
  return `/?${new URLSearchParams({ q: term }).toString()}`;
}

const GLYPH_PROPS = {
  width: 16,
  height: 16,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: 'false',
} as const;

/** Biblioteca: the poster grid, four cells. */
function LibraryIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.4" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.4" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.4" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.4" />
    </svg>
  );
}

/** Temporada: a calendar with the current day marked. */
function SeasonIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
      <path d="M3.5 9.5h17M8 3.5V6M16 3.5V6" />
      <circle cx="12" cy="15" r="1.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Fila: the download tray, the same verb the queue screen owns. */
function QueueIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M12 3.5v10" />
      <path d="M8 10l4 4 4-4" />
      <path d="M4 16.5v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

/** Regras: three sliders, the scoring weights the rules screen edits. */
function RulesIcon(): ReactElement {
  return (
    <svg {...GLYPH_PROPS}>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2.2" />
      <circle cx="8" cy="17" r="2.2" />
    </svg>
  );
}

/** The collapse/expand chevron: points right to expand, left to collapse. */
function ToggleIcon({ expanded }: { expanded: boolean }): ReactElement {
  return (
    <svg
      {...GLYPH_PROPS}
      width="14"
      height="14"
      style={{ transform: expanded ? 'none' : 'rotate(180deg)' }}
    >
      <path d="M14 6l-6 6 6 6" />
    </svg>
  );
}

/** The brand mark that survives the collapse: two letters, no wordmark to clip. */
function BrandMark(): ReactElement {
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 32,
        height: 32,
        flexShrink: 0,
        borderRadius: 9,
        background: 'var(--ui-surface-2)',
        color: 'var(--ui-accent)',
        fontSize: 12,
        fontWeight: 800,
        letterSpacing: 0.4,
      }}
    >
      AT
    </span>
  );
}

/**
 * The sidebar's anime search (T48).
 *
 * It owns no term of its own: the URL is the state. Typing writes `?q=` on `/` with
 * `history.replace`, so the library below filters without a history entry per keystroke; the × and
 * Escape clear it by taking `q` out of the URL, which is exactly "volta a biblioteca ao estado sem
 * busca". A suggestion opens `/anilist/:id` — the search never adds a series.
 */
export function SidebarSearch(): ReactElement {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const term = pathname === '/' ? (new URLSearchParams(search).get('q') ?? '') : '';

  const goToTerm = (next: string): void => {
    navigate(libraryPathForTerm(next), { replace: true });
  };

  const handleSelect = (anime: AnimeMetadataDTO): void => {
    navigate(`/anilist/${anime.anilistId}`);
  };

  return (
    <div className="sidebar-search" data-testid="sidebar-search" style={{ position: 'static' }}>
      <AnimeSearchCombobox
        value={term}
        onChange={goToTerm}
        // Enter with no suggestion still lands on the library with the typed term; there is no
        // second search to run here, the results panel below owns that.
        onSubmit={() => goToTerm(term)}
        onSelect={handleSelect}
      />
    </div>
  );
}

export interface AppSidebarProps {
  /** Footer slot: the shell puts the config chips here while the rail is expanded. */
  footer?: ReactNode;
}

/**
 * The rail itself.
 *
 * `pinned` is the user's choice (the toggle), while `hovered`/`focused` are transient readings of
 * where the pointer and the keyboard are: a sidebar that collapses the moment the mouse leaves the
 * search would be unusable, and a keyboard user must never be left without the field they tabbed
 * into. Only the rail is sticky (`position: sticky`) — on a series page the content scrolls under
 * nothing, which is the T48 rule that the old header broke.
 */
export function AppSidebar({ footer }: AppSidebarProps): ReactElement {
  const { pathname } = useLocation();
  const active = sectionOf(pathname);
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);

  const expanded = pinned || hovered || focused;

  const toggle = (): void => {
    // The toggle flips the **pinned** state, never the derived one: a pointer click focuses this
    // button first, and that focus already made the rail transiently expanded, so reading
    // `expanded` here would collapse on the same click that meant to pin it open.
    setPinned((current) => !current);
    setHovered(false);
    setFocused(false);
  };

  return (
    <aside
      className="app-sidebar"
      aria-label="Navegação principal"
      data-expanded={expanded ? 'true' : 'false'}
      style={{
        position: 'sticky',
        top: 0,
        alignSelf: 'flex-start',
        height: '100vh',
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        width: expanded ? 264 : 64,
        padding: expanded ? '12px' : '12px 8px',
        borderRight: '1px solid var(--ui-border)',
        background: 'var(--ui-surface)',
        overflow: 'hidden',
        transition: 'width 0.18s ease, padding 0.18s ease',
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (next === null || !event.currentTarget.contains(next)) setFocused(false);
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Link
          to="/"
          aria-label="anime-tracker"
          title="anime-tracker"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            minWidth: 0,
            color: 'var(--ui-text)',
            fontWeight: 700,
            textDecoration: 'none',
            whiteSpace: 'nowrap',
          }}
        >
          <BrandMark />
          {expanded ? (
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>anime-tracker</span>
          ) : null}
        </Link>

        <button
          type="button"
          aria-label={expanded ? 'Recolher menu lateral' : 'Expandir menu lateral'}
          title={expanded ? 'Recolher menu lateral' : 'Expandir menu lateral'}
          aria-expanded={expanded}
          onClick={toggle}
          style={{
            marginLeft: 'auto',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 26,
            height: 26,
            flexShrink: 0,
            padding: 0,
            border: '1px solid var(--ui-border)',
            borderRadius: 999,
            background: 'var(--ui-surface-2)',
            color: 'var(--ui-text-2)',
            cursor: 'pointer',
          }}
        >
          <ToggleIcon expanded={expanded} />
        </button>
      </div>

      {expanded ? <SidebarSearch /> : null}

      <nav aria-label="Seções">
        <ul
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            margin: 0,
            padding: 0,
            listStyle: 'none',
          }}
        >
          {SIDEBAR_SECTIONS.map((section) => {
            const current = section.value === active;
            return (
              <li key={section.value}>
                <Link
                  to={section.value}
                  aria-label={section.label}
                  title={section.label}
                  aria-current={current ? 'page' : undefined}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '9px 10px',
                    borderRadius: 9,
                    color: current ? 'var(--ui-text)' : 'var(--ui-text-2)',
                    background: current ? 'var(--ui-surface-2)' : 'transparent',
                    fontWeight: current ? 600 : 500,
                    fontSize: 13,
                    textDecoration: 'none',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                  }}
                >
                  <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0 }}>
                    {section.icon}
                  </span>
                  {expanded ? <span>{section.label}</span> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {expanded && footer !== undefined ? (
        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {footer}
        </div>
      ) : null}
    </aside>
  );
}
