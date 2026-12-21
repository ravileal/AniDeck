import { describe, expect, it, vi } from 'vitest';
import type { TransferVerdict } from '../../../../api/transfer';
import { actionsFor } from '../../actions';
import { INICIANDO_DOWNLOAD_COPY } from '../../statusTag';
import type { EpisodeDisplay } from '../../display';
import type { EpisodeCardState } from '../../state';
import { orbLabel } from '../media-item/info';
import type { EpisodeCardFocus } from '../types';
import { PREPARING_PLAYER_COPY } from './copy';
import { InvalidTransitionError } from './evaluator';
import { EpisodeActionService, episodeActionService } from './facade';
import { deriveActionState } from './state';
import type { EpisodeActionState } from './state';

const downloading: EpisodeCardState = {
  kind: 'downloading',
  percent: 42,
  cancelable: true,
  playable: true,
  transfer: { kind: 'moving', percent: 42 },
};

const derive = (card: EpisodeCardState, focus: EpisodeCardFocus = {}) =>
  deriveActionState({
    card,
    focus,
    key: 'k1',
    code: 'S01E01',
    title: 'Episódio um',
    seriesTitle: 'Série X',
  });

const handState = (overrides: Partial<EpisodeActionState>): EpisodeActionState => ({
  state: 'downloaded',
  key: 'k1',
  code: 'S01E01',
  title: 'Episódio um',
  percent: null,
  playable: true,
  cancelable: false,
  monitored: false,
  monitorError: false,
  ...overrides,
});

