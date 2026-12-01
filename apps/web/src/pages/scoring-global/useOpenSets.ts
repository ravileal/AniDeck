import { useCallback, useState } from 'react';
import { SUBS_SET_ID } from './constants';

/** Which criteria are open: the subtitle fallback starts open, everything else stays folded. */
export interface OpenSets {
  openSets: string[];
  seedersOpen: boolean;
  toggleSet: (setId: string) => void;
  /** Open without toggling: a button that adds a rule must leave the rules visible. */
  openSet: (setId: string) => void;
  toggleSeeders: () => void;
}

export function useOpenSets(): OpenSets {
  const [openSets, setOpenSets] = useState<string[]>([SUBS_SET_ID]);
  const [seedersOpen, setSeedersOpen] = useState(false);

  const toggleSet = useCallback((setId: string): void => {
    setOpenSets((current) =>
      current.includes(setId) ? current.filter((entry) => entry !== setId) : [...current, setId],
    );
  }, []);

  const openSet = useCallback((setId: string): void => {
    setOpenSets((current) => (current.includes(setId) ? current : [...current, setId]));
  }, []);

  const toggleSeeders = useCallback((): void => setSeedersOpen((current) => !current), []);

  return { openSets, seedersOpen, toggleSet, openSet, toggleSeeders };
}
