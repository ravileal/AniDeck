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

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | | |
| A2 | | |
| A3 | | |
| A4 | | |
| A5 | | |
| A6 | | |
