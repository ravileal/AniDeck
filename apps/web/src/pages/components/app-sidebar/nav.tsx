import type { ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { LibraryIcon, QueueIcon, RulesIcon, SeasonIcon } from './icons';

/**
 * The rail's destinations and the terms that name them (T48).
 *
 * `sectionOf` lives here because both halves of the shell need it: it decides which item owns a
 * location (so exactly one is current, on every screen). The search the rail used to host moved to
 * the library header (T-H7) and is gone from here — a second field bound to the same `?q=` leaked
 * the library term into the menu.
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
