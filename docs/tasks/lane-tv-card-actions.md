Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Lane — TV card actions

Branch: `lane/tv-card-actions` (worktree `~/projects/.worktrees/anime-tracker-tv-card-actions`).
Base: `feat/episode-refresh`.

## Problema

No estado de falha o card ainda mistura info/retry nos lugares errados; o cancelamento precisa de
loading como o delete; e EP futuro não tem como ligar/desligar o monitoramento. Também há um teste
flake do cancelamento que deixa o CI vermelho.

## Contrato

1. **Falha = 2 controles.** O botão grande (círculo/ativação do card) vira **retry** (glifo de retry,
   `POST .../watch` via `retryRow`); o único corner pequeno vira **info** (abre o diálogo). Nada de
   play, nada de lixeira nesse estado. Os outros estados mantêm os verbos que já pintam.
2. **Cancelar com loading.** Ao confirmar o cancelamento, o corner mostra o anel de loading até o
   sinal de cancelado chegar; o botão continua focável; um segundo OK não dispara outro cancel.
3. **Monitoramento de EP futuro.** Para um EP ainda não lançado, pintar **dois ícones distintos**:
   adicionar monitoramento quando `monitored=false` e remover quando `monitored=true`, usando
   `PATCH /api/v1/series/:id/episodes/:season/:number`; estado pendente/erro no próprio controle.
4. **Flake do cancelamento.** Tornar o teste do cancelamento determinístico (esperar a request antes
   de assertar a UI, timeouts compatíveis com CI lento) e provar 5 execuções locais verdes.
5. Não implementar o badge de status (lane tv-status-tags) nem mexer no backend.

## Owner paths

- `apps/web/src/tv/episode/episode-card/still/StillCard.tsx`, `buttons.tsx`, `orb.tsx`, `info.tsx`,
  `glyphs.tsx`, `types.ts`
- `apps/web/src/tv/episode/actions.ts`, `display.ts` (só o necessário para o verbo), `state.ts` (leitura)
- `apps/web/src/tv/episode/useRowSubfocus.ts`, `series-screen/useSeriesActivate.ts`,
  `series-screen/useEpisodeActions.ts`, `series-screen/useSeriesRing.ts`
- `apps/web/src/tv/tvSeries.css` (só os controles desta lane)
- `apps/web/src/tv/episode/EpisodeCard.test.tsx`, `episodeFlow.test.tsx`,
  `TvSeriesPage.test.tsx` (grupos de falha/cancelar/monitoramento)
- `docs/tasks/lane-tv-card-actions.md`, `TODO.md`

## Ban-list

- Não implementar badge/tag de status; não tocar em `display.ts` além do label.
- Não tocar em API/DB, player, deploy, `tv.css`.
- Não remover a lixeira de estados que não são falha (downloaded continua play+delete).
- Não usar `disabled` no cancelar durante a espera.

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | Falha: círculo grande = retry, corner = info, exatamente 2 controles | componente + jornada (clique e teclado) |
| A2 | Falha retryable: OK grande chama 1 POST/watch e não abre o diálogo; falha de arquivo recusado re-lê `/playback` (sem POST); info abre o diálogo | teste de jornada |
| A3 | Cancelar: loading até o sinal, sem segundo POST | transição antes/durante/depois |
| A4 | Flake: 5 execuções locais do teste verdes | log das 5 |
| A5 | EP futuro monitorado/não monitorado: ícones distintos e PATCH 1× | componente + jornada |
| A6 | Acessibilidade: papéis/nomes/foco dos dois controles e do toggle | teste de a11y |
| A7 | `prefers-reduced-motion` dos anéis | contrato CSS |
| A8 | `node scripts/gate.sh` → `GATE: PASS` | saída no Resultado |

## Regressão pinada

A1/A2 falham hoje (o OK grande abre o diálogo e o retry mora no corner); A5 não existe; A4 reproduz
o flake de CI. Cobrir antes/durante/depois.

## Resultado

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS — a falha pinta exatamente 2 controles: o círculo grande é o retry (glifo de seta) e o único corner é o info; `data-playable="false"`, sem play e sem lixeira | `apps/web/src/tv/episode/EpisodeCard.test.tsx:657` e `:683`; jornada `apps/web/src/tv/TvSeriesPage.test.tsx:4762`; `pnpm -s exec nx test web --skip-nx-cache` → `1712 passed (1712)` |
| A2 | PASS — falha retryable: OK/clique no círculo grande mandam 1 `POST …/watch` e não abrem o diálogo, e um segundo OK durante a escrita não manda outro POST; arquivo recusado re-lê `/playback` com 0 POST; `→` + OK no info abre o diálogo com 0 watch | `apps/web/src/tv/TvSeriesPage.test.tsx:4806`, `:4840`, `:4850`, `:4870` |
| A3 | PASS — antes (pergunta), durante (`data-cancel-busy="true"` + anel, botão focável, `data-cancel-focused="true"`, segundo OK sem segundo POST) e depois (sinal, `data-cancel-busy` ausente, “Download cancelado”); 1 requisição no total | `apps/web/src/tv/TvSeriesPage.test.tsx:2177` |
| A4 | PASS — 5 execuções locais verdes do grupo de cancelamento | `for i in 1..5: vitest run src/tv/TvSeriesPage.test.tsx -t "cancelar o download"` → `Tests 5 passed | 148 skipped (153)` nas RUN1–RUN5 |
| A5 | PASS — EP futuro não monitorado mostra o olho com “+”, monitorado mostra o olho cortado; 1 `PATCH …/episodes/4/5 {monitored}` por OK (duplo OK = 1) e o ícone vira após a re-leitura | `apps/web/src/tv/TvSeriesPage.test.tsx:2347`, `:2371`, `:2392`; `apps/web/src/tv/episode/episode-card/still/glyphs.tsx:98` e `:119`; `useEpisodeActions.ts:218` |
| A6 | PASS — nomes acessíveis: card “Tentar de novo S04E01”, info “Por que S04E01 falhou”, toggle “Monitorar/Parar de monitorar S04E05”; `→` move o foco ao corner e Escape devolve ao card | `apps/web/src/tv/episode/EpisodeCard.test.tsx:657` e `:683`; `apps/web/src/tv/TvSeriesPage.test.tsx:4850` e `:2392` |
| A7 | PASS — `prefers-reduced-motion: reduce` desliga os anéis de download, cancelar e monitorar | `apps/web/src/tv/TvSeriesPage.test.tsx:2943`; `apps/web/src/tv/tvSeries.css:748`, `:834`, `:905` |
| A8 | PASS — `node scripts/gate.sh` → `GATE: PASS` (8/10 passos verdes; player-contract e visual pulados por ambiente sem player/`VISUAL=1`) | saída do gate no commit |
