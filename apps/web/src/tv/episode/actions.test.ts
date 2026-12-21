import { describe, expect, it } from 'vitest';
import { actionsFor, allows, EPISODE_CARD_ACTION_LIST, EPISODE_CARD_ACTIONS } from './actions';
import type { EpisodeCardAction } from './actions';
import { EPISODE_CARD_KINDS } from './state';
import type { EpisodeCardState } from './state';

/**
 * The contract of §2.2 as data: every kind declares its actions once, here, and no component is
 * allowed to re-derive them with booleans (that is what produced the rows with no button at all).
 *
 * The states are literal, not derived: this file is about the table, so it must fail if the table
 * changes even when `deriveEpisodeCardState` still reaches the same shapes.
 */

const states: Record<string, EpisodeCardState> = {
  upcoming: { kind: 'upcoming', airDate: null, note: 'Em breve', monitored: false },
  unavailable: { kind: 'unavailable', reason: 'no_release' },
  missing: { kind: 'missing' },
  /** Spec 58: a file whose playback is not proven ready — retry verification + delete, no play. */
  unanswered: { kind: 'unanswered' },
  preparing: { kind: 'preparing', playable: false },
  'preparing with a note': { kind: 'preparing', note: 'Preparando o player…', playable: false },
  'preparing, watchable while it lands': { kind: 'preparing', playable: true },
  downloading: {
    kind: 'downloading',
    percent: 42,
    cancelable: true,
    playable: true,
    transfer: { kind: 'moving', percent: 42 },
  },
  'downloading without a cancel': {
    kind: 'downloading',
    percent: 100,
    cancelable: false,
    playable: true,
    transfer: { kind: 'arrived', percent: 100 },
  },
  'downloading, nothing to watch': {
    kind: 'downloading',
    percent: 42,
    cancelable: true,
    playable: false,
    transfer: { kind: 'moving', percent: 42 },
  },
  downloaded: { kind: 'downloaded' },
  'removing, notice up': { kind: 'removing', undoOpen: true, busy: false },
  'removing, busy': { kind: 'removing', undoOpen: false, busy: true },
  'failed, retryable': { kind: 'failed', reason: 'player_unavailable', retryable: true },
  'failed, not retryable': { kind: 'failed', reason: 'player_refused', retryable: false },
  /** S8.1: the file the player refused is a real file, and the trash is its escape hatch. */
  'failed with a file': {
    kind: 'failed',
    reason: 'player_refused',
    retryable: false,
    hasFile: true,
  },
  'failed without a file': {
    kind: 'failed',
    reason: 'download_failed',
    retryable: true,
    hasFile: false,
  },
};

const actionsOf = (name: string): readonly EpisodeCardAction[] => {
  const state = states[name];
  if (state === undefined) throw new Error(`no such sample state: ${name}`);
  return actionsFor(state);
};

describe('the table', () => {
  it('declares one rule per kind, and no rule without a kind', () => {
    expect(Object.keys(EPISODE_CARD_ACTIONS).sort()).toEqual([...EPISODE_CARD_KINDS].sort());
  });

  it('is frozen data, so a screen cannot add an action to a kind at runtime', () => {
    expect(Object.isFrozen(EPISODE_CARD_ACTIONS)).toBe(true);
  });

  it('only ever answers with actions it declares', () => {
    for (const state of Object.values(states)) {
      for (const action of actionsFor(state)) {
        expect(EPISODE_CARD_ACTION_LIST).toContain(action);
      }
    }
  });

  it.each([
    ['upcoming', ['monitor']],
    ['unanswered', ['retry', 'delete']],
    ['unavailable', []],
    ['missing', ['download']],
    ['preparing', ['cancel']],
    ['preparing with a note', ['cancel']],
    ['preparing, watchable while it lands', ['play', 'cancel']],
    ['downloading', ['play', 'cancel']],
    ['downloading without a cancel', ['play']],
    ['downloading, nothing to watch', ['cancel']],
    ['downloaded', ['play', 'delete']],
    ['removing, notice up', []],
    ['removing, busy', []],
    ['failed, retryable', ['info', 'retry']],
    ['failed, not retryable', ['info', 'retry']],
    ['failed with a file', ['info', 'retry', 'delete']],
    ['failed without a file', ['info', 'retry']],
  ])('gives %s exactly %j', (name, expected) => {
    expect(actionsOf(name)).toEqual(expected);
  });
});

