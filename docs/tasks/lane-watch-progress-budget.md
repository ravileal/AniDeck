Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Lane — Watch wait by progress

Branch: `lane/watch-progress-budget` (worktree `~/projects/.worktrees/anime-tracker-watch-progress-budget`).
Base: `feat/episode-refresh`.

## Problema

O “assistir enquanto baixa” desiste após **2 minutos totais**, mesmo com o download avançando. O dono
quer 2 minutos **sem nenhum progresso**: enquanto o torrent move, a espera continua.

## Contrato

1. Guardar o instante do último progresso. Falhar somente quando `agora - últimoProgresso >= 120 s`.
2. Progresso = amostra do cliente com percentual/bytes avançando **ou** mudança de fase
   (`queued → published → downloading → importing`). Cada progresso zera o relógio.
3. Um download que continua movendo pode passar de 2 min sem falhar; travado por 2 min falha com
   uma frase específica (`o download não avançou por 2 minutos` ou equivalente).
4. Fila sem começar conta como sem progresso e falha após 2 min (default do dono).
5. Estados terminais continuam vencendo o relógio: falhou/cancelado/swap/erro de import falham na
   hora, com a razão existente.
6. O timeout de 60 s do player já aberto (`playerLoad`) não muda.

## Owner paths

- `apps/web/src/tv/focus/series/watch.ts`
- `apps/web/src/tv/episode/useWatchWait.ts`
- `apps/web/src/tv/series-screen/useEpisodeActions.ts` (só a cola da espera)
- `apps/web/src/tv/TvSeriesPage.test.tsx` (grupo da espera)
- `docs/tasks/lane-watch-progress-budget.md`, `TODO.md`

## Ban-list

- Não tocar em botões/card, status tags, API, `playerLoad`, deploy.
- Não mudar o formato do snapshot/frame do stream; só ler o que já chega.
- Não reintroduzir timeout total.

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | Progresso contínuo além de 2 min não falha | teste com timer fake e amostras crescentes |
| A2 | 2 min sem progresso falha com a frase nova | teste |
| A3 | Cada progresso reseta o relógio | teste de fronteira |
| A4 | Fila parada 2 min falha | teste |
| A5 | Estado terminal falha antes, com a razão atual | testes existentes verdes |
| A6 | `node scripts/gate.sh` → `GATE: PASS` | saída no Resultado |

## Regressão pinada

A1 falha hoje (o teto total de 120 s derruba o download que avança); A2/A4 falham antes por não
existir o relógio por progresso. Cobrir antes/durante/depois.

## Resultado

Antes (vermelho): `pnpm -s exec nx test web -- TvSeriesPage -t "A1|A2|A3|A4|stall clock"`
→ `5 failed | 10 passed | 136 skipped (151)`. A1 caía no teto total de 120 s com amostras
avançando; A2/A3/A4 falhavam porque a falha ainda dizia `o player não liberou a tempo` e o relógio
nunca reiniciava.

Depois: `pnpm -s exec nx test web -- TvSeriesPage` → `151 passed (151)`; `watchReadiness` →
`12 passed`; `useEpisodeActions` → `9 passed`; `node scripts/gate.sh` → `GATE: PASS` com web
`137 files / 1707 passed`.

O relógio agora conta silêncio desde `progressAt` (`useWatchWait.ts:84`): `noteProgress` reinicia em
mudança de fase/estado ou amostra que avança (`useWatchWait.ts:137`), o timer é rearmado a cada
progresso (`useWatchWait.ts:125`) e `onProgress` alimenta a amostra do cliente (`useWatchWait.ts:208`).
A sentença de silêncio é `WATCH_STALL_MESSAGE` (`watch.ts:44`), devolvida por `watchPollVerdict`
quando `silentForBudget` fecha (`watch.ts:189`) e por `terminalSentence` (`watch.ts:239`).

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS | `TvSeriesPage.test.tsx:2564`: 5 amostras crescentes, 200 s totais, 50 s desde a última; spinner e stream abertos, nenhuma falha. Antes: 5 failed. |
| A2 | PASS | `TvSeriesPage.test.tsx:2596`: 119 999 ms de silêncio ainda espera; +1 ms pinta `o download não avançou por 2 minutos`, `error` presente e stream fechado. |
| A3 | PASS | `TvSeriesPage.test.tsx:2629`: amostra em 90 s reinicia; 209 s totais (119 s desde a amostra) esperam, 210 s falham. `:2665`: mudança `queued → preparing` também reinicia. |
| A4 | PASS | `TvSeriesPage.test.tsx:2665`: linha `queued` sem amostra falha após 2 min; `:2701`: espera sem linha nenhuma falha no mesmo relógio sem request extra. |
| A5 | PASS | `TvSeriesPage.test.tsx:2445` (failed/import_failed/no_peers/cancelled) e `watchReadiness` verdes: terminal vence o relógio com a razão existente. |
| A6 | PASS | `node scripts/gate.sh` → `GATE: PASS`; web `137 files`, `1707 passed (1707)`; qualidade com baseline só das 3 entradas desta lane. |
