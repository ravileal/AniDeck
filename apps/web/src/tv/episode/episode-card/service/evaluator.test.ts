import { describe, expect, it } from 'vitest';
import { actionsFor } from '../../actions';
import type { EpisodeCardState } from '../../state';
import { STATE_ACTION_CONFIG } from '../still/double-button/stateActionConfig';
import { evaluate, InvalidTransitionError } from './evaluator';
import type { EpisodeActionDecision, EpisodeActionSlotName } from './evaluator';
import { deriveActionState, EPISODE_ACTION_STATES } from './state';
import type { EpisodeActionState, EpisodeActionStateName } from './state';

const stateOf = (state: EpisodeActionStateName): EpisodeActionState => ({
  state,
  key: 'k1',
  code: 'S01E01',
  title: 'Episódio um',
  percent: null,
  playable: false,
  cancelable: false,
  monitored: false,
});

const mustThrow = (
  state: EpisodeActionStateName,
  slot: EpisodeActionSlotName,
): InvalidTransitionError => {
  try {
    evaluate(stateOf(state), slot);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidTransitionError);
    return error as InvalidTransitionError;
  }
  throw new Error(`expected evaluate(${state}, ${slot}) to throw`);
};

describe('STATE_ACTION_CONFIG', () => {
  it('é exaustiva: exatamente as 15 chaves do estado único', () => {
    expect(Object.keys(STATE_ACTION_CONFIG).sort()).toEqual([...EPISODE_ACTION_STATES].sort());
    expect(EPISODE_ACTION_STATES).toHaveLength(15);
  });

  it('cada entrada declara os dois slots com action/mode/phase, tag e orb', () => {
    for (const name of EPISODE_ACTION_STATES) {
      const entry = STATE_ACTION_CONFIG[name];
      for (const slot of [entry.primary, entry.secondary]) {
        expect(slot).toHaveProperty('action');
        expect(['liberado', 'bloqueado', 'visual', 'ausente']).toContain(slot.mode);
        expect(['idle', 'armed', 'pending']).toContain(slot.phase);
      }
      expect(entry).toHaveProperty('tag');
      expect(typeof entry.orb).toBe('string');
      expect(entry.orb).not.toBe('');
    }
  });

  it('está congelada', () => {
    expect(Object.isFrozen(STATE_ACTION_CONFIG)).toBe(true);
  });
});

describe('evaluate — matriz estado × slot', () => {
  const valid: Array<[EpisodeActionStateName, EpisodeActionSlotName, EpisodeActionDecision]> = [
    ['upcoming', 'secondary', { kind: 'execute', action: 'monitor' }],
    ['missing', 'primary', { kind: 'execute', action: 'play' }],
    ['missing', 'secondary', { kind: 'execute', action: 'download' }],
    ['download-pending', 'primary', { kind: 'execute', action: 'play' }],
    ['preparing', 'primary', { kind: 'execute', action: 'play' }],
    ['preparing', 'secondary', { kind: 'arm', action: 'cancel' }],
    ['downloading', 'primary', { kind: 'execute', action: 'play' }],
    ['downloading', 'secondary', { kind: 'arm', action: 'cancel' }],
    ['cancel-confirming', 'secondary', { kind: 'execute', action: 'cancel' }],
    ['downloaded', 'primary', { kind: 'execute', action: 'play' }],
    ['downloaded', 'secondary', { kind: 'arm', action: 'delete' }],
    ['unanswered', 'primary', { kind: 'execute', action: 'play' }],
    ['unanswered', 'secondary', { kind: 'arm', action: 'delete' }],
    ['delete-armed', 'primary', { kind: 'execute', action: 'play' }],
    ['delete-armed', 'secondary', { kind: 'execute', action: 'delete' }],
    ['failed', 'primary', { kind: 'execute', action: 'retry' }],
    ['failed', 'secondary', { kind: 'execute', action: 'info' }],
  ];

  it.each(valid)('%s/%s válido → %o', (state, slot, expected) => {
    expect(evaluate(stateOf(state), slot)).toEqual(expected);
  });

  const invalid: Array<[EpisodeActionStateName, EpisodeActionSlotName]> = [
    ['upcoming', 'primary'], // visual: pinta, nunca executa
    ['unavailable', 'primary'],
    ['unavailable', 'secondary'],
    ['download-pending', 'secondary'], // pending
    ['cancel-confirming', 'primary'], // bloqueado
    ['cancel-pending', 'primary'],
    ['cancel-pending', 'secondary'],
    ['removing', 'primary'],
    ['removing', 'secondary'], // marcador, nunca válido
    ['monitor-pending', 'primary'],
    ['monitor-pending', 'secondary'],
    ['watch-pending', 'primary'], // pending
    ['watch-pending', 'secondary'], // visual sem ação
  ];

  it.each(invalid)('%s/%s inválido lança InvalidTransitionError com campos', (state, slot) => {
    const error = mustThrow(state, slot);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('InvalidTransitionError');
    expect(error.state).toBe(state);
    expect(error.slot).toBe(slot);
    expect(typeof error.reason).toBe('string');
    expect(error.reason).not.toBe('');
    expect(error.message).toContain(state);
    expect(error.message).toContain(slot);
  });

  it('o secundário de removing nunca é válido, mesmo sendo o marcador', () => {
    const error = mustThrow('removing', 'secondary');
    expect(error.reason).toBe('removal marker');
  });

  it('slot pending nomeia a fase na reason', () => {
    expect(mustThrow('cancel-pending', 'secondary').reason).toBe('slot is pending');
    expect(mustThrow('watch-pending', 'primary').reason).toBe('slot is pending');
  });

  it('slot bloqueado/visual nomeia o modo na reason', () => {
    expect(mustThrow('upcoming', 'primary').reason).toBe('slot is visual');
    expect(mustThrow('cancel-confirming', 'primary').reason).toBe('slot is bloqueado');
  });
});

