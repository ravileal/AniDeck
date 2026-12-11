import type { ReactElement, ReactNode } from 'react';
import { TvLoading } from '../TvLoading';
import { ShelfRowFrame } from './ShelfRowFrame';
import type { TvHomeSection } from './types';

/**
 * The section chrome both home shelves share: the labelled `<section>`, its heading, the search's
 * own status line when it has one, and the frame. Only the tiles and the frame's layout differ —
 * posters in a vertical grid in {@link ShelfSection}, episode stills in a one-line carousel in
 * {@link EpisodeRow}.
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
