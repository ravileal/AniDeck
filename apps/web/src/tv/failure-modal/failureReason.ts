/**
 * Why an episode failed, in the words the failure modal prints (T85).
 *
 * The row's badge says *what* happened (`Falhou`), and the modal says *why*. Two rules keep the
 * sentence honest:
 *
 * 1. **The reason is the api's**, never invented here: the modal is handed the code the api sent
 *    (`download.lastError`, `download.prepareError` or `playback.reason`) and only translates it.
 * 2. **An unmapped code is quoted, not replaced.** A generic "não foi possível" over a reason the
 *    api did send is the defect this table exists to avoid: the viewer would lose the only fact
 *    that could tell them what to do. The raw code travels as `data-failure-code` too, so a log
 *    or a test can read it.
 *
 * Pure: no React, no fetch, no clock.
 */

/** One sentence per code the tracker can put in a failure. */
const FAILURE_SENTENCES: Readonly<Record<string, string>> = Object.freeze({
  // The download never reached anybody.
  hub_unavailable:
    'O event hub não respondeu: o torrent não chegou ao cliente de download. Tente de novo.',
  info_hash_missing: 'O lançamento escolhido não trouxe o hash do torrent, então nada foi baixado.',
  grab_failed: 'O tracker não conseguiu enviar este episódio para o cliente de download.',
  torrent_swapped:
    'O download foi trocado por outro torrent e o novo não cumpriu a regra de saúde.',
  // T-orphan: the row was published, the torrent is not in the client any more.
  torrent_missing:
    'O cliente não tem mais este download: ele foi removido por fora e o episódio não vai baixar sozinho.',
  no_healthy_peers:
    'Nenhum par saudável apareceu para este torrent: o download ficou parado e foi encerrado.',
  // The bytes arrived and the library refused them.
  import_failed: 'O arquivo baixou, mas o importador não o colocou na biblioteca.',
  no_space_left: 'O disco acabou durante o download.',
  permission_denied: 'O tracker não tem permissão para escrever no diretório de download.',
  // The player, on a file that is on disk (T47).
  player_unavailable: 'O player não conseguiu abrir o arquivo que está no disco.',
  player_unreachable: 'O player não respondeu ao pedido de abrir o arquivo.',
  player_refused: 'O player recusou este arquivo.',
  player_not_ready: 'O player ainda estava preparando este arquivo.',
  file_missing: 'O arquivo deste episódio não está mais no disco.',
  // Nobody had anything to hand out.
  no_release: 'Nenhum lançamento foi encontrado para este episódio.',
  release_blocked: 'O lançamento deste episódio está bloqueado por uma regra de qualidade.',
  magnet_unavailable: 'Este episódio não tem link de download.',
  indexers_unavailable: 'Os indexadores não responderam; tente de novo em instantes.',
  download_failed: 'O download deste episódio falhou e o cliente não informou a causa.',
  cancelled_by_user: 'O download foi cancelado.',
});

/**
 * `10` — the sentence for the api's reason; a quoted code when the tracker has no sentence for it;
 * and, when the api sent nothing at all, an explicit "the server did not say", never a guess.
 */
export function failureSentence(reason: string | null | undefined): string {
  const code = typeof reason === 'string' ? reason.trim() : '';
  if (code === '') return 'O servidor não informou o motivo da falha.';
  const known = FAILURE_SENTENCES[code.split(':')[0] ?? ''];
  if (known !== undefined) return known;
  return `O servidor informou “${code}”.`;
}

/** The code itself, for `data-failure-code`; `null` when the api did not send one. */
export function failureCode(reason: string | null | undefined): string | null {
  const code = typeof reason === 'string' ? reason.trim() : '';
  return code === '' ? null : code;
}
