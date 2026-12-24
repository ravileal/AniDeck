/** Why an episode failed, in the words the failure modal prints (T85; TV's own copy, spec 55). */

const FAILURE_SENTENCES: Readonly<Record<string, string>> = Object.freeze({
  hub_unavailable:
    'O event hub não respondeu: o torrent não chegou ao cliente de download. Tente de novo.',
  info_hash_missing: 'O lançamento escolhido não trouxe o hash do torrent, então nada foi baixado.',
  grab_failed: 'O tracker não conseguiu enviar este episódio para o cliente de download.',
  torrent_swapped:
    'O download foi trocado por outro torrent e o novo não cumpriu a regra de saúde.',
  torrent_missing:
    'O cliente não tem mais este download: ele foi removido por fora e o episódio não vai baixar sozinho.',
  no_healthy_peers:
    'Nenhum par saudável apareceu para este torrent: o download ficou parado e foi encerrado.',
  import_failed: 'O arquivo baixou, mas o importador não o colocou na biblioteca.',
  no_space_left: 'O disco acabou durante o download.',
  permission_denied: 'O tracker não tem permissão para escrever no diretório de download.',
  player_unavailable: 'O player não conseguiu abrir o arquivo que está no disco.',
  player_unreachable: 'O player não respondeu ao pedido de abrir o arquivo.',
  player_refused: 'O player recusou este arquivo.',
  player_not_ready: 'O player ainda estava preparando este arquivo.',
  file_missing: 'O arquivo deste episódio não está mais no disco.',
  no_release: 'Nenhum lançamento foi encontrado para este episódio.',
  release_blocked: 'O lançamento deste episódio está bloqueado por uma regra de qualidade.',
  magnet_unavailable: 'Este episódio não tem link de download.',
  indexers_unavailable: 'Os indexadores não responderam; tente de novo em instantes.',
  download_failed: 'O download deste episódio falhou e o cliente não informou a causa.',
  cancelled_by_user: 'O download foi cancelado.',
  pack_missing_episode: 'O torrent escolhido não tem o arquivo deste episódio.',
  pack_ambiguous_episode: 'O torrent escolhido tem mais de um arquivo para este episódio.',
});

export function failureSentence(reason: string | null | undefined): string {
  const code = typeof reason === 'string' ? reason.trim() : '';
  if (code === '') return 'O servidor não informou o motivo da falha.';
  const known = FAILURE_SENTENCES[code.split(':')[0] ?? ''];
  if (known !== undefined) return known;
  return `O servidor informou “${code}”.`;
}

export function failureCode(reason: string | null | undefined): string | null {
  const code = typeof reason === 'string' ? reason.trim() : '';
  return code === '' ? null : code;
}