describe('getCardConfig — labels, rings e data-*', () => {
  const service = new EpisodeActionService();

  it('spec 58 M-1: failed-with-file tags file_missing/no_file by reason, never player indisponível', () => {
    for (const reason of ['file_missing', 'no_file']) {
      const card = { kind: 'failed', reason, retryable: false, hasFile: true } as const;
      expect(service.getCardConfig(derive(card)).tag).toEqual({
        text: 'arquivo ausente',
        tone: 'danger',
      });
      const armed = service.getCardConfig(derive(card, { armed: true }));
      expect(armed.tag).toEqual({ text: 'arquivo ausente', tone: 'danger' });
      expect(armed.tag?.text).not.toBe('player indisponível');
    }
    const unavailable = service.getCardConfig(
      derive({ kind: 'failed', reason: 'player_unavailable', retryable: false, hasFile: true }),
    );
    expect(unavailable.tag).toEqual({ text: 'player indisponível', tone: 'danger' });
  });

  it('downloading com amostra: play e cancel interpolados, ring de progresso, tag baixando N%', () => {
    const config = service.getCardConfig(derive(downloading));
    expect(config.primary.label).toBe('Assistir enquanto baixa Episódio um · 42%');
    expect(config.secondary).toMatchObject({
      action: 'cancel',
      mode: 'liberado',
      phase: 'idle',
      label: 'Cancelar o download de S01E01 · 42%',
      ring: { kind: 'progress', percent: 42, className: 'tv-series-cancel-progress' },
      className: 'tv-series-cancel',
    });
    expect(config.secondary.data).toMatchObject({
      'data-cancel-id': 'k1',
      'data-cancel-confirm': 'false',
      'data-cancel-busy': 'false',
      'data-download-busy': 'false',
      'data-download-progress': '42',
    });
    expect(config.tag).toEqual({ text: 'baixando 42%', tone: 'progress' });
    expect(config.orb).toBe('download');
  });

  it('downloading sem amostra: cancel vira spinner e a tag é Iniciando download', () => {
    const state = derive({
      kind: 'downloading',
      percent: 10,
      cancelable: true,
      playable: false,
      transfer: { kind: 'undetermined', percent: null },
    });
    const config = service.getCardConfig(state);
    expect(config.secondary.ring).toEqual({ kind: 'spinner', className: 'tv-series-cancel-ring' });
    expect(config.secondary.data).toMatchObject({
      'data-download-busy': 'true',
      'data-download-progress': undefined,
    });
    expect(config.secondary.label).toBe('Cancelar o download de S01E01');
    expect(config.tag).toEqual({ text: 'Iniciando download', tone: 'progress' });
    expect(config.tag?.text).not.toBe('processando');
  });

  it('preparing: cancel sem amostra é spinner, tag Iniciando download', () => {
    const config = service.getCardConfig(derive({ kind: 'preparing', playable: false }));
    expect(config.secondary.ring).toEqual({ kind: 'spinner', className: 'tv-series-cancel-ring' });
    expect(config.tag).toEqual({ text: 'Iniciando download', tone: 'progress' });
    expect(config.tag?.text).not.toBe('processando');
  });

  it('cancel confirmando: sem ring, tom danger, play bloqueado', () => {
    const config = service.getCardConfig(
      derive(downloading, { confirming: true, subfocus: 'cancel' }),
    );
    expect(config.secondary.ring).toEqual({ kind: 'none' });
    expect(config.secondary).toMatchObject({
      phase: 'armed',
      label: 'Cancelar o download de S01E01',
    });
    expect(config.secondary.data).toMatchObject({
      'data-tone': 'danger',
      'data-cancel-confirm': 'true',
      'data-cancel-focused': 'true',
      'data-download-busy': 'false',
    });
    expect(config.primary).toMatchObject({ mode: 'bloqueado' });
    expect(config.tag).toEqual({ text: 'cancelando', tone: 'danger' });
  });

  it('cancel pendente: spinner, busy, tag cancelando, bloqueado como a remoção', () => {
    const config = service.getCardConfig(
      derive(downloading, { pending: 'waiting', pendingAction: 'cancel' }),
    );
    expect(config.secondary).toMatchObject({
      action: 'cancel',
      mode: 'bloqueado',
      phase: 'pending',
      blocked: true,
    });
    expect(config.secondary.ring).toEqual({ kind: 'spinner', className: 'tv-series-cancel-ring' });
    expect(config.secondary.ariaBusy).toBe('true');
    expect(config.secondary.data).toMatchObject({
      'data-tone': 'danger',
      'data-cancel-busy': 'true',
      'data-download-busy': 'true',
    });
    expect(config.tag).toEqual({ text: 'cancelando', tone: 'danger' });
  });

  it('download pendente: spinner de download e busy nos data-*', () => {
    const config = service.getCardConfig(
      derive({ kind: 'missing' }, { pending: 'queuing', pendingAction: 'download' }),
    );
    expect(config.secondary).toMatchObject({
      action: 'download',
      phase: 'pending',
      label: 'Baixar S01E01',
      ring: { kind: 'spinner', className: 'tv-series-download-ring' },
    });
    expect(config.secondary.data).toMatchObject({
      'data-download-id': 'k1',
      'data-download-busy': 'true',
      'data-download-focused': 'false',
    });
    expect(config.tag).toEqual({ text: 'Iniciando download', tone: 'progress' });
    expect(config.tag?.text).not.toBe('processando');
  });

  it('delete armado: label de confirmação, sem ring, tone danger', () => {
    const config = service.getCardConfig(
      derive({ kind: 'downloaded' }, { armed: true, subfocus: 'delete' }),
    );
    expect(config.secondary).toMatchObject({
      phase: 'armed',
      label: 'Confirmar a exclusão do arquivo de S01E01 · Episódio um · Série X',
      title: 'Excluir o arquivo de S01E01 · Série X',
      ring: { kind: 'none' },
    });
    expect(config.secondary.data).toMatchObject({
      'data-tone': 'danger',
      'data-delete-id': 'k1',
      'data-delete-armed': 'true',
      'data-delete-focused': 'true',
      'data-delete-busy': 'false',
    });
    expect(config.tag).toEqual({ text: 'baixado', tone: 'success' });
  });

  it('downloaded em idle: label de exclusão sem confirmação', () => {
    const config = service.getCardConfig(derive({ kind: 'downloaded' }));
    expect(config.secondary.label).toBe('Excluir o arquivo de S01E01 · Episódio um · Série X');
    expect(config.secondary.data).toMatchObject({
      'data-tone': 'default',
      'data-delete-armed': 'false',
    });
  });

  it('monitor pendente e upcoming: tag soon segue monitored', () => {
    const on = service.getCardConfig(
      derive(
        { kind: 'upcoming', airDate: '2027-01-01', note: 'Em breve', monitored: true },
        { pending: 'waiting', pendingAction: 'monitor' },
      ),
    );
    expect(on.secondary).toMatchObject({
      action: 'monitor',
      phase: 'pending',
      label: 'Parar de monitorar S01E01',
      ring: { kind: 'spinner', className: 'tv-series-monitor-ring' },
    });
    expect(on.secondary.data).toMatchObject({
      'data-monitor-value': 'on',
      'data-monitor-busy': 'true',
    });
    expect(on.tag).toEqual({ text: 'aguardando lançamento', tone: 'soon' });

    const off = service.getCardConfig(
      derive({ kind: 'upcoming', airDate: '2027-01-01', note: 'Em breve', monitored: false }),
    );
    expect(off.secondary.label).toBe('Monitorar S01E01');
    expect(off.tag).toEqual({ text: 'pronto para agendar', tone: 'soon' });
  });

  it('failed: retry no primário, info no secundário, orb retry', () => {
    const config = service.getCardConfig(
      derive({ kind: 'failed', reason: 'player_unavailable', retryable: false }),
    );
    expect(config.primary).toMatchObject({ action: 'retry', label: 'Tentar de novo S01E01' });
    expect(config.secondary).toMatchObject({ action: 'info', label: 'Por que S01E01 falhou' });
    expect(config.secondary.data).toMatchObject({ 'data-info-id': 'k1' });
    expect(config).toMatchObject({ orb: 'retry', tag: { text: 'falhou', tone: 'danger' } });
  });

  it('removing: secundário é o marcador de remoção, sem ação', () => {
    const config = service.getCardConfig(
      derive({ kind: 'removing', undoOpen: false, busy: true }, { subfocus: 'delete' }),
    );
    expect(config.secondary).toMatchObject({
      action: null,
      phase: 'pending',
      label: 'Excluindo o arquivo de S01E01…',
      ring: { kind: 'spinner', className: 'tv-series-delete-ring' },
      className: 'tv-series-delete',
    });
    expect(config.secondary.data).toMatchObject({
      'data-tone': 'danger',
      'data-delete-busy': 'true',
      'data-delete-armed': 'false',
      'data-delete-focused': 'true',
    });
    expect(config.tag).toEqual({ text: 'removendo', tone: 'danger' });
  });

  it('watch-pending herda tag/orb da origem e o secundário fica visual sem ação', () => {
    const fromDownloaded = service.getCardConfig(
      derive({ kind: 'downloaded' }, { pending: 'waiting', pendingAction: 'watch' }),
    );
    expect(fromDownloaded.primary).toMatchObject({
      phase: 'pending',
      label: PREPARING_PLAYER_COPY,
    });
    // A mesma constante alimenta o orb: uma fonte, dois leitores, nenhuma cópia da frase.
    const display = {
      code: 'S01E01',
      ringPercent: 0,
      orb: { label: 'Assistir', variant: 'play', minutes: 45, partial: false },
    } as unknown as EpisodeDisplay;
    expect(orbLabel({ display, retry: false, playBusy: true, downloading: false })).toBe(
      PREPARING_PLAYER_COPY,
    );
    expect(orbLabel({ display, retry: false, playBusy: false, downloading: false })).toBe(
      'Assistir',
    );
    expect(orbLabel({ display, retry: false, playBusy: false, downloading: false })).not.toBe(
      PREPARING_PLAYER_COPY,
    );
    expect(fromDownloaded.secondary).toMatchObject({ action: null, mode: 'visual', label: null });
    expect(fromDownloaded).toMatchObject({
      orb: 'play',
      tag: { text: 'baixado', tone: 'success' },
    });

    const fromDownloading = service.getCardConfig(
      derive(downloading, { pending: 'waiting', pendingAction: 'watch' }),
    );
    expect(fromDownloading.tag).toEqual({ text: 'baixando 42%', tone: 'progress' });
    expect(fromDownloading.orb).toBe('download');
  });

  it('moving com sample 0% imprime baixando 0% (vocabulário do statusTag)', () => {
    const zero = service.getCardConfig(
      derive({
        kind: 'downloading',
        percent: 0,
        cancelable: true,
        playable: false,
        transfer: { kind: 'moving', percent: 0 },
      }),
    );
    expect(zero.tag).toEqual({ text: 'baixando 0%', tone: 'progress' });
    const unsampled = service.getCardConfig(
      derive({
        kind: 'downloading',
        percent: 0,
        cancelable: true,
        playable: false,
        transfer: { kind: 'moving', percent: null },
      }),
    );
    expect(unsampled.tag).toEqual({ text: 'baixando', tone: 'progress' });
  });

  it('erro de monitor: tone danger e data-monitor-error, como corners.tsx', () => {
    const config = service.getCardConfig(
      derive(
        { kind: 'upcoming', airDate: '2027-01-01', note: 'Em breve', monitored: true },
        { pending: 'error', pendingAction: 'monitor' },
      ),
    );
    expect(config.secondary.data).toMatchObject({
      'data-tone': 'danger',
      'data-monitor-error': 'true',
      'data-monitor-busy': 'false',
    });
    const clean = service.getCardConfig(
      derive({ kind: 'upcoming', airDate: '2027-01-01', note: 'Em breve', monitored: true }),
    );
    expect(clean.secondary.data).toMatchObject({ 'data-tone': 'default' });
    expect(clean.secondary.data['data-monitor-error']).toBeUndefined();
  });

  it('unavailable: slots ausentes, sem labels', () => {
    const config = service.getCardConfig(derive({ kind: 'unavailable', reason: 'no_release' }));
    expect(config.primary).toMatchObject({ action: null, mode: 'ausente', label: null });
    expect(config.secondary).toMatchObject({ action: null, mode: 'ausente', label: null });
    expect(config.tag).toEqual({ text: 'pronto para baixar', tone: 'neutral' });
  });
});

