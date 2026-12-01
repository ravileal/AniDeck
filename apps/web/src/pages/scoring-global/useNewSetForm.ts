import { useCallback, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { newTierOf, slugify } from './form';
import { withAddedSet, withAppendedTier } from './profileOps';
import type { FormProfile, RuleSource } from './types';

/**
 * The "Nova regra" form. One state decides the fields and the button: the source the reader picks
 * (title, description or seeders), not a later step. Confirming a criterion opens it, so the rule
 * the reader just created is visible instead of folded away.
 */
export interface NewSetForm {
  adding: boolean;
  source: RuleSource;
  label: string;
  id: string;
  tierMin: number;
  tierMax: number;
  start: () => void;
  changeSource: (source: RuleSource) => void;
  changeLabel: (label: string) => void;
  changeTierMin: (value: number) => void;
  changeTierMax: (value: number) => void;
  reset: () => void;
  confirmSet: () => void;
  confirmTier: () => void;
}

export function useNewSetForm(
  setProfile: Dispatch<SetStateAction<FormProfile | null>>,
  openSet: (setId: string) => void,
): NewSetForm {
  const [adding, setAdding] = useState(false);
  const [source, setSource] = useState<RuleSource>('title');
  const [label, setLabel] = useState('');
  const [id, setId] = useState('');
  const [tierMin, setTierMin] = useState(1);
  const [tierMax, setTierMax] = useState(0);

  /** One field: the id names the weight keys, so the screen derives it instead of asking (T13.8). */
  const changeLabel = useCallback((next: string): void => {
    setLabel(next);
    setId(slugify(next));
  }, []);

  const reset = useCallback((): void => {
    setAdding(false);
    setSource('title');
    setLabel('');
    setId('');
    setTierMin(1);
    setTierMax(0);
  }, []);

  const confirmSet = useCallback((): void => {
    const nextId = slugify(id);
    const nextLabel = label.trim();
    if (nextId === '' || nextLabel === '') return;
    setProfile((current) =>
      current === null ? current : withAddedSet(current, nextId, nextLabel, source),
    );
    openSet(nextId);
    reset();
  }, [id, label, source, reset, setProfile, openSet]);

  /** The seeders source's "add": a band appended to the same ordered list the scorer reads. */
  const confirmTier = useCallback((): void => {
    setProfile((current) =>
      current === null ? current : withAppendedTier(current, newTierOf(tierMin, tierMax)),
    );
    reset();
  }, [tierMin, tierMax, reset, setProfile]);

  return {
    adding,
    source,
    label,
    id,
    tierMin,
    tierMax,
    start: () => setAdding(true),
    changeSource: setSource,
    changeLabel,
    changeTierMin: setTierMin,
    changeTierMax: setTierMax,
    reset,
    confirmSet,
    confirmTier,
  };
}
