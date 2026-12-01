import type { ReactElement } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import type { AnimeMetadataDTO } from '../../../api/types';
import { AnimeSearchCombobox } from '../AnimeSearchPanel';
import { LibraryIcon, QueueIcon, RulesIcon, SeasonIcon } from './icons';

/**
 * The rail's destinations and the terms that name them (T48).
 *
 * Two rules live here because both halves of the shell need them: which item owns a location (so
 * exactly one is current, on every screen), and how a search term becomes a library URL (so the
 * search writes the one place the library reads).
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

/** One section link: the glyph always, the word while the rail is expanded. */
export function SectionLink({
  section,
  current,
  expanded,
}: {
  section: SidebarSection;
  current: boolean;
  expanded: boolean;
}): ReactElement {
  return (
    <li>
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
}
