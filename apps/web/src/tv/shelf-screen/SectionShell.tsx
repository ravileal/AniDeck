import type { ReactElement, ReactNode } from 'react';
import { ShelfRowFrame } from './ShelfRowFrame';
import type { TvHomeSection } from './types';

/**
 * The section chrome both home rows share: the labelled `<section>`, its heading, the search's
 * own status line when it has one, and the carousel frame. Only the tiles inside differ — posters
 * in {@link ShelfSection}, episode stills in {@link EpisodeRow}.
 */
export interface SectionShellProps {
  section: TvHomeSection;
  className: string;
  rowClassName: string;
  arrows: boolean;
  registerGrid: (id: string) => (element: HTMLElement | null) => void;
  children: ReactNode;
}

export function SectionShell(props: SectionShellProps): ReactElement {
  const { section, className, rowClassName, arrows, registerGrid, children } = props;
  return (
    <section
      className={className}
      aria-label={section.title}
      id={`tv-section-${section.id}`}
      data-section={section.id}
    >
      <h2 className="tv-home-heading">{section.title}</h2>
      {section.note === undefined ? null : (
        <p className="tv-home-status" role="status" data-tv-search-status>
          {section.note}
        </p>
      )}
      <ShelfRowFrame
        className={rowClassName}
        rowId={section.id}
        registerGrid={registerGrid}
        arrows={arrows}
      >
        {children}
      </ShelfRowFrame>
    </section>
  );
}