describe('press — valida antes, delega uma vez', () => {
  it('press válido chama o handler da ação uma única vez', () => {
    const service = new EpisodeActionService();
    const play = vi.fn();
    const result = service.press('primary', handState({ state: 'downloaded' }), { play });
    expect(result).toEqual({ ok: true });
    expect(play).toHaveBeenCalledTimes(1);
    expect(service.lastError).toBeNull();
  });

  it('press de braço (idle, verbo de 2 passos) delega ao handler da tela uma vez', () => {
    const service = new EpisodeActionService();
    const cancel = vi.fn();
    const result = service.press('secondary', derive(downloading), { cancel });
    expect(result).toEqual({ ok: true });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('press inválido não chama handler, devolve o erro e guarda lastError', () => {
    const service = new EpisodeActionService();
    const play = vi.fn();
    const result = service.press('primary', handState({ state: 'unavailable' }), { play });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(InvalidTransitionError);
      expect(result.error.state).toBe('unavailable');
      expect(result.error.slot).toBe('primary');
      expect(service.lastError).toBe(result.error);
    }
    expect(play).not.toHaveBeenCalled();
  });

  it('press play em preparing não-playable não chama handler', () => {
    const service = new EpisodeActionService();
    const play = vi.fn();
    const result = service.press('primary', derive({ kind: 'preparing', playable: false }), {
      play,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.reason).toBe('not playable');
    expect(play).not.toHaveBeenCalled();
  });

  it('press cancel/play em downloading travado não chama handler', () => {
    const service = new EpisodeActionService();
    const cancel = vi.fn();
    const play = vi.fn();
    const locked = derive({
      kind: 'downloading',
      percent: 100,
      cancelable: false,
      playable: false,
      transfer: { kind: 'arrived', percent: 100 },
    });
    const cancelResult = service.press('secondary', locked, { cancel });
    expect(cancelResult.ok).toBe(false);
    if (!cancelResult.ok) expect(cancelResult.error.reason).toBe('not cancelable');
    const playResult = service.press('primary', locked, { play });
    expect(playResult.ok).toBe(false);
    if (!playResult.ok) expect(playResult.error.reason).toBe('not playable');
    expect(cancel).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  it('preparing playable continua válido e chama o handler', () => {
    const service = new EpisodeActionService();
    const play = vi.fn();
    const result = service.press('primary', derive({ kind: 'preparing', playable: true }), {
      play,
    });
    expect(result).toEqual({ ok: true });
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('press em slot pending não chama o handler de novo', () => {
    const service = new EpisodeActionService();
    const cancel = vi.fn();
    const result = service.press(
      'secondary',
      derive(downloading, { pending: 'waiting', pendingAction: 'cancel' }),
      { cancel },
    );
    expect(result.ok).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
  });

  it('press válido sem handler ligado é sucesso sem chamar ninguém', () => {
    const service = new EpisodeActionService();
    expect(service.press('primary', handState({ state: 'missing' }), {})).toEqual({ ok: true });
    expect(service.lastError).toBeNull();
  });

  it('missing: a mesma exceção de play vale para o OK e para o clique', () => {
    const service = new EpisodeActionService();
    const play = vi.fn();
    // ANTES: actionsFor só concede download; a exceção é a única diferença.
    expect(actionsFor({ kind: 'missing' })).toEqual(['download']);
    expect(actionsFor({ kind: 'missing' })).not.toContain('play');
    // DURANTE: o serviço lê a tabela uma vez — a pressão executa play sem erro.
    const result = service.press('primary', derive({ kind: 'missing' }), { play });
    expect(result).toEqual({ ok: true });
    // DEPOIS: o handler foi chamado uma vez e o serviço não ficou com erro.
    expect(play).toHaveBeenCalledTimes(1);
    expect(service.lastError).toBeNull();
  });

  it('download-pending de missing não-playable não chama play (regressão real)', () => {
    const service = new EpisodeActionService();
    const play = vi.fn();
    const pending = derive({ kind: 'missing' }, { pending: 'queuing', pendingAction: 'download' });
    // ANTES: o overlay pertence a missing, que não concede play sem arquivo.
    expect(pending.state).toBe('download-pending');
    expect(pending.playable).toBe(false);
    expect(actionsFor({ kind: 'missing' })).not.toContain('play');
    // DURANTE: a pressão no still é recusada com razão explícita.
    const result = service.press('primary', pending, { play });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.reason).toBe('not playable');
    // DEPOIS: nenhum handler é chamado e o erro fica registrado no serviço.
    expect(play).not.toHaveBeenCalled();
    expect(service.lastError).not.toBeNull();
  });

  it('a instância compartilhada existe e começa sem erro', () => {
    expect(episodeActionService).toBeInstanceOf(EpisodeActionService);
    expect(episodeActionService.lastError).toBeNull();
  });
});

describe('Iniciando download sempre com o loading no anel do cancel (S37)', () => {
  const service = new EpisodeActionService();

  const card = (verdict: TransferVerdict): EpisodeCardState => ({
    kind: 'downloading',
    percent: verdict.percent ?? 0,
    cancelable: true,
    playable: false,
    transfer: verdict,
  });

  it.each<[string, TransferVerdict]>([
    ['stalled com percent 0', { kind: 'stalled', percent: 0 }],
    ['stalled sem percent', { kind: 'stalled', percent: null }],
    ['absent', { kind: 'absent', percent: null }],
    ['undetermined', { kind: 'undetermined', percent: null }],
  ])('%s: tag de início e spinner no cancel, sem arco', (_label, verdict) => {
    const config = service.getCardConfig(derive(card(verdict)));
    // ANTES: a tag só fala em começo porque não há evidência de bytes.
    expect(config.tag).toEqual({ text: INICIANDO_DOWNLOAD_COPY, tone: 'progress' });
    // DURANTE: o canto do cancel gira, sem percentual nenhum pintado.
    expect(config.secondary.ring).toEqual({ kind: 'spinner', className: 'tv-series-cancel-ring' });
    expect(config.secondary.data['data-download-progress']).toBeUndefined();
    expect(config.secondary.data['data-download-busy']).toBe('true');
    expect(config.secondary.ariaBusy).toBe('true');
    expect(config.secondary.label).toBe('Cancelar o download de S01E01');
    expect(config.secondary.label).not.toContain('%');
    // DEPOIS: nada de arco determinístico escondido no slot.
    expect(config.secondary.ring.kind).not.toBe('progress');
  });

  it.each<[string, TransferVerdict]>([
    ['moving com percent 42', { kind: 'moving', percent: 42 }],
    ['stalled com percent 12', { kind: 'stalled', percent: 12 }],
    ['moving com percent 0', { kind: 'moving', percent: 0 }],
    ['moving com percent 99', { kind: 'moving', percent: 99 }],
    ['arrived com percent 100', { kind: 'arrived', percent: 100 }],
  ])('%s: evidência real mantém o arco no percentual', (_label, verdict) => {
    const percent = verdict.percent;
    const config = service.getCardConfig(derive(card(verdict)));
    expect(config.secondary.ring).toEqual({
      kind: 'progress',
      percent,
      className: 'tv-series-cancel-progress',
    });
    expect(config.secondary.data['data-download-progress']).toBe(String(percent));
    expect(config.secondary.data['data-download-busy']).toBe('false');
    expect(config.secondary.ariaBusy).toBe('false');
    expect(config.tag?.text.startsWith('baixando')).toBe(true);
    expect(config.tag?.text).not.toBe(INICIANDO_DOWNLOAD_COPY);
  });

  it('99% em andamento e 100% só no fim: a tag nunca regride para o começo', () => {
    const at99 = service.getCardConfig(derive(card({ kind: 'moving', percent: 99 })));
    expect(at99.tag).toEqual({ text: 'baixando 99%', tone: 'progress' });
    expect(at99.secondary.ring).toEqual({
      kind: 'progress',
      percent: 99,
      className: 'tv-series-cancel-progress',
    });
    expect(at99.tag?.text).not.toBe(INICIANDO_DOWNLOAD_COPY);

    const at100 = service.getCardConfig(derive(card({ kind: 'arrived', percent: 100 })));
    expect(at100.tag).toEqual({ text: 'baixando 100%', tone: 'progress' });
    expect(at100.secondary.ring).toEqual({
      kind: 'progress',
      percent: 100,
      className: 'tv-series-cancel-progress',
    });
  });

  it('preparing e missing com download pendente: spinner de início preservado', () => {
    const preparing = service.getCardConfig(derive({ kind: 'preparing', playable: false }));
    expect(preparing.secondary.ring).toEqual({
      kind: 'spinner',
      className: 'tv-series-cancel-ring',
    });
    expect(preparing.secondary.data['data-download-progress']).toBeUndefined();
    expect(preparing.tag).toEqual({ text: INICIANDO_DOWNLOAD_COPY, tone: 'progress' });

    const pending = service.getCardConfig(
      derive({ kind: 'missing' }, { pending: 'queuing', pendingAction: 'download' }),
    );
    expect(pending.secondary.ring).toEqual({
      kind: 'spinner',
      className: 'tv-series-download-ring',
    });
    expect(pending.secondary.data['data-download-busy']).toBe('true');
    expect(pending.tag).toEqual({ text: INICIANDO_DOWNLOAD_COPY, tone: 'progress' });
  });
});

describe('the card reads the canonical start copy of statusTag.ts', () => {
  it('for a hand-over, a preparing row and a pending download', () => {
    const service = new EpisodeActionService();
    expect(service.getCardConfig(derive({ kind: 'preparing', playable: false })).tag?.text).toBe(
      INICIANDO_DOWNLOAD_COPY,
    );
    expect(
      service.getCardConfig(
        derive({ kind: 'missing' }, { pending: 'queuing', pendingAction: 'download' }),
      ).tag?.text,
    ).toBe(INICIANDO_DOWNLOAD_COPY);
  });
});
