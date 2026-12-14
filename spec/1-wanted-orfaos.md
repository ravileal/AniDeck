# Spec 1 — pack: wanted do conjunto ativo, delete sem órfãos (progresso/thumbs incluidos)

Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor (frente 1 de 2 do run `anideck-pack-fluxo`). Proposta; decisão
final do operator. Supersede a entrega 9dc87b1 (semântica da msg 19,
rejeitada nas msgs 21/25 do canal).

Repos e worktrees (um escritor cada):

- AniDeck: `/home/ravi/projects/AniDeck`, worktree
  `/home/ravi/projects/.worktrees/AniDeck-e1`, branch
  `fix/pack-wanted-orphans-e1`, base `develop@d92c41a` (9dc87b1 fica local
  como base parcial reaproveitável).
- media-stack: `/home/ravi/projects/media-stack`, worktree
  `/home/ravi/projects/.worktrees/media-stack-e1`, branch
  `fix/active-set-wanted-e1`, base `fc62f23`.

## Evidência (operator, msg 18; caso f708547e)

- E9 importado certo; re-grab E1 no caminho `already-added` do
  transmission-add logou `selected: 2 of 64` — união com o wanted atual em
  vez de recomputar dos itens ativos do hash.
- Delete do ep deixa progresso persistido (`positionSeconds`/`duration`)
  e thumbs do player.
- Import em torrent já completo é a frente 2 (não tocar).

## Semântica canônica (operator via manager, msgs 21/25)

### Conjunto ativo do hash (dono único: AniDeck)

`wanted(hash, season) = uniao dos episodes das rows ATIVAS do hash NESSA
season — queued|published|downloading|importing (paused incluso, pois o
marcador não muda o estado) — menos episodios deletados`, recalculado no
momento do add/select. O conjunto e (season, episodio): numeros de outra
season no mesmo hash nunca achatam para dentro dele (condicao do manager;
o matcher do executor e por season do evento). Imported/cancelled/failed/
swapped fora.

- AniDeck computa o conjunto (padrão `activeSiblings` de
  `queue.lifecycle.ts`: `list` por estado `LIVE_DOWNLOAD_STATES` + filtro
  por hash normalizado) e publica o conjunto CHEIO:
  - `download.queued`: campo novo opcional `active_episodes` (schema
    aditivo), calculado no publish (grab e retry).
  - `download.files-selected` modo `episodes`: o array passa a ser o
    conjunto ativo cheio (não só os adicionados), com `season`.
- Executor (media-stack) aplica o conjunto publicado como REPLACE:
  `transmission-add` (build_selection, caminho already-added inclusive) e
  `transmission-select-files` (modo episodes) nunca somam ao wanted atual
  do Transmission. Sem fallback added-only: sem conjunto/match, defer
  honesto (exit 3 / log no-file já existentes).
- Fallback de campo ausente (condicao 1): evento antigo sem
  `active_episodes` aplica replace sobre os `episodes` do payload —
  nunca uniao com o wanted atual. Registrado em teste nos dois scripts.
- Scripts NÃO consultam a API no apply: em prod o gate de API está
  desligado (`ANIME_API_URL` vazio, `transmission-add.sh` header) e o
  fail-open do gate reintroduziria união. Nenhuma config tocada.

### Regra da row no extend (AniDeck)

- Pedido disjunto, superset ou overlap parcial com novidade: row SOMA
  (união) — preserva o T19.3 de clicar episódio a episódio.
- Pedido subconjunto próprio do conhecido: row é SUBSTITUÍDA pelo pedido
  (pack de season estreita sobre o pedido).
- Pedido igual ao conhecido: no-op idempotente (sem escrita, sem publish).
- Grab sem `episodes` (season) sobre row viva: segue como hoje (resíduo
  registrado; a regra acima é dos pedidos explícitos).

### Deleção de episódio (AniDeck)

