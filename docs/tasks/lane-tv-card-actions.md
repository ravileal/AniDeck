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
| A2 | Falha: OK grande chama 1 POST/watch e não abre o diálogo; info abre o diálogo | teste de jornada |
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
| A1 | | |
| A2 | | |
| A3 | | |
| A4 | | |
| A5 | | |
| A6 | | |
| A7 | | |
| A8 | | |
