import { describe, expect, it } from 'vitest';
import { actionsFor } from '../../actions';
import type { EpisodeCardState } from '../../state';
import type { EpisodeCardFocus } from '../types';
import {
  MISSING_PLAY_EXCEPTION,
  STATE_ACTION_CONFIG,
} from '../media-item/double-button/stateActionConfig';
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
  playable: true,
  cancelable: true,
  monitored: false,
  monitorError: false,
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

const mustThrowState = (
  state: EpisodeActionState,
  slot: EpisodeActionSlotName,
): InvalidTransitionError => {
  try {
    evaluate(state, slot);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidTransitionError);
    return error as InvalidTransitionError;
  }
  throw new Error(`expected evaluate(${state.state}, ${slot}) to throw`);
};

describe('STATE_ACTION_CONFIG', () => {
  it('é exaustiva: exatamente as 17 chaves do estado único', () => {
    expect(Object.keys(STATE_ACTION_CONFIG).sort()).toEqual([...EPISODE_ACTION_STATES].sort());
    expect(EPISODE_ACTION_STATES).toHaveLength(17);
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

  it('está congelada em profundidade: tabela, entradas, slots e tags', () => {
    expect(Object.isFrozen(STATE_ACTION_CONFIG)).toBe(true);
    for (const name of EPISODE_ACTION_STATES) {
      const entry = STATE_ACTION_CONFIG[name];
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.primary)).toBe(true);
      expect(Object.isFrozen(entry.secondary)).toBe(true);
      if (entry.tag !== null) expect(Object.isFrozen(entry.tag)).toBe(true);
    }
  });

  it('cancel-pending: o secundário é cancel bloqueado em fase pending, como o marcador de remoção', () => {
    expect(STATE_ACTION_CONFIG['cancel-pending'].secondary).toEqual({
      action: 'cancel',
      mode: 'bloqueado',
      phase: 'pending',
    });
  });

  it('downloaded e unanswered não compartilham o mesmo objeto (spec 58: neutral retry, no play)', () => {
    expect(STATE_ACTION_CONFIG.downloaded).not.toBe(STATE_ACTION_CONFIG.unanswered);
    expect(STATE_ACTION_CONFIG.downloaded.primary).not.toBe(STATE_ACTION_CONFIG.unanswered.primary);
    expect(STATE_ACTION_CONFIG.downloaded.primary).toEqual({
      action: 'play',
      mode: 'liberado',
      phase: 'idle',
    });
    expect(STATE_ACTION_CONFIG.unanswered.primary).toEqual({
      action: 'retry',
      mode: 'liberado',
      phase: 'idle',
    });
    expect(STATE_ACTION_CONFIG.downloaded).not.toEqual(STATE_ACTION_CONFIG.unanswered);
    expect(STATE_ACTION_CONFIG.downloaded.tag).toEqual({ text: 'baixado', tone: 'success' });
    expect(STATE_ACTION_CONFIG.unanswered.tag).toEqual({ text: 'não verificado', tone: 'neutral' });
  });
});

describe('evaluate — matriz estado × slot', () => {
  const valid: Array<[EpisodeActionStateName, EpisodeActionSlotName, EpisodeActionDecision]> = [
    ['upcoming', 'secondary', { kind: 'execute', action: 'monitor' }],
    ['missing', 'primary', { kind: 'execute', action: 'play' }],
    ['missing', 'secondary', { kind: 'execute', action: 'download' }],
    ['preparing', 'primary', { kind: 'execute', action: 'play' }],
    ['preparing', 'secondary', { kind: 'arm', action: 'cancel' }],
    ['downloading', 'primary', { kind: 'execute', action: 'play' }],
    ['downloading', 'secondary', { kind: 'arm', action: 'cancel' }],
    ['cancel-confirming', 'secondary', { kind: 'execute', action: 'cancel' }],
    ['downloaded', 'primary', { kind: 'execute', action: 'play' }],
    ['downloaded', 'secondary', { kind: 'arm', action: 'delete' }],
    ['unanswered', 'primary', { kind: 'execute', action: 'retry' }],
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
    ['download-pending', 'primary'], // origem missing não concede play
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
    expect(mustThrow('watch-pending', 'primary').reason).toBe('slot is pending');
  });

  it('slot bloqueado/visual nomeia o modo na reason', () => {
    expect(mustThrow('upcoming', 'primary').reason).toBe('slot is visual');
    expect(mustThrow('cancel-confirming', 'primary').reason).toBe('slot is bloqueado');
    // cancel-pending mudou de liberado/pending para bloqueado/pending: o modo recusa primeiro.
    expect(mustThrow('cancel-pending', 'secondary').reason).toBe('slot is bloqueado');
  });
});

