# TODO

- [done] S1: action contract types (events/result/context/ports/intent shape) + unit tests
- [done] S2: 9 intent factories composed from injected system deps + tests
- [done] S3: facade registry + generator runner/dispatch + tests
- [done] S4: migração para intents/estratégias
- [done] S5: focused tests, typecheck, `node scripts/gate.sh` PASS
- [dropped] S6: TV player-prep tag e borda preenchida — revertido a pedido (`5b35e2f`)

## S7 — Higienização dos fluxos de play (em andamento)

Plano externalizado antes de tocar em código. Três frentes independentes, uma worktree e um executor por frente; reviewer separado e read-only por frente; gestor mede por fora e integra por cherry-pick (sem merge).

### Frente 01 — API/front rules (`hygiene/api-rules`)
- [done] S7.1.1: unificar estados vivos e nomes — prova: lista canônica em `packages/domain/src/playback-rules.ts:16,28` e predicates em `:25,36`; consumidores em `apps/api/src/db/types/states.ts:28`, `apps/api/src/watch/watch.service.ts:85`, `apps/web/src/tv/episodePlayback.ts:39`. histórico (não prova de TDD): vermelhos por símbolo no código antigo (`playback-rules.spec.ts`: `Cannot find module './hash.js'`; api: `expected [Array(3)] to deeply equal undefined`). Prova TDD por comportamento: `apps/web/src/player/playbackTarget.test.ts:43-50` falha por asserção em 1 de 11 testes no código antigo e passa 11/11 agora; árvore atual 3/3 + 4/4 verdes, com `importing` vivo para tocar e ausente do grab (`playback-rules.spec.ts:23-26,38-39`).
- [done] S7.1.2: centralizar regra `playable` preservando `imported`-sem-arquivo — prova: helper puro em `packages/domain/src/playback-rules.ts:46,55`; consumidores em `apps/web/src/player/playbackTarget.ts:64`, `apps/web/src/tv/focus/series/episode.ts:65`, `apps/web/src/tv/episode/state.ts:295,301`. `playbackRules.test.ts:62-63` prova asserção positiva e negativa: answer `file` obsoleto sem arquivo não é watchable, com arquivo é; ANTES/DURANTE/DEPOIS em `playback-rules.spec.ts:32-47`. Prova TDD por comportamento: `playbackTarget.test.ts:43-50` (vermelho 1/11 por asserção, verde 11/11); os vermelhos por símbolo de S7.1.1 ficam só como histórico.
- [done] S7.1.3: unificar hash e derivação de `phase`; remover `phaseOfState` — prova: único helper em `packages/domain/src/hash.ts:7,13`, usado em `player.resolver.ts:128,194`, `player.service.ts:147`, `episode-list.enricher.ts:84,125`, `playbackTarget.ts:66`. Hash `ABCDEF0123` com espaços → `abcdef0123` em `playbackRules.test.ts:48` e `playback-rules.spec.ts:53` (prova TDD comportamental em `playbackTarget.test.ts:43-50`: 1 falha em 11 testes no código antigo, `AssertionError` com `"ABCDEF0123"` recebido no lugar de `"abcdef0123"`; 11/11 verdes agora; vermelhos por símbolo em `playback-rules.spec.ts` são histórico). `phase` do DTO primeiro em `watch.resume.ts:30` e `state.ts:163`, fallback único em `states.ts:92`; `phaseOfState` ausente — `playback-rules.spec.ts:30` verde.
- [done] S7.1.4: corrigir comentário e DTO/doc — prova: `apps/api/src/watch/watch.service.ts:16-22` agora nomeia o ramo `hasFile` que chama `forEpisode`/`forQueue`; `docs/contracts.md:805-811` documenta `playerUrl` e `subtitle.source` como derivados e mantidos, sem alterar o contrato HTTP (contract-drift 0 novos).
- [done] S7.1.5: gate + commit + verificação por item — prova: `node scripts/gate.sh` → `GATE: PASS`, `8/10 steps green`, 1890 testes web verdes; `pnpm -s format:check` limpo; um commit convencional com `git add` de caminhos explícitos e `git status` limpo.
- [done] S7.1.6: corrigir a prova TDD reprovada pelo reviewer — prova: `apps/web/src/player/playbackTarget.test.ts:43-50` usa só imports pré-existentes; contra `cbd804a` em `/tmp/opencode/red-behavior-01`: `Tests 1 failed | 10 passed (11)`, `AssertionError` `"ABCDEF0123"` ≠ `"abcdef0123"`; na árvore atual `Tests 11 passed (11)`; `node scripts/gate.sh` → `GATE: PASS` (`8/10 steps green`); commit adicional com `git add` de caminhos explícitos.

