Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 53 — Recomputação do wanted em toda transição terminal de item

## Problema (medido em produção, 2026-12-15)

Grab de E9 importou certo; grabs seguintes (E21/E24/E25/E27, 04:35–04:37Z) estenderam um item único, mas o conjunto `wanted` do torrent ficou divergente dos itens ativos: eps. **23 e 32** marcados sem nenhum item ativo os pedindo (resíduo de grabs anteriores) e o ep. **25** do item ativo **fora** do wanted (nunca vai baixar). Causa: grab/extend publicam o conjunto ativo (replace no executor), mas **transição terminal** (importou, falhou, trocou) não publica recomputação nenhuma — o wanted congela no último snapshot, e um select perdido na corrida de metadados nunca é refeito. Cancel já re-seleciona direto (specs 48/50); os demais terminais, não.

## Contrato da mudança

Helper único no lifecycle/events (reusar `activeEpisodesForHash` + o padrão de publish de `grab.extend.ts`), invocado **depois** de toda transição para estado terminal de um item com infohash — conclusão de importação (`imported`), falha de importação (`failed`) e transições do watchdog (`failed`/`swapped`):

1. Calcular a união dos episódios dos itens **ativos** restantes do mesmo hash (season do item encerrado para o payload).
2. União não-vazia → publicar `download.files-selected` com `episodes` = união completa (replace no executor), chave de idempotência estável por item terminal + união.
3. União vazia → remover só a **entrada** do torrent (`removeTorrent(hash, false)`, espelho do sole-owner da spec 50) e carimbar `downloadRemovedAt` no item encerrado; os arquivos do pack ficam no disco.
4. Publish falhando (hub fora) ou cliente indisponível → warn logado, nenhum throw escapa; o próximo grab recomputa no add (self-heal registrado).

Fora deste escopo (não mexer): cancel (já re-seleciona direto), episode-delete (já deseleciona via `keep` do executor e remove via veredito), e o payload de grab/extend (já publica o conjunto ativo).

## Owner paths (só estes)

- `apps/api/src/queue/queue.events.ts` (hooks pós-transição terminal de importação)
- `apps/api/src/queue/torrent-watchdog.service.ts` (hooks pós-fail/swap)
- `apps/api/src/queue/active-episodes.ts` (reuso ou helper mínimo de recomputação)
- Specs correspondentes em `apps/api/src/queue/` e `apps/api/test/`

## Ban-list (não tocar)

- Semântica do cancel (specs 48/50) e das transições em si (estados/edges do domínio)
- Importer, executor/liveplay (frente irmã no media-stack, spec 25 dele)
- `packages/**`

## Critério de aceite (antes/durante/depois, asserção dupla)

- **W1 import recomputa:** item A (eps `[23]`) importa com irmão B ativo `[21,24,25,27]` no mesmo hash → publica `files-selected` com a união **sem** o 23; antes do fix, nenhuma publicação (RED).
- **W2 último ativo:** importar o último item ativo do hash → `removeTorrent(hash,false)` 1× + stamp, sem publish de conjunto vazio; arquivos do pack permanecem no disco do fixture.
- **W3 terminal do watchdog:** item que vira `failed`/`swapped` pelo vigia dispara a mesma recomputação (payload capturado pinado).
- **W4 hub fora:** publish retornando `eventId: null` → transição terminal intacta, warn logado, nada lança.
- **W5 regressão:** suítes de complete/watchdog/cancel verdes sem afrouxar asserção; ids de encontro: busy.

## Prova exigida no retorno

RED em W1/W3 contra o código atual (nenhuma publicação pós-terminal), GREEN depois; contagens exatas das specs focadas e da suíte api; onde o helper mora e quais sites o chamam.
