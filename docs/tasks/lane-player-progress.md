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

## Passos

| # | Passo | Status | Prova |
| --- | --- | --- | --- |
| 1 | Diagnóstico: onde `watched`/progresso são decididos hoje | done | `episode-progress.service.ts:35` grava todo relatório via upsert; `progress.dto.ts:33` deriva `watched`; `episode-list.enricher.ts:63` lê a linha. `series.episode.status.ts` não participa do veredito |
| 2 | Teste vermelho A1 (5 s + saída → sem progresso, watched falso) | done | `test/series/progress.spec.ts:412`; antes do fix: `4 failed \| 1 passed \| 14 skipped` no recorte do piso |
| 3 | Testes vermelhos A2/A3/A4 (fronteira 10/11, seek 600, progresso anterior) | done | `test/series/progress.spec.ts:426`, `:440`, `:451`, `:463`; A1/A2/A4 vermelhos, A3 já verde |
| 4 | Guarda no servidor: relatório `position <= 10` não grava | done | `progress.dto.ts:21-25` (`countsAsProgress`), `episode-progress.service.ts:39`; unidade `src/progress/progress.spec.ts:87` |
| 5 | Guarda no cliente: `reportProgress` não envia abaixo do piso (A5) | done | `progressReport.ts:37,51`; unidade `progressReport.test.ts:15`; hosts `TvPlayPage.test.tsx:381` e `PlayerModal.test.tsx:251`; sem a guarda: `3 failed \| 38 passed (41)` |
| 6 | Recortes de API/web e `node scripts/gate.sh` | done | API `37 passed (37)`, web `41 passed (41)`, `GATE: PASS` |
| 7 | Resultado e linha da lane no `TODO.md`, commit | done | este spec + `TODO.md`; baseline de qualidade com 3 entradas ajustadas, motivo no corpo do commit |

## Resultado

| # | Veredito | Prova |
| --- | --- | --- |
| A1 | PASS | `test/series/progress.spec.ts:412`: após `POST` de 5 s, `GET …/progress` → 404, lista com `progress: null` e `watched: false`. Antes do fix o recorte deu `4 failed \| 1 passed` |
| A2 | PASS | `test/series/progress.spec.ts:426`: 10 s exatos não gravam (404/`null`), 11 s gravam `positionSeconds: 11`; unidade de fronteira em `src/progress/progress.spec.ts:87` |
| A3 | PASS | `test/series/progress.spec.ts:440`: posição 600 s é gravada mesmo com pouco tempo de parede |
| A4 | PASS | `test/series/progress.spec.ts:451` (500 s → sessão de 3 s mantém 500) e `:463` (1400 s watched → sessão de 5 s mantém 1400 e watched) |
| A5 | PASS | `progressReport.ts:51` barra o POST abaixo do piso; `progressReport.test.ts:15` prova zero fetch; jornadas em `TvPlayPage.test.tsx:381` e `PlayerModal.test.tsx:251`. Sem a guarda: `3 failed \| 38 passed (41)` |
| A6 | PASS | `node scripts/gate.sh` → `GATE: PASS` (8/10: lint, format, vendor, typecheck, quality, conformance, contracts e test verdes; player-contract e visual pulados por player/VISUAL ausentes). Recortes: API `37 passed`, web `41 passed` |
