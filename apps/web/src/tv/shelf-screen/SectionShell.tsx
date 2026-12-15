import type { KeyboardEvent as ReactKeyboardEvent, ReactElement, ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTvStage } from '../tvStage';
import { useTvSearch } from '../tvSearch';
import { TvLoading } from '../TvLoading';
import { ShelfRowFrame } from './ShelfRowFrame';
import './searchEmpty.css';
import type { TvHomeSection } from './types';

/**
 * The section chrome both home shelves share: the labelled `<section>`, its heading, the search's
 * own status line when it has one, and the frame. Only the tiles and the frame's layout differ —
 * posters in a vertical grid in {@link ShelfSection}, episode stills in a one-line carousel in
 * {@link EpisodeRow}.
 *
 * Since run anime-tracker-ui-v6 the shell also paints the **empty answer** of a standing query: the
 * two ways out (`Lançamentos`, `Biblioteca`) as real buttons, reachable by the remote. They are not
 * ring stops of the wall — a query with no answer leaves the wall with no cards — so the row owns
 * its own small grammar: `←/→` walk it, `↑` gives the caret back to the field, OK/Enter opens the
 * route of the action under the focus. A dead end is the one thing the empty state cannot be.
 */
export interface SectionShellProps {
  section: TvHomeSection;
  className: string;
  rowClassName: string;
  /** `row` is the sideways carousel; `grid` is the vertical wall (library, search results). */
  layout?: 'row' | 'grid';
  arrows: boolean;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  children: ReactNode;
}

export function SectionShell(props: SectionShellProps): ReactElement {
  const {
    section,
    className,
    rowClassName,
    layout = 'row',
    arrows,
    registerGrid,
    children,
  } = props;
  const navigate = useNavigate();
  const { search } = useLocation();
  const tvSearch = useTvSearch();
  const stage = useTvStage();

  /* «Biblioteca» here leaves the search (S54 item 3), not a route: clear, un-browse, and ask
   * the bar to close its field; every other action is a route, as before. */
  const activateAction = (action: HTMLElement): void => {
    if (action.getAttribute('data-action-id') === 'empty:library') {
      tvSearch.clear();
      tvSearch.setBrowsing(false);
      stage.closeField();
      return;
    }
    navigate({ pathname: action.getAttribute('data-to') ?? '/tv', search });
  };

  const onEmptyKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null;
    const action = target?.closest<HTMLElement>('[data-tv-empty-action]') ?? null;
    if (action === null) return;
    const actions = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[data-tv-empty-action]'),
    );
    const index = actions.indexOf(action);
    if (index < 0) return;

    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      const next = Math.max(
        0,
        Math.min(index + (event.key === 'ArrowRight' ? 1 : -1), actions.length - 1),
      );
      actions[next]?.focus();
      return;
    }
    if (event.key === 'ArrowUp') {
      // Up is the way back to the text: the row is the last stop of the screen, never a trap.
      event.preventDefault();
      event.stopPropagation();
      document.querySelector<HTMLInputElement>('[data-tv-rail-search] input')?.focus();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      activateAction(action);
    }
  };

  return (
    <section
      className={className}
      aria-label={section.title}
      id={`tv-section-${section.id}`}
      data-section={section.id}
    >
      <h2 className="tv-home-heading">{section.title}</h2>
      {section.loading === undefined ? null : <TvLoading label={section.loading} />}
      {section.note === undefined ? null : (
        <p className="tv-home-status" role="status" data-tv-search-status>
          {section.note}
        </p>
      )}
      {section.empty === undefined ? null : (
        <div className="tv-empty" data-tv-empty onKeyDown={onEmptyKeyDown}>
          <p className="tv-home-status tv-empty-text">{section.empty.text}</p>
          <div className="tv-empty-actions" role="group" aria-label="Para onde ir">
            {section.empty.actions.map((action) => (
              <button
                key={action.id}
                type="button"
                className="tv-empty-action"
                data-tv-empty-action
                data-action-id={action.id}
                data-to={action.to}
                onClick={(event) => activateAction(event.currentTarget)}
              >
                <span className="tv-empty-action-label">{action.label}</span>
                <span className="tv-empty-action-description">{action.description}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <ShelfRowFrame
        className={rowClassName}
        rowId={section.id}
        layout={layout}
        registerGrid={registerGrid}
        arrows={arrows}
      >
        {children}
      </ShelfRowFrame>
    </section>
  );
}
