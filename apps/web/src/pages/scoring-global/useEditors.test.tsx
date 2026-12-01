import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ScoringProfile } from '../../api/scoring';
import { toForm } from './form';
import type { FormProfile } from './types';
import { useNewSetForm } from './useNewSetForm';
import { useOpenSets } from './useOpenSets';
import { useProfileEditor } from './useProfileEditor';
import { useSeederTiers } from './useSeederTiers';

const profile: ScoringProfile = {
  required: [],
  preferred: [],
  rejected: [],
  aliases: [],
  preferPtbr: true,
  preferredGroups: [],
  values: {
    sets: [
      {
        id: 'subs',
        label: 'Legendas',
        keyPrefix: 'subs',
        values: [
          { id: 'ptbr', label: 'PT-BR', patterns: ['/ptbr/'], weight: 30 },
          { id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 },
        ],
      },
      {
        id: 'audio',
        label: 'Áudio',
        values: [{ id: 'jpn', label: 'Japonês', patterns: ['/jpn/'], weight: 6 }],
      },
    ],
    seederTiers: [
      { minSeeders: 10, weight: 6 },
      { minSeeders: 1, weight: 2 },
    ],
  },
  categories: ['1_3'],
  weights: { subsPtbr: 30, audioJpn: 6, seeders10: 6, seeders1: 2 },
};

const setupEditor = (saved: ScoringProfile | null = profile) =>
  renderHook(() => {
    const [current, setProfile] = useState<FormProfile | null>(toForm(profile));
    const editor = useProfileEditor(setProfile, saved);
    return { current, editor };
  });

const setupSeeders = (saved: ScoringProfile | null = profile) =>
  renderHook(() => {
    const [current, setProfile] = useState<FormProfile | null>(toForm(profile));
    const seeders = useSeederTiers(setProfile, saved);
    return { current, seeders };
  });

describe('useProfileEditor', () => {
  it('renames a saved value without moving its id', () => {
    const { result } = setupEditor();
    act(() => result.current.editor.changeLabel('audio', 0, 'Japonês (dub)'));
    const rule = result.current.current?.values.sets[1]?.values[0];
    expect(rule?.id).toBe('jpn');
    expect(rule?.label).toBe('Japonês (dub)');
  });

  it('derives the id of a new value from its label', () => {
    const { result } = setupEditor();
    act(() => result.current.editor.addRule('audio'));
    act(() => result.current.editor.changeLabel('audio', 1, 'Inglês'));
    const rule = result.current.current?.values.sets[1]?.values[1];
    expect(rule?.id).toBe('ingles');
  });

  it('prices a saved value through its weight key', () => {
    const { result } = setupEditor();
    act(() => result.current.editor.changeWeight('subs', 0, 12));
    expect(result.current.current?.weights['subsPtbr']).toBe(12);
    expect(result.current.current?.values.sets[0]?.values[0]?.weight).toBe(30);
  });

  it('writes patterns and marks on the row itself', () => {
    const { result } = setupEditor();
    act(() => result.current.editor.changePatterns('audio', 0, ['/jp/']));
    act(() => result.current.editor.changeTokens('audio', 0, ['ptbr']));
    expect(result.current.current?.values.sets[1]?.values[0]?.patterns).toEqual(['/jp/']);
    expect(result.current.current?.values.sets[1]?.values[0]?.tokens).toEqual(['ptbr']);
  });

  it('adds a rule before the fallback, removes one, and drops a whole criterion', () => {
    const { result } = setupEditor();
    act(() => result.current.editor.addRule('subs'));
    expect(result.current.current?.values.sets[0]?.values.map((rule) => rule.id)).toEqual([
      'ptbr',
      'novo',
      'unknown',
    ]);
    act(() => result.current.editor.removeRule('subs', 0));
    expect(result.current.current?.values.sets[0]?.values.map((rule) => rule.id)).toEqual([
      'novo',
      'unknown',
    ]);
    act(() => result.current.editor.removeSet('audio'));
    expect(result.current.current?.values.sets.map((set) => set.id)).toEqual(['subs']);
    expect(result.current.current?.weights['audioJpn']).toBeUndefined();
  });

  it('patches the top-level fields', () => {
    const { result } = setupEditor();
    act(() => result.current.editor.updateProfile({ preferPtbr: false, maxSizeGb: 3 }));
    expect(result.current.current?.preferPtbr).toBe(false);
    expect(result.current.current?.maxSizeGb).toBe(3);
  });
});

