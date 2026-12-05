Leia `~/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# Lane — Player progress threshold

Branch: `lane/player-progress` (worktree `~/projects/.worktrees/anime-tracker-player-progress`).
Base: `feat/episode-refresh`.

## Problema

Dar play e sair logo faz o EP aparecer como quase assistido. O dono quer um piso inicial de **10 s de
posição de reprodução** antes de o EP começar a contar como assistido.

## Contrato

1. Relatórios com `position < 10 s` não avançam o progresso nem marcam watched; o EP continua em 0
   (ou no valor anterior, se já havia progresso antes da sessão).
2. A partir de 10 s, o comportamento atual continua: progresso gravado, watched derivado como hoje.
3. Seek para >= 10 s conta (a posição vale, não o tempo de parede).
4. Um EP já assistido não regride; um EP com progresso legítimo anterior não é zerado por uma sessão
   curta.
5. Preferir o guarda no servidor (fonte da verdade) e, se o cliente também reportar cedo, cobrir os
   dois lados. Não mudar o formato do DTO.
6. Diagnóstico primeiro: localizar onde `watched`/`progress` é decidido hoje (`series.episode.status`,
   progress service, `episode_progress`), provar o bug com teste vermelho e só então corrigir.

## Owner paths

- `apps/api/src/watch/**` (ou o serviço de progresso que existir), `apps/api/src/series/series.episode.status.ts`
- `apps/api/src/db/repositories/**` (só se necessário)
- `apps/web/src/player/progressReport.ts` e os dois hosts (`TvPlayPage`, `PlayerModal`) se o guarda
  também for do cliente
- testes de API/web do progresso
- `docs/tasks/lane-player-progress.md`, `TODO.md`

## Ban-list

- Não tocar em `series.removal*`, botões/card da TV, status tags, CSS.
- Não mudar a rota nem o payload de progresso.
- Não usar tempo de parede; a régua é a posição.

## Critérios de aceite

| # | Critério | Prova |
| --- | --- | --- |
| A1 | Sessão de 5 s + saída → progresso 0, watched falso | teste de API vermelho antes |
| A2 | 10 s exatos → ainda não conta; 11 s → conta | teste de fronteira |
| A3 | Seek para 600 s → conta | teste |
| A4 | Progresso anterior legítimo não é zerado por sessão curta | teste |
| A5 | Relatório do cliente não antecipa o watched | teste do host/relatório se aplicável |
| A6 | `node scripts/gate.sh` → `GATE: PASS` | saída no Resultado |

## Regressão pinada

A1 falha no código atual (o EP fica quase assistido) e passa depois. A2/A4 são os guardas contra
zerar demais.

## Resultado

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | | |
| A2 | | |
| A3 | | |
| A4 | | |
| A5 | | |
| A6 | | |