### Frente 02 — action rules (`hygiene/action-rules`)
- [done] S7.2.1: uma fonte de permissão para play/cancel entre avaliador, `actionsFor` e tabela — prova: evaluator.test.ts:214 (exceção `missing` declarada e pinada, vermelho antes/verde depois), evaluator.test.ts:279 (transição proibida `imported`), facade.test.ts:413 (OK e clique iguais); 261 testes verdes nos 4 arquivos-alvo
- [done] S7.2.2: constante única de `Preparando o player…` e helper de `queuing||waiting` — prova: copy.ts:8, facade.test.ts:241/251 (identidade da constante nos dois leitores), state.test.ts:220 (vermelho antes, verde depois)
- [done] S7.2.3: corrigir `docs/contracts.md:992` e remover `tvNavigation.ts` morto — prova: docs/contracts.md:992; grep de `tvNavigation` em `apps/` e `tests/` sem resultados
- [done] S7.2.4: gate + commit + review por item de aceite — prova: `node scripts/gate.sh` → `GATE: PASS`, 8/10 etapas verdes, 1890 testes (147 arquivos); `TvSeriesPage.test.tsx` (ban-list) intacto e verde; commit convencional `refactor(web): unify action permission and wait copy` nesta branch (hash final em `git log -1`)

### Correções do review (frente 02)

- [done] S7.2.5: gate de play/cancel vale para TODAS as origens, não só preparing/downloading — prova: evaluator.ts:52/74/112 (CARD_KIND + cardOf sem null + exceção declarada), evaluator.test.ts:280 (downloaded/missing/unanswered com confirming recusam cancel, reason 'not cancelable' e não 'not playable'; vermelho antes, verde depois)
- [done] S7.2.6: regressão com comportamento real (não só símbolo novo) — prova: evaluator.test.ts:303 e facade.test.ts:427 (`download-pending` de missing não-playable recusa play); log vermelho com avaliador antigo revertido: 3 falhas/72 verdes; com a lógica quebrada: 4 falhas/71 verdes; verde após o fix: 198 testes em 4 arquivos
- [done] S7.2.7: gate + commit adicional das correções — prova: `node scripts/gate.sh` → `GATE: PASS` (8/10 etapas, 1893 testes em 147 arquivos); commit `fix(web): gate every action origin through the same permission table` nesta branch; ban-list intacta

