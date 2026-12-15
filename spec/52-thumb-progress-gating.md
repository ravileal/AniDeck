Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 52 — Thumb e progresso só com fonte viva (enricher gating)

## Problema (medido em produção, 2026-12-14/15)

Episódios do Fullmetal sem arquivo e com download **cancelado** seguiam expondo thumb e progresso na lista: E11 com thumb branca (JPEG 581B gerado sobre arquivo esparso durante o download, cacheado 24h sem versão), E14/E16 com thumb quebrada (404 do player), E1/E14 com selo de minutos assistidos de sessões de teste já órfãs. O enricher emite `thumbUrl` de torrent para qualquer download que cobre o ep (**inclusive cancelado/failed**) desde que o hash esteja na lista do player, e exibe `progress` de row gravada mesmo sem arquivo nem download ativo.

## Contrato da mudança

Em `episode-list.enricher.ts` (leitura):

1. **Fonte torrent:** só emite `thumbUrl` de torrent quando o download que cobre o ep está **ativo** (`queued|published|downloading|importing`, pausado incluso). Cancelado/failed/swapped sem arquivo → sem thumb de torrent.
2. **Progresso exibido:** só quando o ep tem arquivo **ou** download ativo cobre o ep; senão o DTO sai com `progress: null` (a row no banco fica — é o gate de leitura, não purge; watch-while-downloading legítimo continua mostrando progresso).
3. **Cache-bust da fonte torrent:** a URL ganha `v=` estável por ciclo de download (id ou `updatedAt` da row do download quando disponível no DTO/lista já carregada; sem campo disponível, manter sem `v=` e declarar no relatório). Fonte de biblioteca mantém `v=<episode_files.id>` da S71.

Nenhuma row é apagada nesta frente (delete/purge continuam nos fluxos próprios); é só a leitura parar de republicar resíduo.

## Owner paths (só estes)

- `apps/api/src/progress/episode-list.enricher.ts` (+ DTO de download se o campo de versão precisar nascer nele)
- `apps/api/src/player/thumb.ts` (só se o `v=` da fonte torrent exigir parâmetro novo)
- Specs: `apps/api/src/progress/episode-list.enricher.spec.ts` e afins tocados

## Ban-list (não tocar)

- Geração/cache de thumb no player (frente irmã no liveplay, spec 05 dele)
- Delete/cancel/purge (specs 48–51), importer, `packages/**`
- Progresso gravado pelo player em download ativo (comportamento legítimo preservado)

## Critério de aceite (antes/durante/depois, asserção dupla)

- **G1 cancelado some:** ep com download `cancelled`/`failed` e sem arquivo → `thumbUrl: null` e `progress: null` (mesmo com row de progresso no DB e hash presente na lista do player). Antes: ambos presentes.
- **G2 ativo preserva:** ep com download `downloading` sem arquivo → `thumbUrl` de torrent presente **com `v=`** e progresso exibido (resume legítimo do watch-while-downloading).
- **G3 importado preserva:** ep com arquivo → thumb de biblioteca com `v=<fileId>` como hoje (S71), progresso exibido.
- **G4:** suítes focadas + api completa verdes, sem asserção enfraquecida.

## Prova exigida no retorno

RED em G1/G2 contra o enricher atual; contagens exatas; declaração de onde saiu a versão da fonte torrent (ou justificativa se ficou sem `v=`).
