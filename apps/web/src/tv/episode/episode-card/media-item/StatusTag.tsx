import type { ReactElement } from 'react';
import type { EpisodeDisplay } from '../../display';

/**
 * The one visible status word of a media item (lane tv-status-tags).
 *
 * Since T87 the card paints no state caption; the owner asked for one badge back. It is a painter
 * only: the word and its tone come from `episodeDisplay`'s `tag`, which already applied the priority
 * (`removendo` > `cancelando` > `falhou` > in-flight > calendar > `baixado` > `pronto para baixar`).
 * The stylesheet reads `data-tone` for the hue, so every colour stays a theme token.
 */
export function StatusTag({ display }: { display: EpisodeDisplay }): ReactElement {
  const { tag } = display;
  return (
    <span className="tv-series-status-tag" data-tone={tag.tone} data-status-tag={tag.text}>
      {tag.text}
    </span>
  );
}
