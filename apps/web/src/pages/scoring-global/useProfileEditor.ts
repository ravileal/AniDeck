import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { ScoringProfile } from '../../api/scoring';
import { savedIdsOf } from './form';
import {
  withAddedRule,
  withProfileFields,
  withRuleLabel,
  withRulePatterns,
  withRuleTokens,
  withRuleWeight,
  withoutRule,
  withoutSet,
} from './profileOps';
import type { FormProfile } from './types';

/** Every edit of the criteria tab, keyed by the criterion and the row it acts on. */
export interface ProfileEditor {
  updateProfile: (patch: Partial<Omit<ScoringProfile, 'values'>>) => void;
  changeLabel: (setId: string, index: number, label: string) => void;
  changePatterns: (setId: string, index: number, patterns: string[]) => void;
  changeTokens: (setId: string, index: number, tokens: string[]) => void;
  changeWeight: (setId: string, index: number, weight: number) => void;
  removeRule: (setId: string, index: number) => void;
  addRule: (setId: string) => void;
  removeSet: (setId: string) => void;
}

/**
 * The criteria handlers. Each one is a functional update over the profile, so two edits in the same
 * tick (a label and a weight) both land; the saved profile only decides which ids and keys exist.
 */
export function useProfileEditor(
  setProfile: Dispatch<SetStateAction<FormProfile | null>>,
  savedProfile: ScoringProfile | null,
): ProfileEditor {
  const updateProfile = useCallback(
    (patch: Partial<Omit<ScoringProfile, 'values'>>): void => {
      setProfile((current) => (current === null ? current : withProfileFields(current, patch)));
    },
    [setProfile],
  );

  const changeLabel = useCallback(
    (setId: string, index: number, label: string): void => {
      setProfile((current) =>
        current === null
          ? current
          : withRuleLabel(current, setId, index, label, savedIdsOf(savedProfile, setId)),
      );
    },
    [setProfile, savedProfile],
  );

  const changePatterns = useCallback(
    (setId: string, index: number, patterns: string[]): void => {
      setProfile((current) =>
        current === null ? current : withRulePatterns(current, setId, index, patterns),
      );
    },
    [setProfile],
  );

  const changeTokens = useCallback(
    (setId: string, index: number, tokens: string[]): void => {
      setProfile((current) =>
        current === null ? current : withRuleTokens(current, setId, index, tokens),
      );
    },
    [setProfile],
  );

  const changeWeight = useCallback(
    (setId: string, index: number, weight: number): void => {
      setProfile((current) =>
        current === null
          ? current
          : withRuleWeight(current, setId, index, weight, savedIdsOf(savedProfile, setId)),
      );
    },
    [setProfile, savedProfile],
  );

  const removeRule = useCallback(
    (setId: string, index: number): void => {
      setProfile((current) => (current === null ? current : withoutRule(current, setId, index)));
    },
    [setProfile],
  );

  const addRule = useCallback(
    (setId: string): void => {
      setProfile((current) => (current === null ? current : withAddedRule(current, setId)));
    },
    [setProfile],
  );

  const removeSet = useCallback(
    (setId: string): void => {
      setProfile((current) => (current === null ? current : withoutSet(current, setId)));
    },
    [setProfile],
  );

  return {
    updateProfile,
    changeLabel,
    changePatterns,
    changeTokens,
    changeWeight,
    removeRule,
    addRule,
    removeSet,
  };
}