### Frente 03 — play async (`hygiene/play-async`)
- [done] S7.3.1: testar corrida cancel/remover vs. continuação do play (ANTES/DURANTE/DEPOIS) — prova: `useStartWatch.test.ts:95,137,179` e `useEpisodeActions.test.ts:342,369`; 4/4 e 18/18 verdes
- [done] S7.3.2: testes diretos de `useStartWatch`/`useWatchWait` (segundo begin, stop/unmount, ready sem target, falha do poll, silêncio) — prova: `useStartWatch.test.ts:216`, `useWatchWait.test.ts:91,122,157,189,224`; 5/5 verdes
- [done] S7.3.3: padronizar `pending` de erro do watch com `detail` — prova medida contra `f0a18a0^`: **1 falha comportamental** (`useEpisodeActions.test.ts:410`, `detail` ausente), verde depois; natureza: comportamental; fix em `useEpisodeActions.ts:116`
- [done] S7.3.4: adotar registry como caminho único de escrita em produção (remoção quebraria testes fora dos owner paths) e aborto real dos 4 controllers — prova medida contra `f0a18a0^`: **2 falhas de ratchet de texto** (`useStartWatch.test.ts:257,264`), verdes depois; natureza: estática, não comportamental; `useEpisodeActions.ts:29,169`; os demais testes já estavam verdes antes do fix
- [done] S7.3.5: cobrir ramos de erro de `/tv/play` (sem target, exceção do mount, próximo sem playback) e refetch durante waiting — prova: `TvPlayPage.test.tsx:616,641,664`, `TvSeriesPage.test.tsx:2999`; 186/186 verdes nos dois arquivos
- [done] S7.3.6: gate + commit + relatório com arquivo:linha e placar — prova: `node scripts/gate.sh` → `GATE: PASS` (8/10, log `/tmp/opencode/gate-play-async.log`); commit `f0a18a0`; `git status` limpo
- [done] S7.3.7: correções do reviewer — prova: medição pré-fix `3 failed | 18 passed` (1 comportamental em `useEpisodeActions.test.ts:410`; 2 ratchet em `useStartWatch.test.ts:257,264`); asserção dupla completada em `TvPlayPage.test.tsx:616,641,664`, `useEpisodeActions.test.ts:342,369,410`, `useWatchWait.test.ts:189,224`, `useStartWatch.test.ts:179,216`; DURANTE próprio em `TvPlayPage.test.tsx:664-692`; teste `useEpisodeActions.test.ts:342` usa estados distintos (idle → confirming → idle-after), não um guard repetido; 50/50 verdes nos quatro arquivos; `QUALITY: PASS`
- [done] S7.3.8: 2ª re-review — 5 fases faltando o lado da asserção dupla (43/48); acréscimos exatos, sem tocar na lógica de produção: positiva em `TvPlayPage.test.tsx:621` (stub de fetch armado), `TvPlayPage.test.tsx:645` (fixture de erro com a mensagem), `useWatchWait.test.ts:170` (linha `imported` com arquivo), `useWatchWait.test.ts:245` (relógio em 119.999 ms); negativa explícita em `useEpisodeActions.test.ts:359-362` (`watch: 0`). Fases distintas confirmadas: stub armado → 1 mount → 1 mount sem destroy; erro dado → exceção capturada → sem handle; sem stream → `/playback` sem alvo → player aberto; guard `[false,false,true]` → resultado `opened: 2`; 0 ms → 119.999 ms → falha. Placar revisado: **48/48 fases** com positiva e negativa; 2 ratchets N/A. Prova: `44/44` verdes nos três arquivos, `QUALITY: PASS`

### Integração (gestor)
- [done] S7.4.1: checklist literal por script (`/tmp/opencode/hygiene-checklist.sh`) → `PASS: todos os itens do checklist` nos 3 specs; 6 critérios do script estavam mal escritos e foram corrigidos (teste `imported-without-a-file`, `export const phaseOfState`, constantes `PREPARING_PLAYER_COPY`, `registryFor`, ausência de `episodeActionService.press`)
- [done] S7.4.2: cherry-pick dos 7 commits das 3 branches em `develop`, sem conflitos e sem merge commit — api `c4be9b2/ae0aa15`, rules `6d23d9e/70c05f9`, play `f0a18a0/acad557/a9f4b64` → `b4e10c7`, `6494157`, `2ae9dba`, `5197c37`
- [done] S7.4.3: gate do gestor com `NX_SKIP_NX_CACHE=true node scripts/gate.sh` → `GATE: PASS`, 8/10 etapas; rebuild/restart anime2 com health `ok`; Playwright em `/tv/series/1`: 18 cards, 10 jogáveis, clique em play → `/tv/play`, retorno → 18 cards
- [done] S7.4.4: push `5b35e2f..5197c37` em `develop`; pipeline run 358 `succeeded` (checkout/gates/build/deploy, todos exit 0, `deploy: recreated 2fb67c429122`); URL `anime2.ravipc-cachy.local/tv/series/1` → 200 após estabilização; 3 worktrees temporárias removidas

## S8 — Delete/re-download preso (em andamento)

- [pending] S8.1 (fix/failed-card-delete): card `failed` com arquivo oferece delete — prova: teste com hasFile+playback recusado falha antes/passa depois
- [pending] S8.2 (fix/removal-reload): DELETE que falha rele a temporada e limpa removing em todos os caminhos — prova: testes de proof.removed=false e settlement.action=null
- [pending] S8.3 (fix/target-exists): blocklist `target_exists` limpo na transação do DELETE e asserção do arquivo no disco — prova: teste com unblockSeries rejeitando
- [pending] S8.4: reviewer separado por frente + gate + cherry-pick + CI
