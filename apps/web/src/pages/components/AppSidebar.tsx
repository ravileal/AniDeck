import { useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { BrandMark, ToggleIcon } from './app-sidebar/icons';
import { SIDEBAR_SECTIONS, SectionLink, SidebarSearch, sectionOf } from './app-sidebar/nav';

export { libraryPathForTerm, sectionOf, SidebarSearch, SIDEBAR_SECTIONS } from './app-sidebar/nav';
export type { SidebarSection } from './app-sidebar/nav';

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
 *
 * The glyphs are `app-sidebar/icons.tsx`; the destinations, the `sectionOf` rule, the library URL and
 * the search field are `app-sidebar/nav.tsx`. What is left here is the rail's own two widths.
 */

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
          {SIDEBAR_SECTIONS.map((section) => (
            <SectionLink
              key={section.value}
              section={section}
              current={section.value === active}
              expanded={expanded}
            />
          ))}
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
