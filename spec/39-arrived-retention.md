# Spec 39 — reter o frame `arrived` até a temporada reler

Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

Tipo: executor, único escritor nesta worktree. TDD. Sem push/merge/deploy.

## Contrato

O operador ainda vê "Iniciando download" por um instante depois de o download terminar. A retenção atual (`useEpisodeTransfers.ts:15-39`) só guarda veredito `moving`/`stalled` (`EVIDENCE_KINDS`). Se o último frame antes da linha terminal for `arrived` (percent 100, `leftBytes<=0`) vindo de uma linha ainda `downloading`, o veredito não é retido; quando a linha sai/assenta antes da releitura, o card cai em `downloading` sem transfer e a tag volta para "Iniciando download".

Corrigir retendo o `arrived` como prova terminal até o episódio aparecer com arquivo (`hasFile`) ou a linha ser abandonada (`failed`/`cancelled`) — sem transformar download novo sem amostra em 100.

## Owner paths (escrita permitida)

- `apps/web/src/tv/episode/useEpisodeTransfers.ts`
- `apps/web/src/tv/episode/useEpisodeTransfers.test.ts`
- `apps/web/src/tv/series-screen/useSeriesScreen.stream.test.ts` somente se uma expectativa terminal precisar acompanhar (justificar).

## Ban-list

- Não alterar `statusTag.ts`, `state.ts`, `sampledDownloadStep.ts`, `useEpisodeActions.ts`, CSS, backend, hub ou infra.
- Não afetar o arredondamento 99% nem o texto "Iniciando download" para download novo sem amostra.
- Sem skip/timer falso; sem commit/push/merge.

## Critério de aceite (TDD)

1. **RED:** teste reproduz a sequência real: `moving 99` → linha `downloading` com amostra `leftBytes=0` (veredito `arrived 100`) → linha terminal/removida antes da releitura; contra o código atual o card/tag regride para "Iniciando download" (ou `downloadPercent` nulo), falha medida.
2. DURANTE: retém `arrived 100` e pinta `baixando 100%` com anel até a releitura; asserção negativa de "Iniciando download" e de `preparing`.
3. DEPOIS: releitura com `hasFile`/terminal → `settled`/`baixado`, sem percentual/anel; sem dupla retenção.
4. Download novo sem amostra continua `Iniciando download` e não herda `arrived` de linha antiga; `failed`/`cancelled` descartam a retenção.
5. Suíte web completa e `node scripts/gate.sh` com `GATE: PASS`, números reais.
6. `git diff --stat`/`git status --short` com só arquivos autorizados; nenhum commit.

## Formato de saída

Curto: RED com trecho, GREEN, suíte/gate com números, diff stat.
