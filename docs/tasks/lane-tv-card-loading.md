Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Lane — TV card: play loading on download, cancel blocking

Branch: `lane/tv-card-loading` (worktree `~/projects/.worktrees/anime-tracker-tv-card-loading`).
Base: `main` (9815c54).

## Problema

No card da TV, ao dar play num EP não baixado, o loading fica só no círculo central; o dono quer
o círculo de loading também na borda do **botão de download**. Durante o download e o processamento
do player, o botão de play (círculo central) só deve girar quando estivermos com um processamento
que seja referente ao player.

Além disso, o cancelamento de download precisa ser revisado: o download deve cancelar de verdade ao
clicar em cancelar e o card deve bloquear assim que entrarmos em cancelar (loading, como no delete).

## Contrato

1. **Play de EP não baixado:** o `DownloadCorner` mostra o anel de loading indeterminado
   (`data-download-busy="true"` + `.tv-series-download-ring`) enquanto a espera é de play ou de
   download (`queuing`/`waiting`). O círculo central (play) mostra `data-play-busy="true"` só quando
   `pendingAction === 'watch'`.
2. **Início do progresso:** assim que chega o primeiro sample, o corner de download passa do anel
   indeterminado para o aro determinado no percentual (`data-download-progress`,
   `--download-progress`), sem texto.
3. **Durante download/processamento:** o círculo central não gira por causa do download; só gira por
   processamento do player (pending action watch). O download corner carrega o progresso/busy conforme
   o estado.
4. **Cancelar:** first OK arma (pergunta, sem legenda), second OK chama `POST /queue/:id/cancel`. O
   corner de cancelar mostra `data-cancel-busy` + anel até o sinal; o botão fica focável e um
   segundo OK não dispara outro cancel. O card raiz bloqueia a ativação de play enquanto o cancel
   está em voo (`aria-disabled`, `data-card-cancel-busy`, CSS `pointer-events: none`).
5. **Garantia de cancelamento:** provar que o `POST /queue/:id/cancel` é chamado e a linha vira
   `cancelled`/`missing`; se falhar, o card desbloqueia e mostra erro.
6. **Flake:** estabilizar o teste do cancelamento com espera da request antes da UI, timeouts
   compatíveis com CI.
7. Não implementar a tag de status (lane `tv-watched-minutes` não toca nela) nem mexer no backend.

## Owner paths

- `apps/web/src/tv/episode/episode-card/still/StillCard.tsx`
- `apps/web/src/tv/episode/episode-card/still/buttons.tsx`
- `apps/web/src/tv/episode/episode-card/still/orb.tsx`
- `apps/web/src/tv/episode/episode-card/still/info.tsx`
- `apps/web/src/tv/episode/episode-card/still/glyphs.tsx`
- `apps/web/src/tv/episode/episode-card/types.ts`
- `apps/web/src/tv/episode/actions.ts`, `display.ts` (só o necessário para o verbo)
- `apps/web/src/tv/episode/useRowSubfocus.ts`, `series-screen/useSeriesActivate.ts`,
  `series-screen/useEpisodeActions.ts`, `series-screen/useSeriesRing.ts`
- `apps/web/src/tv/tvSeries.css`
- `apps/web/src/tv/episode/EpisodeCard.test.tsx`, `episodeFlow.test.tsx`,
  `TvSeriesPage.test.tsx`, `useEpisodeActions.test.ts`
- `docs/tasks/lane-tv-card-loading.md`, `TODO.md`

## Ban-list

- Não implementar badge de status; não tocar em `display.ts` além do que for necessário para o verbo.
- Não tocar em API/DB, player, deploy, `tv.css`.
- Não usar `disabled` no cancelar durante a espera.
- Não re-gravar baselines/grafos nesta lane.

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | Play de EP não baixado: download corner com anel indeterminado, orb com play-busy | componente + transição antes/durante/depois |
| A2 | Início do progresso: corner passa de indeterminado para aro determinado no % | transição + teste de estado |
| A3 | Durante download/processamento: orb só gira em processamento do player, não por download | teste de estado + jornada |
| A4 | Cancelar: loading no corner até o sinal, card bloqueado, sem segundo POST | transição com fetch segurado |
| A5 | Cancelamento real: POST /queue/:id/cancel e linha vira cancelled/missing | jornada |
| A6 | Flake: 5 execuções verdes | log |
| A7 | Acessibilidade: papéis/nomes/foco dos controles | teste de a11y |
| A8 | `prefers-reduced-motion` dos anéis | contrato CSS |
| A9 | `node scripts/gate.sh` → `GATE: PASS` | saída no Resultado |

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
| A9 | | |