describe('the verbs the plan names', () => {
  it('lets missing download, and nothing else', () => {
    expect(allows(states['missing'] as EpisodeCardState, 'download')).toBe(true);
    expect(allows(states['missing'] as EpisodeCardState, 'play')).toBe(false);
    expect(allows(states['missing'] as EpisodeCardState, 'delete')).toBe(false);
    expect(allows(states['missing'] as EpisodeCardState, 'cancel')).toBe(false);
  });

  it('lets downloaded play and delete, and never download again over its own file', () => {
    const state = states['downloaded'] as EpisodeCardState;
    expect(allows(state, 'play')).toBe(true);
    expect(allows(state, 'delete')).toBe(true);
    expect(allows(state, 'download')).toBe(false);
  });

  it('grants nothing while the removal owns the card (T85)', () => {
    expect(actionsFor(states['removing, notice up'] as EpisodeCardState)).toEqual([]);
    expect(allows(states['removing, notice up'] as EpisodeCardState, 'delete')).toBe(false);
    expect(allows(states['removing, busy'] as EpisodeCardState, 'play')).toBe(false);
    expect(actionsFor(states['removing, busy'] as EpisodeCardState)).toEqual([]);
  });

  it('lets a download be cancelled only while it can be', () => {
    expect(allows(states['downloading'] as EpisodeCardState, 'cancel')).toBe(true);
    expect(allows(states['downloading without a cancel'] as EpisodeCardState, 'cancel')).toBe(
      false,
    );
    expect(allows(states['downloading without a cancel'] as EpisodeCardState, 'play')).toBe(true);
  });

  it('never offers a download on a failure — the whole grammar is retry on the card and info on the corner', () => {
    expect(allows(states['failed, retryable'] as EpisodeCardState, 'download')).toBe(false);
    expect(allows(states['failed, retryable'] as EpisodeCardState, 'info')).toBe(true);
    expect(allows(states['failed, retryable'] as EpisodeCardState, 'retry')).toBe(true);
    expect(allows(states['failed, not retryable'] as EpisodeCardState, 'download')).toBe(false);
    expect(allows(states['failed, not retryable'] as EpisodeCardState, 'info')).toBe(true);
    expect(allows(states['failed, not retryable'] as EpisodeCardState, 'retry')).toBe(true);
    // The failure is exactly two controls: the card's retry and the info corner. No trash even for
    // the file that is on disk — the viewer is being told why it does not open, not asked to delete.
    expect(allows(states['failed, not retryable'] as EpisodeCardState, 'delete')).toBe(false);
  });

  /**
   * S8.1 — the permission comes from the episode's own file, read through the same table: a refused
   * file can be deleted, a queue failure cannot. Both assertions sides are pinned: the verb that must
   * appear and the verb that must never appear.
   */
  it('lets a refused file be deleted, but never a fileless failure', () => {
    const withFile = states['failed with a file'] as EpisodeCardState;
    expect(allows(withFile, 'delete')).toBe(true);
    expect(allows(withFile, 'info')).toBe(true);
    expect(allows(withFile, 'download')).toBe(false);

    const withoutFile = states['failed without a file'] as EpisodeCardState;
    expect(allows(withoutFile, 'delete')).toBe(false);
    expect(allows(withoutFile, 'retry')).toBe(true);
    expect(allows(withoutFile, 'info')).toBe(true);
    expect(allows(withoutFile, 'download')).toBe(false);
  });

  it('offers the future episode only the monitoring toggle it can flip', () => {
    expect(actionsFor(states['upcoming'] as EpisodeCardState)).toEqual(['monitor']);
    expect(allows(states['upcoming'] as EpisodeCardState, 'play')).toBe(false);
    expect(allows(states['upcoming'] as EpisodeCardState, 'download')).toBe(false);
    expect(allows(states['upcoming'] as EpisodeCardState, 'monitor')).toBe(true);
  });

  it('only shows the play of an in-flight row when the player really serves it', () => {
    expect(allows(states['downloading, nothing to watch'] as EpisodeCardState, 'play')).toBe(false);
    expect(allows(states['preparing'] as EpisodeCardState, 'play')).toBe(false);
    expect(allows(states['preparing, watchable while it lands'] as EpisodeCardState, 'play')).toBe(
      true,
    );
  });

  it('answers allows() from the same set actionsFor() returns, for every kind', () => {
    for (const state of Object.values(states)) {
      const granted = actionsFor(state);
      for (const action of EPISODE_CARD_ACTION_LIST) {
        expect(allows(state, action)).toBe(granted.includes(action));
      }
    }
  });
});
