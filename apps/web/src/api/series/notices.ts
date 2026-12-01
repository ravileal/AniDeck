import type { ApiError } from '../client';

/**
 * The sentence a failed card action shows (T49), in the api's own vocabulary.
 *
 * The generic "não foi possível baixar" hid the four different situations the measured complaint
 * mixed together. Each of them gets its own title, and `retry` says whether pressing again is
 * worth it: `no_release` means the indexers answered without an approved row (the retry is a fresh
 * search), a blocked hash must not be retried, and a transport/hub failure is transient.
 *
 * T53 extends the table with the reasons the download actions were silently folding together:
 * `already_active` (a download really is in flight for that episode), `indexers_unavailable` and a
 * player that is off the air. The TV reads this same table through `watchStartNotice`, so one
 * reason is never two different sentences on two screens.
 */
export interface EpisodeFailureNotice {
  title: string;
  description: string;
  /** Whether "Procurar de novo" is the honest next step. */
  retry: boolean;
}

/** One row per code the api can answer a download action with. */
const NOTICES: Readonly<Record<string, EpisodeFailureNotice>> = {
  no_release: {
    title: 'Nenhum lançamento aprovado',
    description:
      'Os indexadores não retornaram nenhum release aprovado para este episódio. Procure de novo para atualizar a lista.',
    retry: true,
  },
  already_active: {
    title: 'Este episódio já está baixando',
    description:
      'A fila já tem um download deste episódio. Aguarde ele terminar ou cancele o download atual antes de pedir outro.',
    retry: false,
  },
  not_monitored: {
    title: 'Episódio desmarcado',
    description:
      'O episódio está fora do monitoramento da série. Marque o episódio e tente de novo.',
    retry: false,
  },
  episode_unmonitored: {
    title: 'Episódio desmarcado',
    description:
      'O episódio está fora do monitoramento da série. Marque o episódio e tente de novo.',
    retry: false,
  },
  indexers_unavailable: {
    title: 'Os indexadores não responderam',
    description:
      'A busca por lançamentos falhou: nenhum indexador respondeu. Tente de novo em instantes.',
    retry: true,
  },
  player_disabled: {
    title: 'O player está fora do ar',
    description:
      'O player não está habilitado nesta instalação, então o episódio não pode ser aberto agora.',
    retry: false,
  },
  hub_unavailable: {
    title: 'O hub não respondeu',
    description: 'O download foi registrado, mas o hub não aceitou a publicação. Tente de novo.',
    retry: true,
  },
  not_found: {
    title: 'Episódio não encontrado',
    description: 'A série não tem este episódio no catálogo; recarregue a biblioteca.',
    retry: false,
  },
};

/** The sentence for a status no code table row names. */
const statusNotice = (error: ApiError): EpisodeFailureNotice => {
  if (error.status === 0) {
    // T71: never the transport's own words ("signal is aborted without reason", "Failed to fetch")
    // — those said nothing the viewer could act on, and the abort one was *false* while the api
    // finished the download and playback worked afterwards.
    // `POST …/watch` never reaches this branch for a timeout: that route maps an expired budget to
    // "still preparing" instead of failing (see `watchEpisode`).
    return {
      title: 'Sem conexão com o tracker',
      description: 'A conexão com o tracker não respondeu. Tente de novo em instantes.',
      retry: true,
    };
  }
  if (error.status === 502) {
    return { title: 'O hub não respondeu', description: error.message, retry: true };
  }
  if (error.status === 503) {
    return { title: 'O player está fora do ar', description: error.message, retry: false };
  }
  if (error.status === 409) {
    return { title: 'Download bloqueado', description: error.message, retry: false };
  }
  return { title: 'O download não começou', description: error.message, retry: false };
};

/**
 * The sentence the card paints. `release_blocked` is the one code whose description is the api's
 * own message — it carries the blocklist reason, and printing it is the whole point.
 */
export const episodeFailureNotice = (error: ApiError): EpisodeFailureNotice => {
  if (error.code === 'release_blocked') {
    return { title: 'Release bloqueado', description: error.message, retry: false };
  }
  return NOTICES[error.code] ?? statusNotice(error);
};