describe('evaluate × actionsFor — divergências pinadas', () => {
  const pressable = (state: EpisodeActionStateName): string[] => {
    const entry = STATE_ACTION_CONFIG[state];
    return [entry.primary, entry.secondary]
      .filter((slot) => slot.action !== null && slot.mode === 'liberado')
      .map((slot) => slot.action as string)
      .sort();
  };
  const cardState = (state: EpisodeActionStateName): EpisodeCardState => {
    switch (state) {
      case 'downloaded':
      case 'unanswered':
        return { kind: state };
      case 'failed':
        return { kind: 'failed', reason: 'x', retryable: true };
      case 'unavailable':
        return { kind: 'unavailable', reason: 'no_release' };
      default:
        throw new Error(`no card for ${state}`);
    }
  };

  it('estados assentados concordam com actionsFor', () => {
    for (const name of ['downloaded', 'unanswered', 'failed', 'unavailable'] as const) {
      expect(pressable(name)).toEqual([...actionsFor(cardState(name))].sort());
    }
  });

  it('upcoming: o play visual é o orb, não uma permissão nova', () => {
    expect(pressable('upcoming')).toEqual(['monitor']);
    expect(STATE_ACTION_CONFIG.upcoming.primary).toMatchObject({ action: 'play', mode: 'visual' });
  });

  it('missing/preparing/downloading: a tabela nova sempre expõe play (+cancel), actionsFor condiciona', () => {
    // Pinned divergence (spec T1 §3): the fixed table grants play on missing unconditionally,
    // and cancel on downloading even when the queue row is no longer cancelable.
    expect(pressable('missing')).toEqual(['download', 'play']);
    expect(actionsFor({ kind: 'missing' })).toEqual(['download']);
    expect(pressable('preparing')).toEqual(['cancel', 'play']);
    expect(actionsFor({ kind: 'preparing', playable: false })).toEqual(['cancel']);
    expect(pressable('downloading')).toEqual(['cancel', 'play']);
    expect(
      actionsFor({
        kind: 'downloading',
        percent: 100,
        cancelable: false,
        playable: false,
        transfer: { kind: 'arrived', percent: 100 },
      }),
    ).toEqual([]);
  });

  it('removing: nenhum slot é pressionável, como actionsFor', () => {
    expect(pressable('removing')).toEqual([]);
    expect(actionsFor({ kind: 'removing', undoOpen: false, busy: true })).toEqual([]);
  });

  it('a derivação sem focus cai nos estados assentados da tabela', () => {
    const state = deriveActionState({
      card: { kind: 'downloaded' },
      key: 'k1',
      code: 'S01E01',
      title: 'Episódio um',
    });
    expect(evaluate(state, 'secondary')).toEqual({ kind: 'arm', action: 'delete' });
  });
});
