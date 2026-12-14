Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 49 — Delete de episódio purga torrent, payload, thumbs e progresso

## Problema (medido em produção, 2026-12-13/14)

Ao deletar um episódio já importado (Fullmetal S1E1), a UI continuou mostrando a thumb antiga e info de visualização: (a) o torrent do tracker **não é removido** pelo episode-delete — depende do evento `file.removed` no hub (best-effort; com hub fora, nunca sai); (b) as thumbs do **player** nunca são purgadas (não existe purge por índice no liveplay — frente irmã `spec/04` no repo liveplay); (c) o payload em downloads sobrevive ao cancel (cancel só unlinka a cópia da biblioteca); (d) `thumbUrl` não tem cache-bust — a TV guarda o JPEG por até 24h (`Cache-Control: public, max-age=86400` do player). Progresso já é deletado no delete atual; a janela de ressurreição (report tardio com download live cobrindo) é mitigada pelo purge da sessão no item 3.

## Contrato da mudança

1. **Episode-delete com `torrent_action=remove`** (`series.removal.episode.ts`): remover o torrent do tracker **direto** via `TransmissionPort.removeTorrent(infoHash, false)` (deleteLocalData=false — o unlink do payload continua no purge de paths existente), sem depender do evento do hub. Com `keep` (irmãos vivos no pack), nada muda.
2. **Purge no player**: novo método no `PlayerPort` (`purgeTorrentIndex(infoHash, index)`) + client `DELETE /api/torrents/{hash}/{index}/purge` no liveplay (spec 04 irmã). Chamado no episode-delete para o índice do arquivo deletado quando resolvível (match por basename na lista do torrent, mesma regra do thumb); falha vira **pending persistido** reaproveitando o mecanismo de `PlayerSessions` (nunca derruba o delete). Índice irresolúvel → skip com warn.
3. **Cancel unlinka payload**: `queue.cancel.removal.ts` passa a usar o mesmo unlink de cópias do episode-delete (`series.removal.paths.ts`) — library **e** payload atribuídos ao item, só dentro de `DOWNLOADS_PATH`; arquivos de irmãos intocados.
4. **thumbUrl versionada:** o builder (`player/thumb.ts`) aceita `v=`; o enricher injeta `v=<episode_files.id>` nas duas fontes quando a row existe (novo import = novo id = URL nova = TV busca fresca). Sem row, sem `v` (compat).

## Owner paths (só estes)

- `apps/api/src/series/series.removal.episode.ts`, `series.removal.paths.ts` (se faltar seam)
- `apps/api/src/queue/queue.cancel.removal.ts`
- `apps/api/src/player/player.port.ts`, `player.client.ts`, `player.sessions.ts` (pendentes do purge)
- `apps/api/src/player/thumb.ts`, `apps/api/src/progress/episode-list.enricher.ts`
- Specs afetados em `apps/api/src/series/`, `queue/`, `player/`, `progress/` e `apps/api/test/`

## Ban-list (não tocar)

- Cancel shared-torrent da S70 (`queue.lifecycle.ts` semântica de irmãos), importer, `packages/**`
- Endpoint manual de files e payloads de grab
- liveplay (repo separado, frente própria spec 04) — aqui só o client/port

## Critério de aceite (antes/durante/depois, asserção dupla)

- **D1 delete sem irmãos:** DELETE file → library+payload unlinkados, progress row **ausente**, `removeTorrent(hash,false)` chamado 1×, purge do player chamado 1× com `(hash, indexDoEp)`. Negativo: nenhum resíduo (progress/thumbUrl null no enricher pós-delete).
- **D2 delete com irmãos no pack:** `torrent_action=keep` → torrent **não** removido; purge do player só do índice deletado; arquivo do irmão intacto nos dois lados (library+payload).
- **D3 cancel com payload:** cancel unlinka payload do item dentro de `DOWNLOADS_PATH`; payload de irmão intacto; fora do downloads path → não apaga (warn, comportamento atual).
- **D4 player fora do ar:** purge lançando → delete responde sucesso, pending persistido para retry (asserção no store), nenhum throw escapa.
- **D5 cache-bust:** `thumbUrl` carrega `v=<fileId>`; reimport com novo id muda a URL (pinned em teste do enricher/thumb).
- **D6 jornada em processo:** seed episódio importado com progress+download cobrindo → `deleteEpisodeFile` → DEPOIS: arquivo fora dos dois lados, progress null, thumbUrl null, torrent removido (sole) ou mantido (irmãos), purge chamado 1× — tudo no mesmo spec.

## Prova exigida no retorno

RED nos casos D1/D3/D5 contra o código atual, GREEN depois; contagens das specs focadas e da suíte api completa; lista de arquivos e qualquer desvio (ex.: resolução de índice impossível em algum caminho — declarar em vez de improvisar).
