Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 51 — Cancelar um episódio dentro de um item multi-episódio de pack

## Problema (medido em produção, 2026-12-14)

Dois watches do mesmo pack (S1E11 às 20:16:09Z e S1E26 às 20:19:37Z) viraram **um** item de fila `[11,26]` pelo extend de grab vivo. Ao cancelar esse item, os dois episódios perderam o download juntos — o operador esperava cancelar só um deles, mantendo o outro baixando. Hoje só existe cancel granular por item (`POST /queue/:id/cancel`); não há como cancelar um episódio dentro do item.

## Contrato da mudança

Novo verbo `POST /api/v1/queue/:id/episodes/:number/cancel` (202, corpo = item atualizado), com semântica:

1. **Guardas:** item inexistente → 404 (padrão atual); estado não ativo (`queued|published|downloading`, espelho do cancel — `importing` incluso fora) → 409 `not_cancellable`; episódio fora de `item.episodes` → 409 `episode_not_in_item`.
2. **Trim primeiro:** persistir `episodes` sem o número via `setEpisodes` (mesmo seam do extend/purge) antes de qualquer efeito no cliente — espelha a filosofia transition-first do cancel.
3. **Reseleção do wanted:** recomputar `files-wanted` como união dos episódios **restantes do item** + irmãos ativos do mesmo hash (`wantedFileIndices` existente sobre a lista viva do torrent); falha → warn-only (item já aparado responde). Item pausado continua pausado.
4. **Limpeza só daquele ep:** unlink de payload (dentro de `DOWNLOADS_PATH`) e de biblioteca quando houver `episode_files` row; `removeFile` do episódio (apaga row de arquivo + progresso); purge no player do índice daquele ep (`purgeTorrentIndex` existente, resolvido pela lista do torrent — irresolúvel → skip com warn; recusa → pending persistido, nunca lança). Nenhum arquivo/row de outro episódio é tocado.
5. **Item vazio:** se o trim esvazia `episodes`, delegar ao `cancel(id)` atual **uma única vez** (transição, remoção entry-only da S70/spec 50, stamp e removal do item) — sem dupla transição nem duplo remove.

UI: na ação de cancelar download de um episódio (`useEpisodeActions`/fatias web equivalentes), quando o download que cobre o ep tem **mais de um** episódio, chamar o verbo novo com o número do ep; item de episódio único e tela de fila seguem no cancel atual. Para isso o DTO de download do episódio pode ganhar a lista `episodes` do item (enricher já carrega a row).

## Owner paths (só estes)

- `apps/api/src/queue/queue.lifecycle.ts` (método novo + reuso de `removeTorrent`/`reselectForSiblings`/`activeSiblings`)
- `apps/api/src/queue/queue.controller.ts`, `queue.service.ts` (exposição da rota)
- `apps/api/src/queue/queue.cancel.removal.ts` (escopo por episódio quando necessário)
- `apps/api/src/progress/episode-list.enricher.ts` (+ DTO se o `episodes` do item for exposto)
- `apps/web/src/api/client/queueApi.ts`, `apps/web/src/api/tv/calls.ts`, hooks de ação de episódio da TV/web tocados
- Specs correspondentes em `apps/api/src/queue/`, `series/`, `progress/` e `apps/web/src/`

## Ban-list (não tocar)

- Semântica do cancel de item inteiro (S70/spec 48/50) além da delegação do item vazio
- `queue.events.ts` (import assíncrono), importer, executor/liveplay (só consome o purge endpoint já deployado)
- `packages/**`, `pause()`/`resume()`

## Critério de aceite (antes/durante/depois, asserção dupla)

- **E1 trim multi-ep:** item `[11,26]` downloading (mais irmão ativo `[1]` no mesmo hash, fixture) → cancel-ep 11 → DEPOIS: item vivo com `[26]`, `selectFiles` com exatamente os índices dos eps. **1 e 26**, payload+biblioteca do 11 fora, payload do 26 e do 1 intactos (inode/bytes), progress do 11 ausente, purge `(hash, idx11)` 1×.
- **E2 esvazia:** item `[26]` (ou segundo cancel-eps sucessivo) → cai no cancel total: transição única `cancelled`, `removeTorrent(hash,false)` 1×, stamp, remoção dos arquivos do item.
- **E3 guardas:** ep fora do item → 409 `episode_not_in_item` sem tocar disco/torrent; item terminal/importing → 409 `not_cancellable`; id inexistente → 404.
- **E4 falha de seleção:** `listFiles`/`selectFiles` lançando no trim → resposta continua sendo o item aparado (sem throw), warn logado, nenhum unlink de outro ep.
- **E5 UI:** hook de ação chama o verbo por-episódio quando o item tem >1 ep e o cancel inteiro quando só o ep pedido está no item (pinned em teste do hook).
- **E6 regressão:** suítes de cancel/queue/removal existentes verdes sem afrouxar asserção; suíte api completa verde ao final pelo gestor.

## Prova exigida no retorno

RED nos casos E1/E2 contra o código atual (verbo ausente → 404, ou trim inexistente), GREEN depois; contagens exatas das specs focadas e da suíte; declaração de qualquer desvio (ex.: como o índice do purge foi resolvido quando não há file row).