- Tira o número de TODA row que o nomeia: live (apara; aposenta só se o
  torrent sai), aposentada e settled (aparar/deletar como hoje). O
  reselect do cancel exclui o deletado porque as rows irmãs não o nomeiam.
- Progresso: o DELETE já derruba `episode_progress` na transação de
  `removeFile` (teste A1 verde) — o órfão volta pelo re-report do player:
  `EpisodeProgressService.save` só exige episódio existente. Guard: sem
  arquivo e sem download ativo cobrindo o ep, o report é aceito-e-descarta
  (mesma forma do floor de 15s), sem ressuscitar a row. Com arquivo ou
  download ativo, grava como hoje.
- Thumbs: a URL servida (`thumbUrl`) zera quando arquivo e download somem
  (asserção na jornada). O purge físico é do player (liveplay):
  `DELETE /api/local/session` → `forget_local` derruba sessão, metadata e
  `_thumbs`, e remove `{hash}_0{,_thumbs}` do HLS_DIR; o AniDeck invoca via
  `releaseSessions` (best-effort, T52) — prova: o teste de integração do
  delete asserta a chamada e `thumbUrl: null` depois.
  O caminho do delete DEPENDIA do pending em memoria: player fora do ar no
  delete + restart da api perdia o retry e deixava sessao/thumbs do ep
  deletado no player. Esse trecho e do AniDeck e voltou ao escopo:
  pending agora persistido (`player_pending_sessions`, hidratado no
  primeiro release/retry de cada processo, teste de restart). Resta fora:
  o match por string de path na limpeza do `_thumbs` interno do player
  (liveplay; so importa se o player estiver fora do ar E a api reiniciar
  antes do proximo ciclo — com o pending persistido o retry volta a
  acontecer e o `forget_local` roda de novo).

### Preservar sem regredir

Matcher por basename (`fileNamesEpisode`), `season` no extend, import
assíncrono (frente 2), picker, jornada spec23 do media-stack.

## Owner paths / ban-list

- AniDeck: `apps/api/src/queue/{grab.* ,queue.payload.ts,queue.lifecycle.ts,transmission.wanted.ts}`,
  novo helper do conjunto ativo, `progress/episode-progress.service.ts` +
  wiring do seu módulo, `series/series.removal.episode.queue.ts`,
  schemas `download.queued`/`download.files-selected`,
  `docs/contracts.md`, testes correspondentes, esta spec, TODO S71,
  baseline de qualidade.
- media-stack (só na worktree e1): `executor/scripts/transmission-add.sh`,
  `executor/scripts/transmission-select-files.sh`, testes
  `transmission-add.test.sh`, `transmission-add-journey.test.sh` e um
  dedicado de select-files se preciso, header/README do executor se a
  semântica documentada mudar.
- Ban-list: import de torrent completo (frente 2), configs do stack
  (setup/events/nginx), repo liveplay, push/merge/deploy sem ok explícito
  do operator. Commit local convencional por repo, caminhos explícitos.

## Critério de aceite

1. Caso f708547e coberto por teste: E9 importado fora do conjunto,
   re-grab E1 (already-added) → wanted só E1 (`selected: 1 of 64`).
2. Irmãos ativos da mesma season somam: duas rows ativas do mesmo hash+season
   → wanted = união dos eps das duas (outra season fica fora), nos dois
   caminhos (add already-added e select); evento sem `active_episodes`
   aplica replace sobre `episodes`, nunca união.
3. Row: disjunto/superset/overlap soma; subconjunto próprio estreita;
   igual é no-op. Sem fallback added-only em nenhum fallback.
4. Delete tira o número de toda row; reselect do cancel exclui deletado;
   delete limpa progresso (sem ressurreição por re-report) e `thumbUrl`
   do ep; arquivo/rows/progresso dos irmãos intactos.
5. RED antes/GREEN depois para cada sintoma, commitado junto; suítes dos
   dois repos verdes com números medidos; gate do AniDeck PASS.
6. Reviewer separado read-only (lane do manager) com veredito por item.
