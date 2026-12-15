Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 50 — Cancel/delete de um ep não apaga o pack inteiro

## Problema (medido em produção, 2026-12-14)

Cancelar o item `[1,5]` do pack do Fullmetal (único ativo no hash naquele momento) removeu o torrent **com** `delete-local-data=true` (`queue.lifecycle.ts:135`): a pasta inteira do pack sumiu do disco, inclusive arquivos de episódios já baixados e de grabs futuros. No episode-delete, o veredito `keep/remove` olha só a roster da **própria row** (`series.torrent.ts:71-74`): irmão importado em outra row do mesmo hash é invisível, o veredito sai `remove` e o executor apaga torrent + dados. Expectativa do operador: cancelar/deletar um ep remove **só aquele ep** (arquivo + wanted); o pack fica como cache pra próximos grabs.

## Contrato da mudança

1. **Queue cancel (`queue.lifecycle.ts` removeTorrent):** sem irmãos ativos, remover com `deleteLocalData=false` (só a entrada sai do cliente) e carimbar `downloadRemovedAt` como hoje. Os bytes do item cancelado são liberados pelo unlink de payload que o removal já faz (S71 D3) — em torrent single-file o efeito líquido é o mesmo de antes; em pack, os demais arquivos ficam no disco pra reuso. Com irmãos ativos, nada muda (reselect da S70).
2. **Veredito cross-row (`series.torrent.ts`):** `packTorrentAction` passa a considerar **todas as rows do mesmo infoHash** (não só a row do arquivo deletado): `keep` se qualquer outro episódio nomeado por row do mesmo hash ainda tem arquivo na biblioteca **ou** é nomeado por row ativa (`queued|published|downloading|importing`, pausado incluso). `torrentForEpisode`/`EpisodeTorrent` ganha a união necessária sem quebrar os demais chamadores.
3. **Intenção de apagar dados explícita no evento:** o payload de `file.removed` ganha `torrent_delete_data: boolean` — episode-delete publica `false` (inclusive no `remove`); series-delete publica `true` apenas no último `remove` do hash (limpeza de disco da série inteira preservada). Tipo em `series.events.ts` + schema do tópico em `contracts/hub/topics/` se existir (campo opcional, mínimo 1 preservado nos demais).

## Owner paths (só estes)

- `apps/api/src/queue/queue.lifecycle.ts`
- `apps/api/src/series/series.torrent.ts`, `series.removal.episode.ts`, `series.removal.publish.ts`, `series.events.ts`
- `contracts/hub/topics/file.removed*.schema.json` (se existir)
- Specs tocados em `apps/api/src/queue/`, `series/`, `progress/` e `apps/api/test/`

## Ban-list (não tocar)

- Semântica de irmãos do cancel da S70 além do flag de delete-data; importer e `queue.events.ts`
- `packages/**`, executor/hub (frente irmã no media-stack, spec 24 dele)
- `pause()`/`resume()` (resíduo já registrado)

## Critério de aceite (antes/durante/depois, asserção dupla)

- **K1 cancel sole-owner em pack:** cancelar o único item ativo de um hash cujo torrent tem N arquivos → `removeTorrent(hash, false)` 1×, stamp carimbado; DEPOIS: payload dos eps. do item fora, payload de um ep. **não** item intacto no disco (inode/conteúdo conferido no fixture FS).
- **K2 cancel com irmãos:** comportamento da S70 intacto (sem remove, reselect exato) — suíte existente verde sem afrouxar.
- **K3 delete cross-row:** E1 deletado com E9 importado em row separada do mesmo hash → veredito `keep`, torrent não removido (nem direto nem via payload `torrent_action`), purge do índice do E1 chamado, arquivo do E9 intacto.
- **K4 delete sole:** sem irmãos com arquivo/ativos → `remove` com `torrent_delete_data:false` no payload publicado; file.removed de series-delete (último do hash) com `torrent_delete_data:true`.
- **K5 jornada em processo:** seed pack com dois itens (A ativo, B importado) → cancel A → B intacto (row+arquivos) → delete do ep. de B → veredito `remove` só então, com payload exato pinado.
- **K6:** suíte api completa verde; nenhum caso existente removido/enfraquecido.

## Prova exigida no retorno

RED nos casos K1/K3 contra o código atual (delete-data true / veredito remove cross-row), GREEN depois; contagens exatas das specs focadas e da suíte; declaração de qualquer desvio (ex.: onde o schema do tópico mora).
