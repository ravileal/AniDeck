import { describe, expect, it } from 'vitest';
import type { EpisodeCardState } from '../../state';
import type { EpisodeCardFocus } from '../types';
import { deriveActionState, isWaiting } from './state';
import type { DeriveActionStateInput } from './state';

const upcoming: EpisodeCardState = {
  kind: 'upcoming',
  airDate: '2027-01-01',
  note: 'Em breve',
  monitored: true,
};
const unavailable: EpisodeCardState = { kind: 'unavailable', reason: 'no_release' };
const missing: EpisodeCardState = { kind: 'missing' };
const unanswered: EpisodeCardState = { kind: 'unanswered' };
const preparing: EpisodeCardState = { kind: 'preparing', playable: true };
const downloading: EpisodeCardState = {
  kind: 'downloading',
  percent: 42,
  cancelable: true,
  playable: false,
  transfer: { kind: 'moving', percent: 42 },
};
const downloaded: EpisodeCardState = { kind: 'downloaded' };
const removing: EpisodeCardState = { kind: 'removing', undoOpen: true, busy: false };
const failed: EpisodeCardState = { kind: 'failed', reason: 'player_unavailable', retryable: false };

const derive = (card: EpisodeCardState, focus: EpisodeCardFocus = {}) =>
  deriveActionState({ card, focus, key: 'k1', code: 'S01E01', title: 'Episódio um' });

const withIdentity = (overrides: Partial<DeriveActionStateInput> = {}): DeriveActionStateInput => ({
  card: downloaded,
  key: 'k1',
  code: 'S01E01',
  title: 'Episódio um',
  seriesTitle: 'Série X',
  ...overrides,
});

describe('deriveActionState — kind direto', () => {
  it.each([
    ['upcoming', upcoming],
    ['unavailable', unavailable],
    ['missing', missing],
    ['unanswered', unanswered],
    ['preparing', preparing],
    ['downloading', downloading],
    ['downloaded', downloaded],
  ] as const)('sem focus, %s fica %s', (expected, card) => {
    expect(derive(card).state).toBe(expected);
  });

  it('removing e failed falam por si', () => {
    expect(derive(removing).state).toBe('removing');
    expect(derive(failed).state).toBe('failed');
  });
});

describe('deriveActionState — precedência das sobreposições', () => {
  it('removing vence watch pendente, confirmação e waits', () => {
    const focus: EpisodeCardFocus = {
      confirming: true,
      armed: true,
      pending: 'waiting',
      pendingAction: 'watch',
    };
    expect(derive(removing, focus).state).toBe('removing');
  });

  it('removal ativo no focus vence card stale que voltou para downloaded', () => {
    expect(derive(downloaded, { removing: true }).state).toBe('removing');
  });

  it('failed vence watch pendente', () => {
    expect(derive(failed, { pending: 'queuing', pendingAction: 'watch' }).state).toBe('failed');
  });

  it('watch pendente vence a confirmação de cancelamento', () => {
    const focus: EpisodeCardFocus = {
      confirming: true,
      pending: 'waiting',
      pendingAction: 'watch',
    };
    expect(derive(downloading, focus).state).toBe('watch-pending');
    expect(derive(downloaded, focus).state).toBe('watch-pending');
  });

  it('wait de cancelamento vence confirmação residual', () => {
    const focus: EpisodeCardFocus = {
      confirming: true,
      pending: 'waiting',
      pendingAction: 'cancel',
    };
    expect(derive(downloading, focus).state).toBe('cancel-pending');
  });

  it('cada wait nomeia o seu estado', () => {
    expect(derive(downloading, { pending: 'waiting', pendingAction: 'cancel' }).state).toBe(
      'cancel-pending',
    );
    expect(derive(missing, { pending: 'queuing', pendingAction: 'download' }).state).toBe(
      'download-pending',
    );
    expect(derive(upcoming, { pending: 'waiting', pendingAction: 'monitor' }).state).toBe(
      'monitor-pending',
    );
  });

  it('wait vence o delete armado', () => {
    const focus: EpisodeCardFocus = { armed: true, pending: 'waiting', pendingAction: 'download' };
    expect(derive(downloaded, focus).state).toBe('download-pending');
  });

  it('delete armado é o último overlay antes do kind', () => {
    expect(derive(downloaded, { armed: true }).state).toBe('delete-armed');
    expect(derive(unanswered, { armed: true }).state).toBe('delete-armed');
  });
});