describe('evaluate × actionsFor — condicionamento por dados', () => {
  const derive = (card: EpisodeCardState, focus: EpisodeCardFocus = {}) =>
    deriveActionState({ card, focus, key: 'k1', code: 'S01E01', title: 'Episódio um' });
  /** The verbs evaluate actually lets through on this state, slot by slot. */
  const evaluateable = (state: EpisodeActionState): string[] => {
    const actions: string[] = [];
    for (const slot of ['primary', 'secondary'] as const) {
      try {
        actions.push(evaluate(state, slot).action);
      } catch {
        // refused transition: contributes no verb
      }
    }
    return actions.sort();
  };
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

  it('missing: a exceção de play é declarada em um lugar e pinada nos dois leitores', () => {
    const card: EpisodeCardState = { kind: 'missing' };
    const derived = derive(card);
    // ANTES: actionsFor não concede play sem arquivo; a exceção vive na tabela, não aqui.
    expect(MISSING_PLAY_EXCEPTION).toEqual({ state: 'missing', action: 'play' });
    expect(actionsFor(card)).toEqual(['download']);
    expect(actionsFor(card)).not.toContain('play');
    // DURANTE: o avaliador lê a mesma tabela — OK e clique executam play, sem gate próprio.
    expect(pressable('missing')).toEqual(['download', 'play']);
    expect(pressable('missing')).not.toContain('cancel');
    expect(evaluate(derived, 'primary')).toEqual({ kind: 'execute', action: 'play' });
    expect(evaluateable(derived)).toEqual(['download', 'play']);
    // DEPOIS: o download permanece e a única divergência é a exceção declarada.
    expect(evaluate(derived, 'secondary')).toEqual({ kind: 'execute', action: 'download' });
    const extra = pressable('missing').filter(
      (action) => !actionsFor(card).some((granted) => granted === action),
    );
    expect(extra).toEqual([MISSING_PLAY_EXCEPTION.action]);
  });

  it('preparing: play só passa com playable, igual actionsFor', () => {
    const unplayable: EpisodeCardState = { kind: 'preparing', playable: false };
    expect(evaluateable(derive(unplayable))).toEqual([...actionsFor(unplayable)].sort());
    expect(() => evaluate(derive(unplayable), 'primary')).toThrowError(InvalidTransitionError);
    const playable: EpisodeCardState = { kind: 'preparing', playable: true };
    expect(evaluateable(derive(playable))).toEqual([...actionsFor(playable)].sort());
    expect(evaluate(derive(playable), 'primary')).toEqual({ kind: 'execute', action: 'play' });
  });

  it('downloading: play/cancel só passam com playable/cancelable, igual actionsFor', () => {
    const transfer = { kind: 'moving', percent: 10 } as const;
    const locked: EpisodeCardState = {
      kind: 'downloading',
      percent: 100,
      cancelable: false,
      playable: false,
      transfer: { kind: 'arrived', percent: 100 },
    };
    expect(evaluateable(derive(locked))).toEqual([...actionsFor(locked)].sort());
    const watchable: EpisodeCardState = {
      kind: 'downloading',
      percent: 10,
      cancelable: false,
      playable: true,
      transfer,
    };
    expect(evaluateable(derive(watchable))).toEqual([...actionsFor(watchable)].sort());
    const cancelableOnly: EpisodeCardState = {
      kind: 'downloading',
      percent: 10,
      cancelable: true,
      playable: false,
      transfer,
    };
    expect(evaluateable(derive(cancelableOnly))).toEqual([...actionsFor(cancelableOnly)].sort());
    const both: EpisodeCardState = {
      kind: 'downloading',
      percent: 10,
      cancelable: true,
      playable: true,
      transfer,
    };
    expect(evaluateable(derive(both))).toEqual([...actionsFor(both)].sort());
  });

  it('cancel-confirming em origem sem cancel recusa o verbo em qualquer origem', () => {
    const origins: Array<{ name: EpisodeCardState['kind']; card: EpisodeCardState }> = [
      { name: 'downloaded', card: { kind: 'downloaded' } },
      { name: 'missing', card: { kind: 'missing' } },
      { name: 'unanswered', card: { kind: 'unanswered' } },
    ];
    for (const { name, card } of origins) {
      const derived = derive(card, { confirming: true });
      // ANTES: o overlay nomeia cancel, mas a origem nunca concedeu cancel.
      expect(derived.state).toBe('cancel-confirming');
      expect(derived.origin).toBe(name);
      expect(actionsFor(card)).not.toContain('cancel');
      // DURANTE: a pressão é recusada com razão explícita, não silenciada.
      const error = mustThrowState(derived, 'secondary');
      expect(error).toBeInstanceOf(InvalidTransitionError);
      expect(error.reason).toBe('not cancelable');
      expect(error.reason).not.toBe('not playable');
      // DEPOIS: nenhum cancel é executado e nenhum verbo novo aparece.
      expect(evaluateable(derived)).not.toContain('cancel');
      expect(evaluateable(derived)).toEqual([]);
    }
  });

  it('download-pending de missing não-playable não concede play (regressão real)', () => {
    const card: EpisodeCardState = { kind: 'missing' };
    const derived = derive(card, { pending: 'queuing', pendingAction: 'download' });
    // ANTES: o overlay é download-pending sobre missing — sem arquivo e sem playable.
    expect(derived.state).toBe('download-pending');
    expect(derived.origin).toBe('missing');
    expect(derived.playable).toBe(false);
    expect(actionsFor(card)).not.toContain('play');
    // DURANTE: o gate consulta a tabela da origem e recusa com razão explícita.
    const error = mustThrowState(derived, 'primary');
    expect(error).toBeInstanceOf(InvalidTransitionError);
    expect(error.reason).toBe('not playable');
    expect(error.reason).not.toBe('not cancelable');
    expect(error.reason).not.toBe('slot is pending');
    // DEPOIS: nenhum verbo novo aparece; a exceção vale só para o missing assentado.
    expect(evaluateable(derived)).toEqual([]);
    expect(evaluateable(derived)).not.toContain('play');
    expect(evaluate(derive(card), 'primary')).toEqual({ kind: 'execute', action: 'play' });
  });

  it('imported sem arquivo: cancel é recusado antes, durante e depois', () => {
    // ANTES: a fase `importing` chega como downloading arrived — sem arquivo e sem cancelamento.
    const card: EpisodeCardState = {
      kind: 'downloading',
      percent: 100,
      cancelable: false,
      playable: false,
      transfer: { kind: 'arrived', percent: 100 },
    };
    const derived = derive(card);
    expect(derived.state).toBe('downloading');
    expect(derived.cancelable).toBe(false);
    expect(derived.playable).toBe(false);
    expect(actionsFor(card)).not.toContain('cancel');
    // DURANTE: a pressão no secundário é recusada com a razão da tabela, não com a do play.
    const error = mustThrowState(derived, 'secondary');
    expect(error).toBeInstanceOf(InvalidTransitionError);
    expect(error.reason).toBe('not cancelable');
    expect(error.reason).not.toBe('not playable');
    // DEPOIS: nenhum dos dois verbos é concedido e o estado permanece o mesmo.
    expect(evaluateable(derived)).toEqual([]);
    expect(actionsFor(card)).toEqual([]);
    expect(derived.state).toBe('downloading');
  });

  it('o gate nomeia a razão: not playable / not cancelable', () => {
    const reasonOf = (state: EpisodeActionState, slot: EpisodeActionSlotName): string => {
      try {
        evaluate(state, slot);
      } catch (error) {
        expect(error).toBeInstanceOf(InvalidTransitionError);
        return (error as InvalidTransitionError).reason;
      }
      throw new Error('expected evaluate to throw');
    };
    const preparing = derive({ kind: 'preparing', playable: false });
    expect(reasonOf(preparing, 'primary')).toBe('not playable');
    const downloading = derive({
      kind: 'downloading',
      percent: 10,
      cancelable: false,
      playable: true,
      transfer: { kind: 'stalled', percent: 10 },
    });
    expect(reasonOf(downloading, 'secondary')).toBe('not cancelable');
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

/**
 * S8.1 — a recusa de playback com arquivo é a única falha que tem um arquivo real para remover. A
 * lixeira é o mesmo verbo de duas pressões do card baixado, lido pela mesma tabela `allows`; a falha
 * de fila sem arquivo continua com info + retry. ANTES / DURANTE / DEPOIS da pressão de delete, com
 * asserção positiva e negativa em cada ponto.
 */
describe('failed com arquivo — a lixeira pela mesma tabela de permissão (S8.1)', () => {
  const refusedFile: EpisodeCardState = {
    kind: 'failed',
    reason: 'player_refused',
    retryable: false,
    hasFile: true,
  };
  const filelessFailure: EpisodeCardState = {
    kind: 'failed',
    reason: 'download_failed',
    retryable: true,
    hasFile: false,
  };
  const deriveOf = (card: EpisodeCardState, focus: EpisodeCardFocus = {}) =>
    deriveActionState({ card, focus, key: 'k1', code: 'S01E01', title: 'Episódio um' });
  /** Os verbos que o avaliador realmente deixa passar, um slot por vez. */
  const evaluateable = (state: EpisodeActionState): string[] => {
    const actions: string[] = [];
    for (const slot of ['primary', 'secondary'] as const) {
      try {
        actions.push(evaluate(state, slot).action);
      } catch {
        // transição recusada: não contribui com verbo
      }
    }
    return actions.sort();
  };

  it('ANTES: o card com arquivo deriva failed-with-file e o secundário arma a exclusão', () => {
    const derived = deriveOf(refusedFile);
    expect(derived.state).toBe('failed-with-file');
    expect(derived.hasFile).toBe(true);
    expect(derived.origin).toBe('failed');
    expect(STATE_ACTION_CONFIG['failed-with-file'].secondary).toEqual({
      action: 'delete',
      mode: 'liberado',
      phase: 'idle',
    });
    expect(evaluate(derived, 'secondary')).toEqual({ kind: 'arm', action: 'delete' });
    expect(evaluate(derived, 'primary')).toEqual({ kind: 'execute', action: 'retry' });
    // Lado negativo: nunca download, e a lixeira aparece só porque o arquivo existe.
    expect(actionsFor(refusedFile)).toContain('delete');
    expect(actionsFor(refusedFile)).not.toContain('download');
    expect(evaluateable(derived)).not.toContain('download');
  });

  it('DURANTE: o segundo clique executa a exclusão armada, uma vez', () => {
    const derived = deriveOf(refusedFile, { armed: true, subfocus: 'delete' });
    expect(derived.state).toBe('failed-delete-armed');
    expect(STATE_ACTION_CONFIG['failed-delete-armed'].secondary.phase).toBe('armed');
    expect(evaluate(derived, 'secondary')).toEqual({ kind: 'execute', action: 'delete' });
    expect(evaluate(derived, 'secondary').kind).not.toBe('arm');
  });

  it('DEPOIS: um failed sem arquivo segue com info/retry e recusa a lixeira pelo allows', () => {
    const derived = deriveOf(filelessFailure);
    expect(derived.state).toBe('failed');
    expect(derived.hasFile).toBe(false);
    expect(actionsFor(filelessFailure)).not.toContain('delete');
    expect(evaluate(derived, 'secondary')).toEqual({ kind: 'execute', action: 'info' });
    expect(evaluateable(derived)).toEqual(['info', 'retry']);
    expect(evaluateable(derived)).not.toContain('delete');
    // Um focus armado não inventa uma lixeira onde não há arquivo.
    expect(deriveOf(filelessFailure, { armed: true }).state).toBe('failed');
    expect(actionsFor(filelessFailure)).not.toContain('delete');
  });
});
