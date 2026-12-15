import { useEffect, useRef } from 'react';
import type { AnimeMetadataDTO } from '../../api/types';

/**
 * The season backdrop art: the focused poster's banner (else its cover), persisting while the
 * ring sits on the tabs or the top bar. Moving focus up to the menu must never leave the
 * transparent bar over plain dark background (operator) — the last painted poster stays as
 * the blurred art until a poster is focused again.
 */
export function usePosterBackdrop(focused: AnimeMetadataDTO | null): string | null {
  const last = useRef<AnimeMetadataDTO | null>(null);

  useEffect(() => {
    if (focused !== null) last.current = focused;
  }, [focused]);

  const anime = focused ?? last.current;
  return anime?.bannerImage ?? anime?.coverImage ?? null;
}