describe('deriveActionState — o que NÃO é pendência', () => {
  it('pending error não vira estado pendente: cai para o kind', () => {
    expect(derive(missing, { pending: 'error', pendingAction: 'download' }).state).toBe('missing');
    expect(derive(downloaded, { pending: 'error', pendingAction: 'watch' }).state).toBe(
      'downloaded',
    );
    expect(derive(downloading, { pending: 'error', pendingAction: 'cancel' }).state).toBe(
      'downloading',
    );
    expect(derive(upcoming, { pending: 'error', pendingAction: 'monitor' }).state).toBe('upcoming');
  });

  it('erro de monitor marca monitorError sem virar monitor-pending', () => {
    const errored = derive(upcoming, { pending: 'error', pendingAction: 'monitor' });
    expect(errored.state).toBe('upcoming');
    expect(errored.monitorError).toBe(true);
    expect(derive(upcoming, { pending: 'waiting', pendingAction: 'monitor' }).monitorError).toBe(
      false,
    );
    expect(derive(upcoming, { pending: 'error', pendingAction: 'download' }).monitorError).toBe(
      false,
    );
    expect(derive(upcoming).monitorError).toBe(false);
  });

  it('pending none/nomeado sem verbo cai para o kind', () => {
    expect(derive(missing, { pending: 'none', pendingAction: 'download' }).state).toBe('missing');
    expect(derive(missing, { pending: 'waiting' }).state).toBe('missing');
    expect(derive(missing, { pending: 'waiting', pendingAction: null }).state).toBe('missing');
  });
});

describe('deriveActionState — dados', () => {
  it('carrega identidade e marcadores de foco', () => {
    const state = deriveActionState(withIdentity({ focus: { subfocus: 'delete' } }));
    expect(state).toMatchObject({
      key: 'k1',
      code: 'S01E01',
      title: 'Episódio um',
      seriesTitle: 'Série X',
      subfocus: 'delete',
      origin: 'downloaded',
    });
  });

  it('omite seriesTitle quando ausente', () => {
    const state = derive(missing);
    expect(state.seriesTitle).toBeUndefined();
    expect('seriesTitle' in state).toBe(false);
  });

  it('downloading carrega percent, transfer, playable e cancelable do kind', () => {
    expect(derive(downloading)).toMatchObject({
      percent: 42,
      transferKind: 'moving',
      transferPercent: 42,
      playable: false,
      cancelable: true,
      monitored: false,
    });
  });

  it('preparing carrega playable e é cancelável; percent é null', () => {
    expect(derive(preparing)).toMatchObject({
      percent: null,
      playable: true,
      cancelable: true,
    });
    expect(derive(preparing).transferKind).toBeUndefined();
  });

  it('upcoming carrega monitored; unavailable e failed carregam reason', () => {
    expect(derive(upcoming)).toMatchObject({ monitored: true, playable: false, percent: null });
    expect(derive(unavailable)).toMatchObject({ reason: 'no_release', playable: false });
    expect(derive(failed)).toMatchObject({ reason: 'player_unavailable', playable: false });
  });

  it('downloaded é playable; unanswered (spec 58) e missing não são', () => {
    expect(derive(downloaded).playable).toBe(true);
    expect(derive(unanswered).playable).toBe(false);
    expect(derive(missing)).toMatchObject({ playable: false, cancelable: false, percent: null });
  });

  it('estados derivados herdam os dados do kind de origem', () => {
    const confirming = derive(downloading, { confirming: true });
    expect(confirming).toMatchObject({
      state: 'cancel-confirming',
      percent: 42,
      transferKind: 'moving',
      origin: 'downloading',
    });
    const watching = derive(downloaded, { pending: 'waiting', pendingAction: 'watch' });
    expect(watching).toMatchObject({
      state: 'watch-pending',
      playable: true,
      origin: 'downloaded',
    });
  });
});

describe('isWaiting — o único predicado de espera', () => {
  it('queuing e waiting são espera; none, error e ausência não são', () => {
    // ANTES: nenhuma pressão em voo.
    expect(isWaiting({})).toBe(false);
    expect(isWaiting({ pending: undefined })).toBe(false);
    expect(isWaiting({ pending: 'none' })).toBe(false);
    expect(isWaiting({ pending: 'none', pendingAction: 'watch' })).toBe(false);
    // DURANTE: as duas fases de espera contam, qualquer que seja o verbo.
    expect(isWaiting({ pending: 'queuing' })).toBe(true);
    expect(isWaiting({ pending: 'waiting' })).toBe(true);
    expect(isWaiting({ pending: 'queuing', pendingAction: 'watch' })).toBe(true);
    expect(isWaiting({ pending: 'waiting', pendingAction: 'download' })).toBe(true);
    // DEPOIS: um erro assentado não é espera, mesmo com a ação antiga ainda no foco.
    expect(isWaiting({ pending: 'error', pendingAction: 'watch' })).toBe(false);
    expect(isWaiting({ pending: 'none', pendingAction: 'download' })).toBe(false);
  });

  it('a derivação usa o mesmo predicado: error/none não viram watch-pending', () => {
    const watch = { pendingAction: 'watch' } as const;
    // ANTES/DURANTE: só queuing e waiting produzem o overlay.
    expect(derive(downloaded, { ...watch, pending: 'queuing' }).state).toBe('watch-pending');
    expect(derive(downloaded, { ...watch, pending: 'waiting' }).state).toBe('watch-pending');
    // DEPOIS: as fases assentadas caem no kind e não pintam a espera.
    expect(derive(downloaded, { ...watch, pending: 'error' }).state).toBe('downloaded');
    expect(derive(downloaded, { ...watch, pending: 'none' }).state).toBe('downloaded');
    expect(derive(downloaded, { ...watch, pending: 'error' }).state).not.toBe('watch-pending');
  });
});
