Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 48 — Cancelar um item não derruba o torrent compartilhado do pack

## Problema (medido em produção, 2026-12-13)

Dois itens da fila do Fullmetal dividem o mesmo infoHash de pack (episódios `[1,14]` e `[8,11]`). Cancelar um item chama `removeTorrent(infoHash, deleteLocalData=true)` incondicionalmente (`apps/api/src/queue/queue.lifecycle.ts:82,107-112`): o torrent é apagado do Transmission **com os dados**, matando o download dos irmãos ativos no mesmo hash. Relato do operador: "ao cancelar o download ele acaba cancelando todos em vez de cancelar só 1".

## Contrato da mudança

No `cancel(id)` (`queue.lifecycle.ts`), depois de transicionar a linha para `cancelled`:

1. **Sem irmãos ativos no mesmo infoHash** (nenhum outro item `queued|published|downloading|importing`, incluindo pausado, com o mesmo hash normalizado): comportamento atual intacto — remove torrent + dados e carimba `downloadRemovedAt`.
2. **Com irmãos ativos:** **não** remove o torrent. Em vez disso, recomputa o conjunto `wanted` como a **união dos episódios dos irmãos ativos** e aplica via `TransmissionPort.selectFiles(infoHash, indices)` (client existente, hoje sem chamador de produção), resolvendo índice de arquivo pelo matcher nome→episódio já existente no api (reuso, sem duplicar regra). Falha do `selectFiles` degrada para warn logado — a linha já respondeu `cancelled`, nada lança.
3. Itens sem infohash: comportamento atual (nada a remover no client).

A leitura de irmãos usa a porta de repositório existente; se faltar consulta por hash/estados, adicionar **somente leitura mínima** na porta + repo, com teste. `pause()` não muda nesta frente (resíduo registrado no TODO).

## Owner paths (só estes)

- `apps/api/src/queue/queue.lifecycle.ts`
- `apps/api/src/queue/transmission.port.ts` / `transmission.client.ts` (só se faltar seam)
- `apps/api/src/db/ports.queue.ts` + repo de leitura de fila (só método de leitura novo, se faltar)
- Specs de lifecycle/cancel existentes ou novas em `apps/api/src/queue/` ou `apps/api/test/queue/`

## Ban-list (não tocar)

- `queue.events.ts` (import assíncrono da S68), importer, `grab.payload.ts`/`download.queued`
- `packages/**` (máquina de estados e matcher de scoring só leitura/reuso)
- `pause()`/`resume()` (mesma classe de problema com hash compartilhado — resíduo fora desta frente)
- Executor/hub/stack (nada fora do repo AniDeck)

## Critério de aceite (antes/durante/depois, asserção dupla)

- **C1 item único:** cancelar o único dono do hash → `removeTorrent` chamado com delete-data e `downloadRemovedAt` carimbado; linha `cancelled`. (Comportamento atual pinado.)
- **C2 irmãos ativos (o bug):** item A `[8,11]` cancelado com item B `[1,14]` em `downloading` no mesmo hash → DEPOIS: A `cancelled`, B **inalterado** (`downloading`), `removeTorrent` **não** chamado, `selectFiles` chamado com exatamente os índices dos arquivos dos eps. 1 e 14 do fixture (negativo: índices dos eps. 8/11 ausentes do wanted).
- **C3 irmãos só terminais:** irmãos em `imported/cancelled/failed` não bloqueiam → remove torrent como no C1.
- **C4 falha da seleção:** C2 com `selectFiles` lançando → resposta continua `cancelled` (sem throw), warn logado, torrent permanece.
- **C5 hash diferente:** irmão ativo com outro hash não interfere → remoção normal (C1).
- **C6 suíte:** focados de queue/lifecycle verdes + `nx test api` verde ao final (gestor roda o gate).

## Prova exigida no retorno

RED no C2 contra o código atual (removeTorrent chamado com irmão ativo) → GREEN após o fix; contagens exatas das specs focadas e da suíte api; lista de arquivos tocados e qualquer desvio (ex.: método novo na porta do repositório).