describe('useSeederTiers', () => {
  it('appends a band with the first free minimum', () => {
    const { result } = setupSeeders();
    act(() => result.current.seeders.add());
    const tiers = result.current.current?.values.seederTiers ?? [];
    expect(tiers.map((tier) => tier.minSeeders)).toEqual([10, 1, 2]);
    expect(tiers[2]?.weight).toBe(0);
  });

  it('carries the saved weight when a saved band minimum moves', () => {
    const { result } = setupSeeders();
    act(() => result.current.seeders.changeMin(0, 20));
    expect(result.current.current?.values.seederTiers[0]).toEqual({
      minSeeders: 20,
      maxSeeders: undefined,
      weight: 6,
    });
  });

  it('prices a saved band through its key and a new one on the band', () => {
    const { result } = setupSeeders();
    act(() => result.current.seeders.changeWeight(0, 9));
    expect(result.current.current?.weights['seeders10']).toBe(9);

    act(() => result.current.seeders.add());
    act(() => result.current.seeders.changeWeight(2, 4));
    expect(result.current.current?.values.seederTiers[2]?.weight).toBe(4);
    expect(result.current.current?.weights['seeders2']).toBeUndefined();
  });

  it('closes and opens a band, then removes it with its key', () => {
    const { result } = setupSeeders();
    act(() => result.current.seeders.changeMax(0, 49));
    expect(result.current.current?.values.seederTiers[0]?.maxSeeders).toBe(49);
    act(() => result.current.seeders.changeMax(0, 0));
    expect(result.current.current?.values.seederTiers[0]?.maxSeeders).toBeUndefined();
    act(() => result.current.seeders.remove(0));
    expect(result.current.current?.values.seederTiers.map((tier) => tier.minSeeders)).toEqual([1]);
    expect(result.current.current?.weights['seeders10']).toBeUndefined();
  });
});

describe('useNewSetForm', () => {
  const setupForm = () => {
    const opened = vi.fn();
    const hook = renderHook(() => {
      const [current, setProfile] = useState<FormProfile | null>(toForm(profile));
      const form = useNewSetForm(setProfile, opened);
      return { current, form };
    });
    return { ...hook, opened };
  };

  it('derives the id from the label', () => {
    const { result } = setupForm();
    act(() => result.current.form.changeLabel('Áudio (dub)'));
    expect(result.current.form.id).toBe('audio-dub');
  });

  it('creates a criterion, opens it and resets the form', () => {
    const { result, opened } = setupForm();
    act(() => result.current.form.start());
    act(() => result.current.form.changeLabel('Fonte'));
    act(() => result.current.form.confirmSet());

    expect(result.current.current?.values.sets.map((set) => set.id)).toEqual([
      'subs',
      'audio',
      'fonte',
    ]);
    expect(opened).toHaveBeenCalledWith('fonte');
    expect(result.current.form.adding).toBe(false);
    expect(result.current.form.label).toBe('');
  });

  it('refuses a duplicate criterion without creating it', () => {
    const { result } = setupForm();
    act(() => result.current.form.changeLabel('Subs'));
    act(() => result.current.form.confirmSet());
    expect(result.current.current?.values.sets).toHaveLength(2);
    expect(result.current.form.label).toBe('');
  });

  it('creates a numeric band and resets the form', () => {
    const { result } = setupForm();
    act(() => result.current.form.changeSource('seeders'));
    act(() => result.current.form.changeTierMin(100));
    act(() => result.current.form.changeTierMax(199));
    act(() => result.current.form.confirmTier());

    expect(result.current.current?.values.seederTiers.at(-1)).toEqual({
      minSeeders: 100,
      maxSeeders: 199,
      weight: 0,
    });
    expect(result.current.form.source).toBe('title');
    expect(result.current.form.tierMax).toBe(0);
  });

  it('resets without touching the profile', () => {
    const { result } = setupForm();
    act(() => result.current.form.start());
    act(() => result.current.form.changeLabel('X'));
    act(() => result.current.form.reset());
    expect(result.current.form.adding).toBe(false);
    expect(result.current.form.id).toBe('');
    expect(result.current.current?.values.sets).toHaveLength(2);
  });
});

describe('useOpenSets', () => {
  it('starts on the reserved criterion and opens or toggles the others', () => {
    const { result } = renderHook(() => useOpenSets());
    expect(result.current.openSets).toEqual(['subs']);
    expect(result.current.seedersOpen).toBe(false);

    act(() => result.current.toggleSet('audio'));
    expect(result.current.openSets).toEqual(['subs', 'audio']);
    act(() => result.current.openSet('audio'));
    expect(result.current.openSets).toEqual(['subs', 'audio']);
    act(() => result.current.toggleSet('audio'));
    expect(result.current.openSets).toEqual(['subs']);
    act(() => result.current.toggleSeeders());
    expect(result.current.seedersOpen).toBe(true);
  });
});
