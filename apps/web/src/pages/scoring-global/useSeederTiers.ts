import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { valueSetsOf } from '../../api/scoring';
import type { ScoringProfile } from '../../api/scoring';
import { nextSeederMin } from './form';
import {
  withAppendedTier,
  withSeederMax,
  withSeederMin,
  withSeederWeight,
  withoutSeederTier,
} from './profileOps';
import type { FormProfile } from './types';

/** The seeders card's own editors: the band's range, its weight, and the list itself. */
export interface SeederEditor {
  changeWeight: (index: number, weight: number) => void;
  changeMin: (index: number, minSeeders: number) => void;
  changeMax: (index: number, maxSeeders: number) => void;
  add: () => void;
  remove: (index: number) => void;
}

export function useSeederTiers(
  setProfile: Dispatch<SetStateAction<FormProfile | null>>,
  savedProfile: ScoringProfile | null,
): SeederEditor {
  const changeWeight = useCallback(
    (index: number, weight: number): void => {
      setProfile((current) => {
        if (current === null) return current;
        const tier = valueSetsOf(current).seederTiers[index];
        if (tier === undefined) return current;
        const isSaved =
          savedProfile !== null &&
          valueSetsOf(savedProfile).seederTiers.some(
            (entry) => entry.minSeeders === tier.minSeeders,
          );
        return withSeederWeight(current, index, weight, isSaved);
      });
    },
    [setProfile, savedProfile],
  );

  const changeMin = useCallback(
    (index: number, minSeeders: number): void => {
      setProfile((current) => {
        if (current === null) return current;
        const tier = valueSetsOf(current).seederTiers[index];
        if (tier === undefined) return current;
        const savedTier =
          savedProfile === null
            ? undefined
            : valueSetsOf(savedProfile).seederTiers.find(
                (entry) => entry.minSeeders === tier.minSeeders,
              );
        return withSeederMin(current, index, minSeeders, savedTier);
      });
    },
    [setProfile, savedProfile],
  );

  const changeMax = useCallback(
    (index: number, maxSeeders: number): void => {
      setProfile((current) =>
        current === null ? current : withSeederMax(current, index, maxSeeders),
      );
    },
    [setProfile],
  );

  /** The card's "add": a band with the first free minimum, open-ended. */
  const add = useCallback((): void => {
    setProfile((current) =>
      current === null
        ? current
        : withAppendedTier(current, {
            minSeeders: nextSeederMin(valueSetsOf(current).seederTiers),
            weight: 0,
          }),
    );
  }, [setProfile]);

  const remove = useCallback(
    (index: number): void => {
      setProfile((current) => (current === null ? current : withoutSeederTier(current, index)));
    },
    [setProfile],
  );

  return { changeWeight, changeMin, changeMax, add, remove };
}
