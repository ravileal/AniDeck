# Spec 36 — piscar "Iniciando download" após concluir

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. TDD. Sem push, merge, deploy.

## Contrato

Após o download concluir, o card volta por um instante para o estado/texto "Iniciando download" antes de mostrar "baixado". Corrigir para que a transição vá direto de `baixando 99%`/`100%` para `baixado`, sem regredir para `preparing`/`downloading` sem evidência.

Causa provável: na transição terminal a fila deixa de fornecer o veredito, mas a temporada ainda não foi relida; o card cai em `preparing` (`statusTag.ts:35`) ou em `downloading` com `transfer: undetermined` (`statusTag.ts:32`).

## Owner paths (escrita permitida)

- `apps/web/src/tv/episode/useEpisodeTransfers.ts`
- `apps/web/src/tv/episode/state.ts` / `sampledDownloadStep.ts` se a transição de estado exigir
- Testes: `useEpisodeTransfers.test.ts`, `state.test.ts`, `EpisodeCard.test.tsx`, `TvSeriesPage.test.tsx`

## Ban-list

- Não editar `useEpisodeActions.ts`, `useSeriesScreen.ts` (frente do loading gap).
- Não alterar o texto "Iniciando download" nem o arredondamento 99%.
- Não editar CSS, backend, hub, infra.
- Não usar timer/poll novo; não enfraquecer testes.

## Critério de aceite (TDD)

1. **RED:** teste que simula a sequência `downloading com 99%` → snapshot de fila terminal/ausente → episódio ainda sem `hasFile` e antes do reload; contra o código original o card/tag regride para "Iniciando download" — falha medida.
2. DURANTE a transição: manter o último estado útil de download (barra/anel e tag) até a temporada relida ou o arquivo aparecer; asserção negativa de "Iniciando download" e de `preparing` após já ter havido download.
3. DEPOIS: card `downloaded`/`baixado`; progresso e anel desaparecem; sem piscar de volta.
4. Sem efeito em download novo que ainda não teve amostra: `Iniciando download` continua correto antes do início.
5. Sem efeito em cancelamento, erro, `queued` sem download ou segunda leitura; nenhuma importação duplicada.
6. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS`, números reais.
7. `git diff --stat`/`git status --short` com só arquivos autorizados; nenhum commit.

## Formato de saída

Curto: RED com trecho, GREEN, suíte/gate com números, diff stat.
