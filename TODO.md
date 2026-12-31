# Task 4: Fallback to the next ranked candidate (and the `already_active` fix)

## Plan
- [x] Step 1: Write failing tests in `coverage.fallback.spec.ts`
- [x] Step 2: Run tests to verify FAIL
- [x] Step 3: Implement `excludeDownloadId` in `GrabService` and `GrabChainOptions`
- [x] Step 4: Implement coverage-aware `swap` in `TorrentSwapService` with `failOnNoCandidate`
- [x] Step 5: Update `QueueCoverageService.checkRow` to delegate to swap on coverage failure
- [x] Step 6: Track `removedForCoverage` hashes in `QueueCoverageService` for sibling rows
- [x] Step 7: Run tests to verify PASS
- [x] Step 8: Run full gate
- [x] Step 9: Commit changes

## Test Cases (from brief)
1. **DBZ row with healthier candidate** — `checkRow` → old row `swapped`, new row `published`, `download.queued` for candidate, old hash NOT in blocklist, different series untouched
2. **No candidate** — old row `failed` with `lastError = pack_missing_episode:8`, no new row, blocklist empty
3. **`already_active` regression** — without `excludeDownloadId` grab would be refused; assert replacement row exists
4. **Sibling row (shared hash, different season)** — after coverage removal, sibling's next `checkRow` returns cached coverage reason (not `torrent_missing`)

# Follow-up: coverage for `downloading` rows ("reanimação")

## Plan
- [x] Step 1: Remove debug logging from watchdog/coverage and fix broken `judge()` edit
- [x] Step 2: Confirm coverage runs before health for `.published` and `downloading` rows
- [x] Step 3: Coverage swap removes old torrent entry-only (`deleteLocalData:false`)
- [x] Step 4: Add tests for downloading rows (missing episode → fallback/fail, complete pack untouched)
- [x] Step 5: Add DBZ season 2 alias to franchise search terms
- [x] Step 6: Update docs (README, architecture, contracts, runbook)
- [x] Step 7: Run full gate (`GATE: PASS`) and commit


# Task 5: Approach 2 — unlabeled whole-series batch coverage (DBZ season-label fix)

## Goal
Coverage/selection comes from the torrent's real file list. An explicitly unlabeled whole-series
batch (release `parsed.season === null`, pack/batch, multiple parsed episodes) with a file list
that carries at most one distinct `Sxx` label is not foreign-season evidence, so season-2 rows
match S01 whole-series files. Explicitly labeled foreign-season releases and multi-season packs
stay strict. Removed-torrent coverage reasons are recomputed per row from the removed snapshot
(no stale per-hash single reason).

## Proof requirements
- Failing regression first: production DBZ shape (season 2 row, release parsed season null,
  291 S01 files, E08 absent, E18 duplicated as S01E018/S01E18) covers requested 1/2/7/9, marks 8
  missing, marks 18 ambiguous; explicitly labeled foreign-season release still fails; multi-season
  file list stays strict; removed hash recomputes per-row reason (present sibling episode not failed
  with another row's missing episode).
- Executor alignment: optional additive `season_agnostic` field on `download.queued.v1` and
  `download.files-selected.v1` (episodes shape), measured payload from API; `episode_file_indices`
  honours it only when the real file list has <=1 distinct `Sxx` label; all 20 pinned shell cases
  still pass plus single-label positive and multi-label negative cases.
- Focused API + shell tests green; full `node scripts/gate.sh` prints `GATE: PASS`.

## Plan
- [x] Step 1: Add RED regression tests in `pack-coverage.spec.ts` and `coverage.fallback.spec.ts`
- [x] Step 2: Implement pure unlabeled-batch rule + single-label guard in `releases.parsed.ts`, shared matcher, `pack-coverage.ts`, `transmission.wanted.ts`
- [x] Step 3: Wire release context in `QueueCoverageService` (inject `RELEASE_REPOSITORY`), replace stale per-hash reason cache with removed file-list snapshot per-row recomputation
- [x] Step 4: Wire release context in `QueueLifecycleService` reselect, preview files, grab/retry payloads, extend/recompute `download.files-selected` payloads; add `season_agnostic` DTO + contract schemas/docs
- [x] Step 5: Align `media-stack` executor `episode_file_indices` + callers + tests; preserve all pinned season tests
- [x] Step 6: Update docs/spec 62 scope note, focused tests, full gate (`GATE: PASS`), commit explicit paths, clean up worktree
- [x] Step 7: Deploy `latest` + fix through approved hub pipeline and verify production

# Task 6: Own-season rescue + walk continues past a silent page (DBZ 1145)

## Goal
DBZ release `1145` (S01, série `season_index=2`, legenda inglesa provada pela página) deixa de ser
rejeitado por `season_mismatch` e passa a ser lido pela caminhada mesmo com a página silenciosa do
`1147`, vencendo no desempate (53 vs 53, seeders 22 > 11). Spec: `spec/63-own-season-rescue-and-walk.md`.

## Plan
- [x] Step 1: Escrever testes RED em `packages/indexers/test/score.spec.ts`, `apps/api/src/scoring/second-level.spec.ts` e integração de preview (formato DBZ 1145/1147, Tokyo Revengers, Kusuriya, Frieren/SAO/Inuyasha preservados)
- [x] Step 2: Rodar testes e confirmar FAIL pelos motivos certos
- [x] Step 3: Implementar resgate own-season em `packages/indexers/src/score/context.ts` (`parsed.season < context.season` + alias match, +3 `seasonMatch`, motivo `season:own`) e comentário em `score.ts`
- [x] Step 4: Implementar continuação da caminhada em `apps/api/src/scoring/second-level.walk.ts` (remover stop `unchanged`; teto/budget/exhausted), remover `unchanged` de `SecondLevelStop` e atualizar comentários; fix de uma linha em `second-level.evidence.ts` (`row.parsed.subs` no gate do fallback) necessário para o `page_subs:en` exigido pelo spec
- [x] Step 5: Atualizar `docs/contracts.md` e testes existentes que afirmavam `unchanged`
- [x] Step 6: Rodar testes focados + `node scripts/gate.sh` (`GATE: PASS`), commit local com caminhos explícitos
- [x] Step 7: Reviewer read-only separado + gate do gestor; merge na main e deploy via pipeline do hub; verificar produção (1145 aceito e selecionado)

# Task 7: Correções do reviewer (spec 63)

## Goal
Corrigir os 3 itens do FAIL read-only: fallback de `applyPageEvidence` derivado do subs do título
(idempotente, `page_subs:` uma vez, com teste default e perfil `description`), diff mínimo em
`second-level.evidence.ts` (owner path atualizado no spec) e docblocks de contrato restaurados em
`packages/indexers/src/score/context.ts`, estendidos para o resgate own-season.

## Plan
- [x] Step 1: Teste RED de dupla aplicação em linha `unknown` (perfil default e HARDSUB) em `apps/api/src/scoring/second-level.spec.ts` (2 FAIL antes do fix: motivo `page_subs:en` perdido na 2ª aplicação default; score 54→48 no perfil HARDSUB)
- [x] Step 2: Corrigir o gate do fallback em `second-level.evidence.ts` para derivar do parse sem página (subs do título) e manter o diff mínimo
- [x] Step 3: Restaurar os docblocks de contrato em `packages/indexers/src/score/context.ts` estendendo-os para own-season, mantendo métricas do quality gate
- [x] Step 4: Rodar testes focados e `node scripts/gate.sh` até `GATE: PASS`; commit local com caminhos explícitos na branch (focados: indexers `test/score.spec.ts` 114/114, API `second-level.spec.ts` + `scoring.preview.spec.ts` 46/46; gate: `GATE: PASS`, 8/10 steps green)

# Task 8: Regressão ponta a ponta do DBZ 1145 com fake Transmission (spec 64)

## Goal
Cobrir com TDD de regressão o fluxo real desejado (refresh → caminhada lê a página silenciosa do
`1147` e continua até a página do `1145` → `download-all` seleciona/graba o `1145`, nunca o `1147`
→ fake Transmission recebe `torrent-add` simulado do executor, serve os arquivos do pack em
`GET/POST /api/v1/queue/:id/files`, aplica a seleção via `selectFiles` e mantém o torrent vizinho
`1147` byte-a-byte intacto). Spec: `spec/64-own-season-grab-fake-transmission.md`.
Sem mudança de produção: o fix da spec 63 já está na `main`.

## Plan
- [x] Step 1: Estender `createQueueTestApp` com `descriptionFetcher?: ReleaseDescriptionFetcher` (override de `RELEASE_DESCRIPTION_FETCHER`, test-only) — feito em `apps/api/test/queue/helpers.ts`
- [x] Step 2: Adicionar preset `own-season-pack-vs-batch` em `tests/fake-transmission/scenario.mjs`, documentar no README do fake e (opcional) asserção em `scripts/fake-transmission-scenarios.test.mjs` — cenários 7/7
- [x] Step 3: Escrever `apps/api/test/queue/own-season-grab.spec.ts` com os 3 casos (refresh+caminhada, download-all+grab+fake, idempotência) — 3/3 GREEN
- [x] Step 4: Provar RED contra `c38e9f75` (revertendo temporariamente fontes de produção, registrando falhas pelos motivos certos) e restaurar fontes — RED 3/3 falhas certas; fontes restauradas
- [x] Step 5: Provar GREEN no código atual; rodar specs focadas/existentes e `node scripts/gate.sh` → `GATE: PASS` — GREEN 3/3; existentes 88/88 + 114/114; `GATE: PASS`
- [x] Step 6: Commit local com caminhos explícitos na branch `test/own-season-grab-fake`; reviewer read-only separado (PASS nos 6 itens funcionais; único FAIL era o commit pendente, criado neste passo)

# Task 9: Matcher `.NNN.` + dono único da temporada (DBZ 1145, spec 65)

## Goal
Corrigir as três causas do bug de produção de Dragon Ball Z (pack `1145` com arquivos
`Dragon Ball Z.001..039.LEVELS...mkv`, série `season_index=2`, row nascendo `season=1` e card
`missing`; copy de `pack_missing_episode`/`pack_ambiguous_episode`). Spec:
`spec/65-dot-episode-marker-and-season-owner.md`. Executor em `media-stack` na spec 47.

## Plan
- [x] Step 1: Escrever testes RED (matcher `.NNN.` na API/indexers, cobertura/seleção 1145, season
      owner no `GrabService` e callers, copy do TV, fake preset `.001..039` e `own-season-grab`)
- [x] Step 2: Provar RED com as fontes de produção revertidas temporariamente e registrar falhas
      (API 35/195, indexers 2/18, web 3/9; `library-scan.rules.spec.ts` já verde como previsto)
- [x] Step 3: Implementar matcher `.NNN.`, `seasonOverride ?? series.seasonIndex` + callers, copy
      do TV e atualizar fake preset/specs; provar GREEN e rodar `node scripts/gate.sh` → `GATE: PASS`
      (focados: API 195/195, indexers 18/18, web 9/9, cenários fake 8/8; `GATE: PASS`, 8/10 steps)
- [x] Step 4: Commit local com caminhos explícitos na branch; reviewer read-only separado item a
      item; corrigir achados e re-review — commit `ce6e5d1`; reviewer PASS item a item (API 204/204,
      indexers 18/18, web 9/9, fake 8/8, `GATE: PASS` 8/10 steps)
- [x] Step 5: Merge na `main`, push e deploy pela pipeline do hub; verificar produção —
      merge `69f8dcd5` pushado para `origin/main`; pipeline `anideck` run 1154 `succeeded`;
      `anime2-anideck` recriado healthy em 2026-12-24T18:15:09Z e `dist` contém o matcher `.NNN.`
      (`scoring.preview.pack.js`, `file-coverage.js`)

# Task 10: Vendorizar player 0.6.18 no AniDeck (spec 66)

## Goal
Fazer a página `/play` executar o bundle do player 0.6.18 publicado (fix de legenda ao vivo),
substituindo o tarball vendorizado 0.6.11; deploy depois pela pipeline `anideck` do hub.

## Plan
- [done] Step 1: Registrar RED do `vendor:check` (0.6.11 vendorizado vs 0.6.18 no checkout liveplay) e gerar `vendor/liveplay-player-0.6.18.tgz` a partir do commit de release `aecac95` (via `scripts/vendor-player.mjs` em cópia temporária), removendo o tarball 0.6.11
  - RED medido: `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check` → exit 1, `vendor:check FAIL: web vendors the player 0.6.11 but the liveplay checkout is at 0.6.18.`
  - Prova: `vendor/liveplay-player-0.6.18.tgz` sha256 `9f172cae…21f3f`, package.json interno `0.6.18`, dist no tarball = dist do liveplay (`player-ui.js` `24857c85…d4cf3f`, `player-ui.css` `406d51c7…14cfc0`); 0.6.11 removido; frase antiga 0 ocorrências no bundle novo
- [done] Step 2: Atualizar `apps/web/package.json` e `pnpm-lock.yaml` (`pnpm install --frozen-lockfile` verde) e docs (`docs/conformance.md`, `docs/contracts.md`) + spec com resultado
  - Prova: `pnpm install --frozen-lockfile` exit 0; lock em `file:vendor/liveplay-player-0.6.18.tgz` versão `0.6.18`; docs atualizadas (`conformance.md` 0.6.18, `contracts.md` exemplo 0.6.18)
- [done] Step 3: GREEN `vendor:check`/`conformance`/gate (`GATE: PASS`), build web sem a frase antiga, `git diff --check` limpo e commit único explícito na branch `fix/vendor-player-0618`
  - Prova: `vendor:check` exit 0; `conformance` exit 0 (`12 provado, 0 pendente`, `CONFORMANCE: PASS`); gate `GATE: PASS` 8/10 steps green (player-contract/visual skipped); `web:build` exit 0 com 0 ocorrências de `mostrando a legenda original` e `Traduzindo…` presente; `git diff --check` limpo
- [done] Step 4: Merge na `main`, push e deploy pela pipeline `anideck` do hub; verificar produção — merge `9bf1c2d8` pushado para `origin/main`; pipeline `anideck` run `1168` `succeeded` (`checkout` do commit `9bf1c2d8`, `gates`, `build`, `deploy` recreated); `anime2-anideck` healthy na imagem `sha256:595dcc2eeac5...`; `/play` serve `/assets/index-BSEkdyKb.js` (sha256 `64c37639...`) com 0 `mostrando a legenda original` e 1 `Tradução automática indisponível`; `/health` 200

# Task 11: Vendorizar player 0.6.19 no AniDeck (spec 67)

## Goal
Fazer a página `/play` executar o bundle do player 0.6.19 publicado (fix de seek além do trecho
produzido, `POST .../hls/seek`), substituindo o tarball vendorizado 0.6.18. Spec:
`spec/67-vendor-player-0.6.19.md`.

## Plan
- [done] Step 1: Registrar RED do `vendor:check` (0.6.18 vendorizado vs 0.6.19 no checkout liveplay), gerar `vendor/liveplay-player-0.6.19.tgz` a partir de `8c86d83` via `git archive` + `scripts/vendor-player.mjs`, remover `vendor/liveplay-player-0.6.18.tgz` e provar hashes dist iguais ao liveplay
  - RED medido: `PLAYER_REPO=/home/ravi/projects/liveplay VENDOR_STRICT=1 pnpm -s vendor:check` → exit 1, `vendor:check FAIL: web vendors the player 0.6.18 but the liveplay checkout is at 0.6.19.`
- [done] Step 2: Atualizar `apps/web/package.json`, `pnpm-lock.yaml` (`pnpm install --frozen-lockfile` verde), docs (`docs/conformance.md`, `docs/contracts.md`) e preencher Resultado do spec
  - Prova: `pnpm install --frozen-lockfile` exit 0; lock em `file:vendor/liveplay-player-0.6.19.tgz` versão `0.6.19`; docs atualizadas (`conformance.md` 0.6.19, `contracts.md` exemplo 0.6.19); tarball sha256 `d374092d…c95ff4b`, package.json interno `0.6.19`, dist do tarball = dist do liveplay (`player-ui.js` `b64a2281…512e98`, `player-ui.css` `406d51c7…14cfc0`); 0.6.18 removido
- [done] Step 3: GREEN `vendor:check`, `conformance`, gate (`GATE: PASS`), build web com `/hls/seek` e hash novo, `git diff --check` limpo, commit único explícito na branch `fix/vendor-player-0619`
  - Prova: `vendor:check` exit 0; `conformance` exit 0 (`12 provado, 0 pendente`, `CONFORMANCE: PASS`); gate `GATE: PASS` 8/10 steps green (player-contract/visual skipped), domain 51 + event-hub 39 + indexers 832 + api 2289 + web 1548 testes; `web:build` exit 0 com `index-WigYjfr6.js` (sha256 `f2c0a87c…747c192`) e 2 ocorrências de `/hls/seek`; `git diff --check` limpo
- [done] Step 4: Merge na `main`, push `origin/main`, pipeline `anideck` run 1171 e verificação de produção
  - Prova: `git ls-remote origin main` = `7d760598714e6829491402511eb40f706504f18e`; run 1171 `succeeded` com estágios `checkout`/`gates`/`build`/`deploy` exit 0 e `deploy: recreated 6dec99cbd68b` (imagem `sha256:6dec99cbd68b282f93fd092b2ddef797f73bb4c8eeb2a44973d141c673dfca97`); container `anime2-anideck` `running`/`healthy` na mesma imagem; `/health` 200 `status ok`; `/play` serve `/assets/index-WigYjfr6.js` (sha256 `f2c0a87cb0c33b7575e17f719cc1691fe5d689863b07bae5848e71202747c192`, 2 `/hls/seek`, 0 `mostrando a legenda original`); player `v0.6.19` contract 1

# Task 12: Remover «Baixar tudo» da tela de adicionar e renomear para «Adicionar» (spec 68)

## Goal
A prévia de adicionar anime (`/anilist/:id` / `/tv/anilist/:id`) deixa de oferecer a varredura do
backlog (`mode:'all'`, «Baixar tudo»/«Baixar tudo e acompanhar») e o botão `none` passa a se chamar
«Adicionar». A API e o modal da biblioteca continuam com `mode:'all'`/`download-all`. Spec:
`spec/68-add-screen-no-download-all.md`.

## Plan
- [done] Step 1: Registrar RED atualizando/adicionando asserts em `apps/web/src/tv/TvPreviewPage.test.tsx` (presença de «Baixar tudo», rótulo «Apenas adicionar», stop `all`) e rodar o teste alvo, anotando comando, exit code e falhas
  - Prova: `pnpm --dir apps/web exec vitest run src/tv/TvPreviewPage.test.tsx` → exit 1, 12 failed | 18 passed (30); falhas certas: 2 ações em FINISHED, 3 em RELEASING, `all` focado no controle, rótulo «Apenas adicionar» ausente de `/^Adicionar:/` e ícone `download` presente
- [done] Step 2: Implementar em `addModeRows.tsx`, `previewActions.ts`, `previewParts.tsx`, `TvPreviewPage.tsx`, `icons.tsx`, `useAddToLibrary.ts`, `library.ts` (comentários) mantendo `AddMode`/API intactos
  - Prova: `pnpm --dir apps/web exec vitest run src/tv/TvPreviewPage.test.tsx` → exit 0, 31 passed (31); `addModeRows` só emite `future`/`none` e «Adicionar»
- [done] Step 3: Atualizar `docs/contracts.md`, comentário de `tests/visual/tv-anilist.spec.ts`, tentar re-gravar baseline `/tv/anilist/16498@*` em porta privada e validar diff `web-design-guidelines`
  - Prova: `docs/contracts.md` atualizado; `tests/visual/tv-anilist.spec.ts` com duas ações; visual bloqueado por redirect legado `/tv/anilist/:id` → literal `/anilist/:anilistId` (`apps/web/src/routes.tsx:74-77`), preview cai no fallback «Anime» sem `[data-tv-preview-cover]` em 4/4 viewports (`selector for "poster" not found`), baseline intacto (waiver); skill `web-design-guidelines` carregada e diff sem achados (ícone decorativo `aria-hidden`, `aria-label`, botão nativo, «Adicionando…»)
- [done] Step 4: GREEN testes web + gate `GATE: PASS` + build web sem «Baixar tudo» da prévia + `git diff --check` limpo + commit explícito + Resultado do spec
  - Prova: `pnpm --dir apps/web exec vitest run src/tv/TvPreviewPage.test.tsx` → exit 0, 31 passed (31); `pnpm -s exec nx test web` → 104 files, 1553 passed; `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` → `GATE: PASS` (8/10 steps green; player-contract skipped player down; visual skipped `VISUAL` not 1); `pnpm -s exec nx run web:build` exit 0, bundle `index-DlZRlwjG.js` com 0 «Baixar tudo», 0 «Apenas adicionar», 1 «Adicionar», 1 «Baixar e acompanhar»; `git diff --check` limpo; Resultado do spec preenchido; commit explícito com owner paths (hash no relatório final)
- [done] Step 5: Merge na main, push, pipeline anideck run 1172 e verificação de produção
  - Prova: `git -C /home/ravi/projects/AniDeck ls-remote origin main` = `026105ae23ddf638ef7b0e26df1e9d8f6805de00`; run 1172 `succeeded` com commit `026105ae` e estágios `checkout`/`gates`/`build`/`deploy` exit 0, `deploy: recreated 88785cf136de` (imagem `sha256:88785cf136de8cd81fe4ba43e184c58a5adcc2f38397228332783473ecec04dd`); container `anime2-anideck` `running`/`healthy` `RestartCount` 0 na mesma imagem; `/health` 200 `status ok`; `/anilist/16498` referencia `/assets/index-DlZRlwjG.js` (sha256 `bb980780961480795e6034c8ad3576e64581db14c939fe5b87e4f3b9a0859f87`, 0 «Baixar tudo», 0 «Baixar tudo e acompanhar», 0 «Apenas adicionar», 1 «Baixar e acompanhar», 1 «Adicionar»); Chromium real 1920x1080: título «Shingeki no Kyojin», 1 botão `data-action-id=none` «Adicionar: Entra na biblioteca sem baixar nada» ícone `add`, 0 «Baixar tudo»/«Apenas adicionar», `overflowX` 0, print `/tmp/opencode/spec68-prod-anilist-16498.png`

# Task 13: Toggle «Monitorar»/«Monitorando» e «Remover da biblioteca» (spec 69)

## Goal
Na tela da série da TV, substituir os três chips de situação («Automático», «Monitorando»,
«Pausada») por um único toggle button («Monitorar» ↔ «Monitorando») e manter apenas «Remover da
biblioteca». Ligado grava `{monitored:true,autoDownload:true}`; desligado grava
`{monitored:false,autoDownload:false}`. Spec: `spec/69-series-monitor-toggle.md`.

## Plan
- [done] Step 1: Registrar RED atualizando/adicionando testes de `situation`, `SituationColumn`,
      `screenData`, `useSeriesSituation`, `useSeriesActivate`, `useSeriesScreen` e `TvSeriesPage`,
      e rodar os arquivos alvo anotando comando, exit code e falhas certas
  - Prova: `pnpm --dir apps/web exec vitest run src/tv/focus/series/situation.test.ts src/tv/series-screen/SituationColumn.test.tsx src/tv/series-screen/screenData.test.ts src/tv/series-screen/useSeriesSituation.test.tsx src/tv/series-screen/useSeriesActivate.test.ts src/tv/series-screen/useSeriesScreen.test.ts src/tv/series-screen/useSeriesScreen.stream.test.ts src/tv/TvSeriesPage.test.tsx src/tv/TvRailEdge.test.tsx` → exit 1, `7 failed | 2 passed (9)` arquivos, `38 failed | 211 passed (249)` testes; falhas certas: `monitorToggle`/`toggledTracking` ausentes, 3 chips/rótulos antigos, `toggleMonitoring is not a function`, `applySituation` ainda usado, hint antigo
- [done] Step 2: Implementar o toggle único em `situation.ts`, `seriesNavigation.ts`,
      `tvSeriesScreen.ts`, `screenData.ts`, `SituationColumn.tsx`, `useSeriesSituation.ts`,
      `useSeriesActivate.ts`, `useSeriesScreen.ts` e ajustar comentários/reexportações
  - Prova: `pnpm --dir apps/web exec vitest run` nos 9 arquivos alvo → exit 0, `9 passed (9)` arquivos, `252 passed (252)` testes; toggle único `situation:monitor`, PATCH canônico `{true,true}`/`{false,false}`, otimista/rollback medidos
- [done] Step 3: Atualizar `docs/contracts.md`, validar com `web-design-guidelines`, tentar
      re-gravar `/tv/series/2@*` em porta privada (ou registrar bloqueio pré-existente/waiver),
      atualizar fixtures visuais estáticos e pedir prints ao reviewer separado read-only
  - Prova: `docs/contracts.md` atualizado (toggle «Monitorar»/«Monitorando», pares canônicos, remoção, ausência de «Automático»/«Pausada»); `web-design-guidelines` carregada e diff validado sem achados novos (botão nativo, `aria-pressed`, nome acessível, foco/anel existente, sem novo CSS/animação/contraste alterado); `VISUAL_PORT=5399 VISUAL_UPDATE=1 pnpm -s exec playwright test tests/visual/tv-series.spec.ts` → exit 1, 4/4 viewports falharam no âncora `[data-tv-series] .tv-series-item` porque o redirect legado `/tv/series/:id` → literal `/series/:id` deixa `id` inválido (bloqueio pré-existente, `tests/visual/baseline.json` intacto); repetição sem `VISUAL_UPDATE` → exit 1 igual; waiver registrado; `tests/visual/colored-pill-border.spec.ts` → 8 passed; verificação real em `/series/2` (Vite privado 5398 + fixtures stubadas, 1920x1080): 1 chip `situation:monitor`, «Monitorando»→«Monitorar» no clique, «Remover da biblioteca» presente, 0 «Automático»/«Pausada», `overflowX=0`, prints `/tmp/opencode/spec69-monitorando.png` e `/tmp/opencode/spec69-monitorar.png`
- [done] Step 4: GREEN `nx test web` + gate `GATE: PASS` + `nx run web:build` medindo o bundle +
      `git diff --check` limpo + commit explícito + Resultado do spec preenchido
  - Prova: `pnpm -s exec nx test web` → exit 0, 105 arquivos, 1574 passed; `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green (player-contract skip player down, visual skip `VISUAL` não 1), quality PASS sem editar baseline; `pnpm -s exec nx run web:build` → exit 0, bundle `apps/web/dist/assets/index-lezg0KXO.js` com «Pausada» 0, «Monitorar» 4, «Monitorando» 2, «Remover da biblioteca» 2, `situation:monitor` 1, `situation:downloading`/`situation:paused` 0, «Automático» 2 só no player vendorizado e 0 na tela; `git diff --check` limpo; Resultado do spec preenchido; commit explícito com owner paths (hash no relatório final)
- [done] Step 5: Manager: reviewer read-only separado item a item, merge na main, push, pipeline
      `anideck` e verificação de produção
  - Prova: reviewer read-only PASS no commit `ae102c9d` (21 arquivos todos owner paths, suite focada 252/252, web 1574/1574, tela real `/series/2` com PATCH/rollback/prints); achados corrigidos em `041a6c13` (guarda de sequência + testes de corrida, nits) e `4f5ed29` (rollback ao último confirmado + teste), re-reviews PASS; merge `cb0cca9c` pushado para `origin/main` (`git ls-remote origin main` = `cb0cca9c3f284aa5b510377855484bf3f0e5766f`); pipeline `anideck` run 1174 `succeeded` (input `mode=gated`, `ref=main`, commit `cb0cca9c`), estágios `checkout`/`gates`/`build`/`deploy` exit 0 com imagem `sha256:d1007b775ad9718ac1b38271c089ae7d2dd1967088cc752408fbfe2804b6a47e`; container `anime2-anideck` `running`/`healthy` `RestartCount` 0 em `2026-12-25T03:22:41Z`; `/health` 200 `{"status":"ok","db":"ok","hub":"ok"}`; `/series/2` serve `/assets/index-D4yXqP87.js` (sha256 `e0fb7bea2329e8b8f573ea1a025ee5da8610bd57aeb6f38b23a627319a27e11b`) com «Pausada» 0, «Monitorar» 4, «Monitorando» 2, «Remover da biblioteca» 2, `situation:monitor` 1, ids antigos 0 (e «Automático» só no player vendorizado); Chromium real 1920x1080 em `/series/2` (série 2 `monitored=true`, sem PATCH): 1 `[data-chip-id]` `situation:monitor`, texto/`aria-label` «Monitorando», `aria-pressed=true`, `data-active=true`, 1 `[data-tv-remove-series]` «Remover da biblioteca», 0 «Automático»/«Pausada», `overflowX=0`, 0 erros de página, print `/tmp/opencode/spec69-prod-series-2.png`
- [done] Step 6: Corrigir achados do reviewer read-only (PASS com achados): guarda de
      sequência em `useSeriesSituation.ts` contra respostas/erros fora de ordem + testes de corrida;
      corrigir contagem do Step 2 para 252; corrigir rota real em `docs/contracts.md`; atualizar
      comentário de `tests/visual/tv-series.spec.ts` sem tocar seletores/baseline
  - Prova: RED da corrida `pnpm --dir apps/web exec vitest run src/tv/series-screen/useSeriesSituation.test.tsx` → exit 1, `2 failed | 10 passed (12)`; GREEN do arquivo → exit 0, `12 passed (12)`; 9 arquivos focados → exit 0, `9 passed (9)` arquivos, `254 passed (254)` testes; `pnpm -s exec nx test web` → exit 0, `105 passed` arquivos, `1576 passed` testes; `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green, quality 976 files PASS; `nx run web:build` → exit 0, bundle `index-tzNRgFOG.js` com «Pausada» 0 e «Automático» só 2 no player vendorizado; `git diff --check` limpo; `docs/contracts.md` com `/series/:id` e redirect legado `/tv/series/:id` quebrado; comentário de `tests/visual/tv-series.spec.ts` atualizado sem tocar seletores/baseline
- [done] Step 7: Fechar ressalva não-bloqueante do re-review: rollback de erro atual restaura o último estado confirmado pelo servidor (`confirmedRef` sincronizada com a série/liveTracking e atualizada em sucesso da API), não o `previous` otimista intermediário; teste de dois toggles concorrentes ON→OFF→ON ambos falhando
  - Prova: RED `pnpm --dir apps/web exec vitest run src/tv/series-screen/useSeriesSituation.test.tsx` → exit 1, `1 failed | 12 passed (13)` (rollback voltava OFF em vez de ON); GREEN do arquivo → exit 0, `13 passed (13)`; 9 arquivos focados → exit 0, `9 passed (9)` arquivos, `255 passed (255)` testes; `pnpm -s exec nx test web` → exit 0, `105 passed` arquivos, `1577 passed` testes; `PLAYER_REPO=/home/ravi/projects/liveplay CONFORMANCE_STRICT=1 node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green, quality 976 files PASS; `nx run web:build` → exit 0, bundle `index-D4yXqP87.js` com «Pausada» 0 e «Automático» só 2 no player vendorizado; `git diff --check` limpo

# Task 14: Player vendorizado 0.6.20 e corpo de POST no proxy (spec 70)

## Goal
O `/play` passa a executar o player vendorizado 0.6.20 (fix do anel durante a reprodução) e o
proxy `/player` encaminha o corpo de POST ao player (seek deixa de chegar vazio/400). Spec:
`spec/70-vendor-player-0.6.20.md`.

## Plan
- [done] Step 1: Registrar RED do `vendor:check` e do teste de POST com corpo consumido pelo parser; gerar `vendor/liveplay-player-0.6.20.tgz` a partir de `11fb198`, remover o 0.6.19 e provar hashes dist iguais ao liveplay
  - RED: `vendor:check` exit 1 (`web vendors the player 0.6.19 but the liveplay checkout is at 0.6.20`); teste POST exit 1 `1 failed | 5 passed (6)` com `Response timeout of 1500ms exceeded`
  - Prova: tarball sha256 `9cd40503…da07b1`, package.json interno `0.6.20`, dist `player-ui.js` `0a8a13f4…2f9cf6` e `player-ui.css` `406d51c7…14cfc0` iguais ao liveplay; `tickPos` 0 no 0.6.19 e 4 no 0.6.20; 0.6.19 removido
- [done] Step 2: Implementar `forwardRequestBody` em `player.proxy-body.ts`, chamar no `player.proxy.ts`, adicionar regressão `player.proxy-body.spec.ts`; atualizar `apps/web/package.json`, `pnpm-lock.yaml` (via pnpm), docs e spec
  - Prova: `pnpm install --frozen-lockfile` exit 0; testes do proxy 2 arquivos/6 testes verdes; docs (`conformance.md` 0.6.20, `contracts.md` tarball 0.6.20 + proxy encaminha corpo); `player.proxy.ts` mantido no baseline de quality
- [done] Step 3: GREEN `vendor:check`, `conformance`, gate (`GATE: PASS`), build web com o fix, `git diff --check` limpo, commit explícito e reviewer read-only separado
  - Prova: `vendor:check` exit 0; `conformance` exit 0 (`12 provado, 0 pendente`); gate exit 0 `GATE: PASS` 8/10 steps verdes (domain 51, event-hub 39, indexers 832, api 2290, web 1577); `web:build` exit 0 com `index-BqjFRQq0.js` (sha256 `452c62ce…2ce439`, 2 `/hls/seek`, 4 `tickPos`); `git diff --check` limpo
- [done] Step 4: Merge na `main`, push, pipeline `anideck` gated e verificação de produção (container saudável, bundle novo, POST de seek pelo proxy retornando 200)
  - Prova: `git ls-remote origin main` = `beb00654fb8ef41dfd95030104627a08d316e967`; pipeline `anideck` run 1177 `succeeded` (`mode=gated`, `ref=main`) com `checkout`/`gates`/`build`/`deploy` exit 0 e `deploy: recreated 82e92aef6ff0` (imagem `sha256:82e92aef6ff04d19c5d33a6bba1cd9ed9268f76ec67aa16264a15a391f4b9a5d`); container `anime2-anideck` `running`/`healthy` `RestartCount` 0 na mesma imagem; `/health` 200 `status ok`; `/play` serve `/assets/index-BqjFRQq0.js` (sha256 `452c62ce8f838e64cbe73a260e8326e3d464493b5ccb72721e905c30632ce439`, 2 `/hls/seek`, 4 `tickPos`); `POST /player/api/local/hls/seek?ref=…` com `{"seconds":123}` → HTTP 200 `{"ok": true}`, log do player 200 vindo do container do AniDeck e 0 respostas 400 desde o restart; player `v0.6.20` contract 1

# Task 15: Tradução em background do episódio (lado AniDeck, spec 71)

## Goal
Reconhecer os status terminais/retentáveis do `subtitle.status` (sem pedir tradução ou live para
arquivo sem legenda traduzível), versionar a chave de idempotência do pedido permanente com a
revisão do status e expor `deferred` no contrato, DTO e helpers da fila. Design:
`docs/superpowers/specs/2026-12-25-background-episode-translation-design.md`; plano:
`docs/superpowers/plans/2026-12-25-background-episode-translation.md`.

## Plan
- [done] Task 1: Predicados terminais e de revisão em `player.subtitles.ts` + testes
  - Prova: RED `pnpm --dir apps/api exec vitest run src/player/player.subtitles.spec.ts` → exit 1, `3 failed | 9 passed (12)` (`translationTerminal`/`translationRevision is not a function`); GREEN mesmo comando → exit 0, `12 passed (12)`; commit `add translation terminal and revision predicates`
- [done] Task 2: Decisão de playback, target e chave de idempotência com revisão + testes
  - Prova: RED `pnpm --dir apps/api exec vitest run src/player/player.service.spec.ts src/player/player.translation.spec.ts` → exit 1, `5 failed | 89 passed (94)` (terminais ainda chamando live/permanente, `revision` ausente, chave sem revisão); GREEN 4 arquivos (`service`, `translation`, `subtitles`, `target`) → exit 0, `116 passed (116)`; commit `stop translation requests for terminal statuses and version idempotency key`
- [done] Task 3: Status `deferred` no DTO, schema e `docs/contracts.md`/README/runbook + testes
  - Prova: RED `pnpm --dir apps/api exec vitest run src/queue/dto/queue-item.dto.spec.ts test/contract/publish.spec.ts` → exit 1, `1 failed | 25 passed (26)` (schema sem `deferred`); GREEN mesmo comando → exit 0, `26 passed (26)`; commit `document deferred subtitle status in api contract`
- [done] Task 4: Web — tipo e rótulo `deferred` nos helpers + testes
  - Prova: RED `pnpm --dir apps/web exec vitest run src/api/queue.test.ts src/api/contract/fixtures.test.ts` → exit 1, `1 failed | 34 passed (35)` (rótulo `deferred` vazio); GREEN mesmo comando → exit 0, `35 passed (35)`; `grep -rn queueTranslationLabel apps/web/src --include='*.tsx'` vazio (sem mudança visual); commit `show deferred translation status in queue helpers`
- [done] Task 5: Docs finais e gate `GATE: PASS` (parte do executor; reviewer read-only e entrega ficam com o gestor)
  - Prova: grep de tradução/status em `README.md`/`docs/runbook.md`/`docs/architecture.md`/`AGENTS.md` (README/runbook atualizados na Task 3; architecture/AGENTS sem trechos de tradução); `node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green (domain 51, indexers 832+1 skipped, event-hub 39, api 2301+1 skipped, web 1578); quality baseline atualizado só nos 8 arquivos alterados; reviewer read-only e merge/push/deploy não executados (fora do escopo do executor)

# Fix 71: library playback sees PT-BR after background translation

## Plan
- [done] Step 1: Add RED regression in `player.service.spec.ts` (stale player probe + translation `ok`)
  - Prova: `pnpm --dir apps/api exec vitest run src/player/player.service.spec.ts` → exit 1, `4 failed | 98 passed (102)` (T1 episode/queue, T3, T5)
- [done] Step 2: Add `force` bypass to `PlayerProbes.probeLibrarySubtitle`
- [done] Step 3: In `LibraryPlayback`, stop stale player session on `ok` and re-probe
  - Prova: `probeLibrarySubtitle(..., { force: true })` ignora o cache de 30 s e regrava a resposta; `LibraryPlayback.filePlayback` para a sessão e re-sonda só com `isTranslationDone` + `none` + `stopLibrarySession` confirmado
- [done] Step 4: Cover non-ok, refused stop, already-embedded and cache states
  - Prova: T1–T5 em `player.service.spec.ts` (T2 `skipped`/`deferred`/`failure`/`translating`/`null`); `pnpm --dir apps/api exec vitest run src/player/player.service.spec.ts` → exit 0, `102 passed (102)`
- [done] Step 5: Run focused player specs and full `node scripts/gate.sh` (`GATE: PASS`)
  - Prova: `pnpm --dir apps/api exec vitest run src/player` → exit 0, `17 passed (17)` files / `226 passed (226)` tests; `node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green (lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test; player-contract skipped com player down, visual skipped por `VISUAL != 1`); `quality-baseline.json` atualizado só nas linhas de `player.library.ts` (162→218) e `player.probes.ts` (288→298)
- [done] Step 6: Commit explicit paths and report evidence
  - Prova: commit `fix(player): refresh stale library probe after background translation` com paths explícitos; sem merge, push ou deploy

# Translation control plane — Task 1: migração `translation_jobs` + `translation_lease` e repositório

Plano: `docs/superpowers/plans/2026-12-25-translation-control-plane.md` (Task 1)

## Plan
- [done] Step 1: Escrever testes RED em `test/db/migrations.spec.ts` e `src/db/repositories/translation-jobs.repository.spec.ts`; atualizar listas/contagem de migrações (`migrations.spec.ts`, `lifecycle.spec.ts`)
- [done] Step 2: Rodar testes focados e registrar FAIL (tabelas/repositório ausentes)
  - Prova RED: `pnpm --dir apps/api exec vitest run test/db/migrations.spec.ts src/db/repositories/translation-jobs.repository.spec.ts` → exit 1, `2 failed` files, `7 failed | 11 passed (18)` (módulo `translation-jobs.repository.js` ausente, tabelas `translation_jobs`/`translation_lease` ausentes)
- [done] Step 3: Implementar migração, tipos, porta, repositório e provider Nest (`TRANSLATION_JOBS_REPOSITORY`)
  - Prova: `20261225000001_translation_jobs` cria as duas tabelas, índices e CHECK; `KnexTranslationJobsRepository` cobre enqueue/requestAgain/claimDue/complete/recoverExpired/lease/find/nextDueAt; `TRANSLATION_JOBS_REPOSITORY` registrado em `nest.providers.ts`
- [done] Step 4: Rodar focados + suíte relevante (`test/db`, `src/db/repositories`) e registrar GREEN
  - Prova: focados `35 passed (35)` em 2 arquivos; `test/db` + `src/db/repositories` `179 passed (179)` em 16 arquivos; ESLint e `tsc --noEmit` exit 0
- [done] Step 5: Atualizar `quality-baseline.json` e TODO; rodar quality/gate relevante
  - Prova: `node scripts/quality.mjs` → `QUALITY: PASS`; `node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green (player-contract/visual skipped); `quality-baseline.json` só registrou o crescimento de `nest.providers.ts`, `ports.ts`, `rows.ts`, `types.ts`
- [done] Step 6: Commit com caminhos explícitos e relatório `task-1-report.md`
  - Prova: commit `add translation jobs and lease tables` com caminhos explícitos; relatório em `.superpowers/sdd/2026-12-25-translation-control-plane/task-1-report.md`; sem push, merge ou deploy

## Fix round 1/5 — escopo do lease por run
- [done] Finding 1: `complete` libera o lease só quando `expires_at` bate com o `lease_expires_at` do job concluído (callback velho não apaga lease de run mais novo)
- [done] Finding 2: `renewLease` atualiza só o job running cujo `lease_expires_at` é a expiração antiga do lease renovado
- [done] Finding 3: reset por fingerprint novo de job running remove o lease do próprio run (escopado por `expires_at`), sem tocar lease de outro run
  - Prova RED: `pnpm --dir apps/api exec vitest run src/db/repositories/translation-jobs.repository.spec.ts` → exit 1, `3 failed | 18 passed (21)`
  - Prova GREEN: `pnpm --dir apps/api exec vitest run src/db/repositories/translation-jobs.repository.spec.ts test/db/migrations.spec.ts` → exit 0, `39 passed (39)`; `test/db src/db/repositories` → `183 passed (183)` em 16 arquivos; `node scripts/gate.sh` → exit 0, `GATE: PASS`, `2334 passed | 1 skipped` tests

# Translation control plane — Task 2: política pura de job (fingerprint, backoff, terminais, prioridade)

Plano: `docs/superpowers/plans/2026-12-25-translation-control-plane.md` (Task 2)

## Plan
- [done] Step 1: Escrever testes RED em `src/translation/translation.policy.spec.ts` (constantes, fingerprint, todos os outcomes/backoffs/terminais, todos os status em `shouldAcceptPlaybackRequest`)
- [done] Step 2: Rodar e registrar RED
  - Prova RED: `pnpm --dir apps/api exec vitest run src/translation/translation.policy.spec.ts` → exit 1, `Cannot find module './translation.policy.js'`
- [done] Step 3: Implementar `src/translation/translation.policy.ts` (funções puras, sem I/O)
  - Prova: `fingerprintOf`, `nextAfterOutcome` (no_space 15m/1h/6h/12h com cap, falha transitória 1m/10m e terminal na 3ª, `ok`/`skipped` terminais), `shouldAcceptPlaybackRequest` (todos os 6 status) e constantes exportadas
- [done] Step 4: Rodar focados + suíte da pasta `src/translation`, ESLint/tsc
  - Prova GREEN: `pnpm --dir apps/api exec vitest run src/translation` → exit 0, `12 passed (12)`; ESLint, `tsc --noEmit -p tsconfig.json --rootDir ../..`, Prettier e `node scripts/quality.mjs` (`QUALITY: PASS`) exit 0
- [done] Step 5: Commit com caminhos explícitos e relatório `task-2-report.md`
  - Prova: commit `feat(translation): add translation job policy` com `TODO.md` e os dois arquivos de `apps/api/src/translation/`; relatório em `.superpowers/sdd/2026-12-25-translation-control-plane/task-2-report.md`

# Translation control plane — Task 3: job service e enfileiramento no import e no playback

Plano: `docs/superpowers/plans/2026-12-25-translation-control-plane.md` (Task 3)

## Plan
- [done] Step 1: Escrever testes RED em `src/translation/translation.service.spec.ts`, reescrever `src/player/player.translation.spec.ts`, ajustar `src/player/player.service.spec.ts` e criar `src/queue/queue.events.spec.ts`
- [done] Step 2: Rodar focados e registrar RED
  - Prova RED: `pnpm --dir apps/api exec vitest run src/translation/translation.service.spec.ts src/player/player.translation.spec.ts src/player/player.service.spec.ts src/queue/queue.events.spec.ts` → exit 1 (módulo `translation.service.js` ausente; `QueueTranslationDispatcher` não é construtor; gancho pós-import ainda inexistente)
- [done] Step 3: Implementar `TranslationService`, `TranslationModule`, `QueueTranslationDispatcher` (sem `EVENT_PUBLISHER`), gancho best-effort no import e wiring
  - Prova: `TranslationService` usa `stat` + `fingerprintOf` + `repo.enqueue`/`findByPath` + `shouldAcceptPlaybackRequest`; `requestForPlayback` valida path absoluto, prioriza/enfileira/ignora terminal e nunca lança; `wake()` chama `TranslationWakePort` opcional e engole falha; `QueueEventService` enfileira por arquivo importado em try/catch; `AppModule` importa `TranslationModule` e `PlayerModule` liga `PLAYBACK_TRANSLATION_PORT` ao `QueueTranslationDispatcher`
- [done] Step 4: Rodar focados + suíte relevante (`src/translation`, `src/player`, `src/queue`, `src/importer`, `test/boot.spec.ts`) e registrar GREEN
  - Prova GREEN: focados `129 passed (129)` em 4 arquivos; `src/translation src/player src/queue src/importer` verde; `test/boot.spec.ts` `1 passed (1)`; ESLint/Prettier/`tsc --noEmit` exit 0
- [done] Step 5: Atualizar `quality-baseline.json`, TODO e rodar `node scripts/gate.sh`
  - Prova: `node scripts/quality.mjs` → `QUALITY: PASS`; `node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green (player-contract/visual skipped); baseline atualizado só nas linhas dos 5 arquivos alterados (`app.module.ts`, `player.module.ts`, `player.port.ts`, `queue.events.ts`, `queue.providers.ts`)
- [done] Step 6: Commit com caminhos explícitos e relatório `task-3-report.md`
  - Prova: commit `feat(translation): enqueue jobs from import and playback` com caminhos explícitos; relatório em `.superpowers/sdd/2026-12-25-translation-control-plane/task-3-report.md`; sem push, merge ou deploy

# Translation control plane — Task 5: `POST /api/v1/translator/cues` (live via AniDeck, prioridade sobre batch)

Plano: `docs/superpowers/plans/2026-12-25-translation-control-plane.md` (Task 5)

## Plan
- [done] Step 1: Escrever testes RED em `translation.controller.spec.ts`, `translator-executor.client.spec.ts` e `translation.scheduler.spec.ts`
  - Prova RED: `pnpm --dir apps/api exec vitest run src/translation/translation.controller.spec.ts src/translation/translation.scheduler.spec.ts` → exit 1, `16 failed | 22 passed (38)` (rota `/cues` 404, OPTIONS 404, JSON inválido com corpo Nest, 150 kb rejeitado pelo limite global 100 kb, >4 MiB com corpo Nest genérico, `noteLiveCue` ausente); `translator-executor.client.spec.ts` → exit 1, `1 failed | 11 passed (12)` (erro de rede não virava `TranslatorUnavailableError`)
- [done] Step 2: Implementar rota `POST/OPTIONS /api/v1/translator/cues`, parser JSON 4 MiB escopado à rota, CORS do translator, `TranslatorExecutorClient.cues` com erro de rede, `TranslationScheduler.noteLiveCue` e janela de 2 s
  - Prova: `translator-cues.http.ts` monta `express.json({limit: 4 MiB})` antes do parser global e mapeia `entity.too.large` → 413 `{error:'corpo grande demais', limit}` e JSON inválido → 400 `{error:'json invalido'}`; controller valida `cues` antes de chamar o cliente, chama `noteLiveCue` e encaminha status/body intactos (falha → 503 `model_not_loaded`); scheduler registra `lastLiveCueAt`, acorda o executor best effort, não despacha batch durante 2 s e reagenda o timer para o fim da janela
- [done] Step 3: Rodar focados e registrar GREEN
  - Prova GREEN: `pnpm --dir apps/api exec vitest run src/translation` → exit 0, `5 passed (5)` files / `83 passed (83)` tests; ESLint, Prettier e `tsc --noEmit` exit 0
- [done] Step 4: Atualizar `quality-baseline.json` (crescimento justificado de `main.ts`) e rodar `node scripts/gate.sh`
  - Prova: `node scripts/quality.mjs --update --force` registra `main.ts` (71 linhas/38 function lines/14 statements) e o novo `translator-cues.http.ts`; `node scripts/gate.sh` → `GATE: PASS`
- [done] Step 5: Commit com caminhos explícitos e relatório `task-5-report.md`
  - Prova: commit `feat(translation): route live cues through AniDeck`; relatório em `.superpowers/sdd/2026-12-25-translation-control-plane/task-5-report.md`

## Fix round 1/5 — CORS do preflight `/cues` não pode ser sombreado pelo CORS global
- [done] Finding 1: `enableCors` passa um delegate que pula `/api/v1/translator/cues` (POST e OPTIONS) devolvendo `{origin:false}` para o `cors`; as demais rotas mantêm `CORS_ORIGINS`/echo e `Vary: Origin`
  - Prova RED (com as fontes da correção revertidas via stash): `pnpm --dir apps/api exec vitest run test/cors.spec.ts` → `4 failed | 16 passed (20)` (OPTIONS sem `*`, POST com `Vary: Origin`)
  - Prova GREEN: `pnpm --dir apps/api exec vitest run test/cors.spec.ts src/translation` → `6 passed (6)` files, `103 passed (103)` tests; integração com `createTestApp` (enableCors real) cobre OPTIONS/POST com e sem `Origin`, allowlist `CORS_ORIGINS`, headers exatos e rota irmã ainda no CORS global
  - Gate: `node scripts/gate.sh` → exit 0, `GATE: PASS` (8/10 passos verdes; player-contract e visual pulados)

# Tauri 2 Linux client — shell fino para o AniDeck web remoto (spec 72)

Spec: `spec/72-tauri-linux-client.md`

## Plan
- [done] Step 1: Criar worktree/branch, spec 72 e plano no TODO
  - Prova: branch `feat/tauri-linux-client` em `/home/ravi/projects/.worktrees/anideck-tauri-linux`; `spec/72-tauri-linux-client.md` e esta seção commitados
- [done] Step 2: Preparar toolchain (rustup em `~/.cargo`/`~/.rustup`, `@tauri-apps/cli` no client) e checar libs de sistema
  - Prova: `rustc -V`, `cargo -V`, CLI Tauri `--version`; tamanho `du -sh` do toolchain; libs faltantes instaladas registradas
- [done] Step 3: Implementar projeto Tauri 2 em `client/` com URL runtime (`ANIDECK_URL` > `~/.config/anideck/desktop.json` > default) e validação
  - Prova: `cargo check`/`cargo test` do resolvedor de URL; `tauri.conf.json` com bundle deb/appimage e ícones
- [done] Step 4: Buildar binário release e pacote(s) instalável(is)
  - Prova: `npm run build` em `client/` exit 0; listar `client/src-tauri/target/release/bundle/` com tamanho e tempo medidos
- [done] Step 5: Smoke real sob `xvfb-run` com página local (log HTTP + screenshot/pixel)
  - Prova: `client/scripts/smoke.sh` exit 0; log mostra GET da WebView; pixel do screenshot confere com a página
- [done] Step 6: README do client, rodar `node scripts/gate.sh` e `format:check`, preencher Result da spec
  - Prova: `GATE: PASS`; `format:check` exit 0; Result com números medidos
- [done] Step 7: Commits locais com paths explícitos e limpeza de `target/`
  - Prova: `git log --oneline main..HEAD`; `git status --short` limpo; sem push/merge/deploy/tag

## Follow-up reviewer (spec 72) — P2 smoke flaky, P3 spec numbers, P3 aviso de config

- [done] Step 1: Corrigir servidor Python do `smoke.sh` (sem `getfqdn`, espera >10 s, diagnóstico com `server.out`/`server.err`)
  - Prova: servidor sobe em <1 s; `bash -n client/scripts/smoke.sh`; 5 execuções seguidas PASS com tempos registrados
- [done] Step 2: Corrigir números do gate no Result da spec (total real) e usar caminho resolvido no aviso de config
  - Prova: `npm run test:url` verde (inclui teste do label XDG); Result com total real 200 arquivos / 2440 testes
- [done] Step 3: Rebuild dos pacotes se o binário mudar, copiar para `client/dist/`, limpar `target/` e rodar `node scripts/gate.sh` + `git diff --check`
  - Prova: `GATE: PASS`, `git diff --check` vazio, `target/` removido
- [done] Step 4: Commit local com paths explícitos e atualizar evidências
  - Prova: `git log --oneline -1`; `git status --short` limpo; sem push/merge/tag

# Tauri 2 Android client — setup reproduzível do host e scripts (spec 73)

Spec: `spec/73-tauri-android-client.md`

## Plan
- [done] Step 1: Criar worktree/branch `feat/tauri-android-setup` a partir de `55682092` e registrar este plano
  - Prova: worktree `/home/ravi/projects/.worktrees/anideck-tauri-android` na branch `feat/tauri-android-setup` (`git log --oneline -1` = `55682092`); seção adicionada ao `TODO.md`
- [done] Step 2: Escrever `spec/73-tauri-android-client.md` (objetivo arm64, escopo, owner paths, decisão do emulador x86_64 sem KVM, aceite verificável, riscos)
  - Prova: `spec/73-tauri-android-client.md` criado com decisão ABI `arm64-v8a` + `x86_64`, AVD x86_64 API 35 sem KVM (`-no-accel`/`swiftshader_indirect`), critérios A1–A5/B1–B5 e riscos
- [done] Step 3: Implementar `client/scripts/android-env.sh`, `client/scripts/android-setup.sh` (status/install/jdk/rust/avd-create/emulator-start/emulator-stop) e `client/scripts/android-build.sh` (init/build/apk/install/launch), idempotentes e sem segredo
  - Prova: `bash -n` exit 0 nos três scripts; `client/scripts/android-setup.sh status` local exit 0; `android-setup.sh rust`/`jdk` exit 0 só lendo estado existente; `android-build.sh build`/`init` sem client falham exit 1 com mensagem clara
- [done] Step 4: Criar `client/README.md` com seção Android e adicionar entradas de artefatos Android ao `.gitignore`
  - Prova: README com pré-requisitos, subcomandos, URL/IP do AniDeck, `adb install -r`, aviso cleartext/clipboard/HLS; `.gitignore` com `client/src-tauri/target/`, saídas Gradle, `local.properties`, `*.apk`/`*.aab`/`*.keystore`
- [done] Step 5: Validar `bash -n`, `git diff --check`, `pnpm -s format:check` e `node scripts/gate.sh` (`GATE: PASS`)
  - Prova: `bash -n` exit 0 nos 3 scripts; `git diff --check` limpo; `pnpm -s format:check` exit 0 (`All matched files use Prettier code style!`); `node scripts/gate.sh` exit 0 `GATE: PASS` 8/10 steps (domain 7 files/51 tests, event-hub 6/39, indexers 29+1 skipped/832+1, api 199+1 skipped/2439+1, web 105/1578); `pgrep -af qemu-system` vazio; install/avd/emulator não executados por esta frente
- [done] Step 6: Commits locais com paths explícitos na branch `feat/tauri-android-setup`, preencher Result da spec
  - Prova: commit `999334c9 feat(client): add reproducible Android setup scripts and spec` (7 arquivos explícitos); `git status --short` limpo; sem push/merge/deploy/tag; `pgrep -af qemu-system` vazio; Result da spec 73 preenchido com números medidos

## Follow-up Android: APK debug, emulador e release `client-v0.1.0` (spec 73)

Plano autorizado explicitamente pelo operador para esta frente: após validar, empilhar commits na
`main` (merge ff-only/rebase sobre a `main` atual, sem force push), push `origin main`, tag
`client-v0.1.0` no commit publicado, push da tag e prerelease GitHub com o APK debug.

- [done] Step A: Integrar/buildar client na worktree `anideck-tauri-android-build` (`npm ci`, `android-setup.sh status`, `android-build.sh init` + `build`); ajustar `android-env.sh` para achar JDK 21 Temurin local (`~/.local/share/jdk21`, exigindo `javac`) e `emulator-start` para TCG (`-accel off` + `ANDROID_I_WANT_MY_TCG=yes`); fonte de URL Android via build-time `option_env!("ANIDECK_URL")` (precedência runtime > config > build > default) e cleartext debug do template Tauri (`true` debug / `false` release)
  - Prova: `npm ci` exit 0; JDK `/home/ravi/.local/share/jdk21` 21.0.13.1 com `javac`; `init` exit 0 com `gen/android`; `npm run test:url` 11 passed (3 testes novos de `resolve_sources`, RED inicial de compilação → GREEN); `cargo` crate com lib `anideck_lib` (`staticlib/cdylib/rlib`) e `mobile_entry_point` em `lib.rs`; `init`/build inicial exit 0
- [done] Step B: Provar o APK (tamanho, tempo de build, `unzip -l` com `lib/arm64-v8a/*.so` e `lib/x86_64/*.so`, `aapt2 dump badging` com package/ABIs/minSdk)
  - Prova: APK final `app-universal-debug.apk` **256.546.677 B**, sha256 `51d9779bb64de7c5fdb5103d60c1b7ae903f3f517024ce1443f1edd06b4fbe7c`; build frio inicial 155 s (URL marcadora `10.0.2.2:8765`), rebuild final com `ANIDECK_URL=http://192.168.1.12/` em 7 s incremental após limpar `outputs/apk` (rebuild sujo tinha 381 MB com bloco órfão de ~124,8 MB); `lib/arm64-v8a/libanideck_lib.so` 124.457.448 B e `lib/x86_64/libanideck_lib.so` 124.828.096 B; `aapt2`: `com.ravileal.anideck`, versionCode 1000, versionName 0.1.0, minSdk 24, targetSdk 37, native-code `arm64-v8a x86_64`, launchable `.MainActivity`; strings nas duas libs com `ANIDECK_URLhttp://192.168.1.12/`
- [done] Step C: Subir AVD headless (helper/`emulator-start`), esperar boot, `adb install -r`, abrir app, coletar `pidof`, `dumpsys activity`/logs e screenshot
  - Prova: AVD existente `anideck_nodev_api35` (Android 15 x86_64; única imagem instalada `android-35/default/x86_64`, sem `avd-create`); boot `emulator-start` com `swiftshader_indirect` 247 s e boot final com `swangle -cores 2 -memory 3072 -accel off -no-snapshot` **158 s**; `adb install -r` final `Success` em **141 s**; `pm list packages` = `package:com.ravileal.anideck`; launch com `pid=2449` e `topResumedActivity=com.ravileal.anideck/.MainActivity`; **limitação**: screenshot `/tmp/opencode/android-final-1.png` é só frame branco e o logcat mostra crash determinístico do renderer WebView 124 sob TCG (`SIGTRAP` code 128 em `libwebviewchromium.so+0x17971cc`, snapshot checksum V8), reproduzido em 3 configs de GPU/cores e com flags `--no-sandbox`/disable-features/`--js-flags=--no-verify-snapshot-checksum`; app morre ~40–60 s após o GET; prova visual legível pendente de KVM/celular real
- [done] Step D: Prova HTTP + visual no servidor de teste/AniDeck acessível, medir tempo de abertura e descrever o provado
  - Prova: prova marcadora inicial com `ANIDECK_URL=http://10.0.2.2:8765/` registrou GETs da WebView no servidor marcador (`/tmp/opencode/android-marker/access.log`); APK final com URL de produção: nginx `anime2-nginx` registrou em `03:50:45Z` `"GET / HTTP/1.1" 200 966` de `192.168.1.12` com UA `Mozilla/5.0 (Linux; Android 15; ... wv) ... Chrome/124.0.6367.219 Mobile Safari/537.36` após **35 s** do `am start` (segundo launch 304 em `03:53:35Z`); produção responde `http://192.168.1.12/` (porta 80) e `8482` recusa conexão; screenshot legível não atingido pela limitação TCG registrada na spec 73 (B4 parcial)
- [done] Step E: Fechar (TODO + spec 73 Result, `bash -n`, gate, `format:check`, `git diff --check`, commits explícitos, rebase sobre a `main` atual preservando `f32a9f70`/`d91b2b68`, push `main`, tag/release `client-v0.1.0`, parar emulador e confirmar `qemu-system` vazio)
  - Prova: `bash -n client/scripts/android-*.sh` exit 0; `git diff --check` limpo; `pnpm -s format:check` exit 0; `node scripts/gate.sh` `GATE: PASS`; `pgrep -af qemu-system` vazio; servidor marcador encerrado (porta 8765 fechada); `/data/local/tmp/webview-command-line` removido; tag `client-v0.1.0` e prerelease `https://github.com/ravileal/AniDeck/releases/tag/client-v0.1.0` com assets `AniDeck-0.1.0-android-debug.apk` e `.sha256`; `latest` e releases v1.x intocadas; `git status --short` limpo

# Backdrop das Configurações nas telas da TV (spec 74)

Spec: `spec/74-settings-backdrop.md`

## Plan
- [done] Step 1: Criar worktree/branch, spec 74 e este plano no TODO
  - Prova: worktree `/home/ravi/projects/.worktrees/anideck-settings-backdrop`, branch `feat/settings-backdrop` a partir de `main`; `spec/74-settings-backdrop.md` criado
- [done] Step 2: Escrever testes RED (`TvSettingsBackdrop.test.tsx`) para rotas cobertas, loading/vazio/erro, 404, exclusões e CSS
  - Prova: `TvSettingsBackdrop.test.tsx` com 10 testes (camada em `/`, loading/vazio/erro, `/season`, 404, negativas `/logs`, `TvDetailShell`, `/play`, CSS/componente, determinismo)
- [done] Step 3: Rodar o teste novo e registrar RED pelos motivos certos
  - Prova RED: `pnpm -s exec nx test web -- src/tv/TvSettingsBackdrop.test.tsx` → exit 1, `7 failed | 3 passed (10)` (camada ausente nas rotas cobertas; `tvBackdrop.css`/`TvBackdrop.tsx` ausentes)
- [done] Step 4: Implementar `TvBackdrop.tsx`/`tvBackdrop.css` e integrar em `TvShellPage` (exceto `/logs`)
  - Prova GREEN: `TvSettingsBackdrop.test.tsx` → `10 passed (10)`; `TvShellPage.tsx` renderiza `<TvBackdrop />` após o splash e só fora de `/logs`
- [done] Step 5: Rodar focados + `node scripts/gate.sh` + `pnpm -s format:check`
  - Prova: focados 10 arq./451 testes verdes; `pnpm -s format:check` exit 0; `node scripts/gate.sh` exit 0 `GATE: PASS` (8/10 steps; web `106` arquivos/`1588` testes); `quality-baseline.json` só com `TvShellPage.tsx` `lines` 136/`functionLines` 46
- [done] Step 6: Rodar `pnpm visual` e tratar baseline se necessário
  - Prova: `tv.spec.ts` 4/4 viewports PASS; `logs.spec.ts@1920` 3/3 PASS; `tv-season@1920` boxes idênticos (só contagem offToken branco +1 pré-existente, camada com border 0/token bg); falhas pré-existentes nomeadas em `/tv/anilist`, `/tv/series` e `/nao-existe`; baseline e tolerâncias intocados
- [done] Step 7: Validar contra `web-design-guidelines` e commitar com paths explícitos
  - Prova: camada `aria-hidden`, sem foco/handlers/texto, `pointer-events: none`, sem animação/overflow; prints 1920 revisados; commit local com paths explícitos (sem push/merge/deploy)

# AppImage Linux autocontido para HLS/MSE (plugins GStreamer + scanner, spec 75)

Spec: `spec/75-appimage-gstreamer.md`

## Plan
- [done] Step 1: Investigar empacotamento Tauri 2.13.1, AppRun/AppDir e versões GStreamer; registrar plano/spec
  - Evidência: `spec/75` criado; `spec 75` + esta seção; host `gst-plugins-good` instalado com registro em `/tmp/opencode/appimage-gst-evidence/host-packages.log`
- [done] Step 2: Implementar lista mínima de plugins (`client/scripts/gstreamer-plugins.list`), `client/scripts/build-linux.sh` e `bundleMediaFramework` no `tauri.conf.json`
  - Prova: `bash -n` OK; `npm run build` em 105 s gerou AppImage 120.822.264 B (115,23 MiB; +7,06 MiB vs 113.420.792 B anterior), `.deb` 3.122.896 B, binário 11.275.616 B; staging 19 plugins 3.193.320 B + helpers 521.928 B; AppDir final 19 plugins 3.638.803 B + `libgsttauriasset.so` 208.129 B (20 `.so` = 3.846.932 B), scanner 19.609 B + ptp-helper 514.057 B (533.666 B); `ldd`/`patchelf` sem lib GStreamer/GLib/codec/Pulse fora do AppDir
- [done] Step 3: Implementar `client/scripts/appimage-hls-smoke.sh` (probe local + HLS fMP4 ffmpeg + plugins do host neutralizados)
  - Prova: GREEN no AppImage novo (exit 0; isTypeSupported avc1.42E01E/64001f/mp4a.40.2 true, Hls true, currentTime 0,471952→1,275649, readyState 4, sem erro GStreamer; log/JSON/screenshot); RED no AppImage anterior (exit 1, appsink/autoaudiosink not found); binário cru e `.deb` extraído exit 0 com host e binário cru exit 1 neutralizado; evidências em `/tmp/opencode/appimage-gst-evidence/`
- [done] Step 4: Atualizar `client/README.md`, Result da spec 75 e evidências
  - Prova: README com pré-requisito/build/plugins/tamanho/smoke/riscos; Result com números medidos; `client/dist/` atualizado com AppImage, `.deb` e binário (ignorados)
- [done] Step 5: Validações finais e commits locais explícitos
  - Prova: `bash -n` OK; `PATH="$HOME/.cargo/bin:$PATH" npm run test:url` 8 passed; `node scripts/gate.sh` `GATE: PASS`; `pnpm -s format:check` OK; `git diff --check` limpo; smoke base no AppImage novo PASS (pixel `#123456`); commits locais com paths explícitos; sem push/merge/deploy/tag


## Follow-up reviewer (spec 75, HEAD ae622620)

- [done] Step 6 (P2): Corrigir detecção de `hide_host` em `client/scripts/appimage-hls-smoke.sh` para testar `unshare -rm true` (sem caminho fixo), filtrar diretórios existentes no `isolate.sh` (globs multiarch) e diferenciar no log/relatório `hide_host=1` ativo vs `hide_host=0` indisponível
  - Prova: `bash -n` OK; smoke no AppImage existente com unshare real exit 0, `hide_host=1 (unshare -rm ativo)`, `isTypeSupported` true, `currentTime` 0,470586→1,274257, `readyState=4`, screenshot 1400x900; PATH simulado com `unshare` fake (aceita `-rm true`, falha no probe antigo `sh -c mount /usr/lib/gstreamer-1.0`): exit 0 `hide_host=1`; `unshare` fake fail: exit 0 `hide_host=0 (unshare -rm indisponível; somente env)`; `isolation.log` salvo em `HLS_SMOKE_OUT`; evidências `p2-real-unshare`, `p2-fake-unshare-ok`, `p2-fake-unshare-fail` em `/tmp/opencode/appimage-gst-evidence/`
- [done] Step 7 (P3): Separar números de staging vs AppDir após `patchelf` em `spec/75-appimage-gstreamer.md`, `client/README.md` e `TODO.md` (staging 19 plugins 3.193.320 B / helpers 521.928 B; AppDir 19 plugins 3.638.803 B / 20 `.so` 3.846.932 B / helpers 533.666 B)
  - Prova: medição `stat` no staging (`~/.cache/anideck-gstreamer-bundle`) e no AppDir (`/var/tmp/cargo-target/release/bundle/appimage/AniDeck.AppDir`): staging 19 `.so` 3.193.320 B / helpers 521.928 B; AppDir 19 `.so` 3.638.803 B / 20 `.so` 3.846.932 B / helpers 533.666 B; valores corrigidos em `spec/75`, `client/README.md` e `TODO.md`
- [done] Step 8: Validações finais e commit local explícito sem push/merge/tag
  - Prova: `bash -n` OK; `git diff --check` limpo; `pnpm -s format:check` OK; `PATH="$HOME/.cargo/bin:$PATH" npm run test:url` 8 passed; código do app não mudou (gate dispensado conforme pedido); novo commit local com paths explícitos; sem push/merge/tag

# APK Android 0.1.1 com ícone AniDeck e URL DNS local (spec 77)

Spec: `spec/77-android-icon-dns.md`

## Plan
- [done] Step 1: Criar worktree `anideck-android-icon-dns`/branch `feat/android-icon-dns`, spec 77 e este plano
  - Prova: worktree em `/home/ravi/projects/.worktrees/anideck-android-icon-dns` sobre `c399c920`; `spec/77-android-icon-dns.md` criado
- [done] Step 2: Subir versão do client para 0.1.1 (`package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock`, `tauri.conf.json`)
  - Prova: `0.1.1` em `client/package.json` (root), `client/package-lock.json` (root e `packages[""]`), `Cargo.toml`, `Cargo.lock` (pacote `anideck-desktop`) e `tauri.conf.json`; fallback de nome no `appimage-hls-smoke.sh` aceita 0.1.1 e 0.1.0
- [done] Step 3: Criar `client/scripts/android-icons.sh` (fonte oficial + `tauri icon`), regerar ícones desktop e integrar ao `android-build.sh` (`init`/`build`)
  - Prova: `bash -n` exit 0; dois runs consecutivos com hashes idênticos nos 26 arquivos (`diff` vazio); ícones desktop novos 2.488/18.698/55.183/149.576 B; `gen/android` com 15 PNGs de mipmap + `mipmap-anydpi-v26/ic_launcher.xml` + `values/ic_launcher_background.xml` (`#0B1422`); foreground adaptativo reduzido a 62% centrado; `gen/android` apagado + `init` (3 s) + `build` (21 s) reproduziu o APK com mesmo sha256
- [done] Step 4: Buildar APK debug universal com `ANIDECK_URL=http://anideck.ravipc-cachy.local/` após limpar `outputs/apk`
  - Prova: `android-build.sh build` exit 0; APK `client/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk` **256.691.225 B** (244,80 MiB), sha256 `e499db323f1f1ae9224a9517ebec231c96520f4d8822298e8a1cc7c4caf72308`; cópia ignorada `client/dist/AniDeck-0.1.1-android-debug.apk` + `.sha256` com mesmo hash; rebuild pós-teste de URL manteve o hash; tempos 31 s inicial / 15 s limpo / 10 s incremental / 21 s pós-init fresco
- [done] Step 5: Provar ícone (aapt2/unzip/hash vs saída `tauri icon`, PNG de conferência), URL embutida nas duas ABIs e cleartext debug; `curl` read-only no DNS local
  - Prova: 15 PNGs extraídos do APK (`res/mipmap-*-v4/...`) com sha256 idêntico aos 15 gerados em `gen/android/app/src/main/res` (ex.: `xxxhdpi/ic_launcher.png` `e816d0c1...`, foreground `ef2cf93b...`); `aapt2 badging`: `com.ravileal.anideck`, versionCode `1001`, versionName `0.1.1`, label `AniDeck`, application-icon `res/mipmap-anydpi-v26/ic_launcher.xml`, minSdk 24, targetSdk 37, native-code `arm64-v8a x86_64`; manifest `usesCleartextTraffic=true`; libs 124.458.128 B (arm64) e 124.918.704 B (x86_64); strings `ANIDECK_URLhttp://anideck.ravipc-cachy.local/` 1× em cada ABI; `curl` `/health` 200 e `/` com título AniDeck; PNGs `/tmp/opencode/android-icon-apk-launcher.png`, `android-icon-apk-foreground.png`, `android-icon-compare.png`; evidências `/tmp/opencode/android-011-evidence/`
- [done] Step 6: Validar (`bash -n`, `npm run test:url`, `git diff --check`, `pnpm -s format:check`, `node scripts/gate.sh`) e atualizar README/spec 73/spec 77/TODO
  - Prova: `bash -n` nos 5 scripts Android exit 0; `npm run test:url` 12 passed (novo `accepts_lan_dns_hostname_with_hyphens`); `git diff --check` limpo; `pnpm -s format:check` exit 0; `node scripts/gate.sh` exit 0 `GATE: PASS` 8/10 steps; README, spec 73 e spec 77 atualizados com números medidos
- [done] Step 7: Commits explícitos, merge ff-only na `main`, push `main`, tag `client-v0.1.1`, release com APK+sha256, limpar worktree/branch
  - Prova: commit `b4ecf3ae feat(client): add AniDeck Android icons and DNS-local 0.1.1 release` (17 caminhos explícitos); merge ff-only `main` `c399c920..b4ecf3ae`, push `origin main`; `git ls-remote origin refs/heads/main 'refs/tags/client-v0.1.1*'` = `b4ecf3aeb13d6492c112e14561766e3b7cebba66` em ambos; `gh release view client-v0.1.1` = prerelease `https://github.com/ravileal/AniDeck/releases/tag/client-v0.1.1`, `targetCommitish b4ecf3ae`, assets `AniDeck-0.1.1-android-debug.apk` (256.691.225 B, digest `sha256:e499db32...`) e `.sha256`; `client-v0.1.0` e `latest` intocadas; worktree/branch local removidas; `pgrep -af qemu-system` vazio

# APK Android 0.1.2: permissão de rede local em runtime + ícone adaptativo corrigido (spec 78)

Spec: `spec/78-android-local-network-icon.md`

## Plan
- [done] Step 1: Criar worktree `anideck-android-local-network`/branch `fix/android-local-network`, spec 78 e este plano
  - Prova: worktree em `/home/ravi/projects/.worktrees/anideck-android-local-network` sobre `2e61d1fd`; `spec/78-android-local-network-icon.md` criado
- [done] Step 2: Corrigir `android-icons.sh` (background do canto da arte `#0B1422`, `ic_launcher_round.xml` adaptativo) e adicionar `android-verify.sh` com regressão medida no APK 0.1.1
  - Prova: `android-verify.sh` no APK 0.1.1 exit 1 com 9 falhas (fundo `#ffffffff`, sem round/roundIcon, dex sem ACCESS_LOCAL_NETWORK/retryWebViewLoad/métodos únicos do fluxo/diálogo, versão); `gen/android` PASS; `bash -n` exit 0
- [done] Step 3: Criar template `client/android/MainActivity.kt.template` + `android-patch.sh` (permissão runtime API 37/Android 16 com fallback, diálogo de negação, reload após concessão) e manifest (ACCESS_LOCAL_NETWORK + roundIcon), integrando em `android-build.sh init`/`build`
  - Prova: `gen/android` apagado + `init` + `build` (25 s) compilou o Kotlin e preservou patch/ícones; `android-verify.sh` PASS; hash agregado `09cc8e6a...` igual antes/depois de `init` repetido; patch idempotente
- [done] Step 4: Subir versão do client para 0.1.2 (`package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock`, `tauri.conf.json`)
  - Prova: `0.1.2` nos cinco arquivos; `npm run test:url` 12 passed
- [done] Step 5: Buildar APK debug universal com `ANIDECK_URL=http://anideck.ravipc-cachy.local/` e provar APK (manifesto, dex com request/reload, background `#0B1422`, roundIcon, URL embutida, ABIs, versão, tamanho, sha256)
  - Prova: `android-verify.sh` no APK PASS; APK 256.671.062 B, sha256 `ffaa875141833bd18fea9c3d7748e57d35188381f04c4a70897d510cfe11df40`, versionCode 1002/versionName 0.1.2, ABIs arm64-v8a+x86_64, URL 1× em cada lib; cópia `client/dist/` + `.sha256` conferida
- [done] Step 6: Atualizar docs/spec 73/spec 78/TODO, rodar `bash -n`, `node scripts/gate.sh`, `pnpm -s format:check`, `git diff --check`, `npm run test:url`
  - Prova: `bash -n`/`git diff --check`/`format:check` exit 0, `GATE: PASS` (8/10, player/visual pulados), `test:url` 12 passed; Result com números medidos e limitação de aparelho explícita
- [done] Step 7: Commits explícitos, reviewer read-only, merge ff-only na `main`, push `main`, tag/release `client-v0.1.2` (prerelease com APK+sha256), limpar worktree/branch e conferir `qemu-system` vazio
  - Prova: commit `8ed2b63d` na `main`/tag `client-v0.1.2` (`git ls-remote`); reviewer read-only sem bloqueantes após 2 ajustes aplicados (verify de MainActivity instalada, marcadores únicos, magick só no Android); `gh release view client-v0.1.2` prerelease com APK 256.671.062 B digest `sha256:ffaa875141833bd18fea9c3d7748e57d35188381f04c4a70897d510cfe11df40` + `.sha256`; `client-v0.1.0`/`client-v0.1.1` digests inalterados; `pgrep -af '[q]emu-system'` vazio

# Centralização do EP por teclado/TV vs ponteiro (spec 76)

Spec: `spec/76-episode-pointer-centring.md`

## Plan
- [done] Step 1: Criar worktree/branch, spec 76 e este plano no TODO
  - Prova: worktree `/home/ravi/projects/.worktrees/anideck-episode-centre-pointer`, branch `fix/episode-centre-pointer` a partir de `main` `c399c920`; `spec/76-episode-pointer-centring.md` criado
- [done] Step 2: Investigar causa (pointerdown no botão sobe ao card; `useSeriesCentre` centraliza todo `focused`) e escrever testes RED (botão de ação, card inteiro pointer, setas/centralização, resize/pageshow, media-item e plain)
  - Prova: causa confirmada em `ActionButton` (só `click` parava propagação, `pointerdown` subia ao `MediaItemCard`) e `useSeriesCentre` (efeito em todo `focused`); RED `pnpm -s exec vitest run src/tv/TvSeriesPage.test.tsx src/tv/episode/EpisodeCard.test.tsx -t "spec 76"` → `9 failed | 1 passed` (setas passou como regressão; 9 novos falharam por `pointerdown` vazando/scroll mudando)
- [done] Step 3: Implementar origem ponteiro vs teclado em `useSeriesRing` e stopPropagation em `ActionButton`/`plain`
  - Prova: GREEN focado `10 passed` (dois arquivos); `useSeriesRing` marca `pointerFocus` em `focusByPointer`/`activateByPointer` e `useSeriesCentre` só chama `centreFocused` fora de foco-ponteiro; `ActionButton` e `plain` param `pointerdown`/`click`
- [done] Step 4: Rodar focados, `node scripts/gate.sh`, `pnpm -s format:check`, `git diff --check`, validar `web-design-guidelines`
  - Prova: focado spec 76 `11 passed | 293 skipped`; `node scripts/gate.sh` → `GATE: PASS` (8/10 steps; `web` 106 arquivos / 1599 testes passed; player-contract sem player; visual/tv-nav/tv-anim sem `VISUAL=1`); `pnpm -s quality` → `QUALITY: PASS` (baseline intocado, sem `--force`); `pnpm -s format:check` OK; `git diff --check` OK; diff revisado contra `web-design-guidelines` sem quebra de a11y/foco
- [done] Step 5: Atualizar spec 76/TODO com números medidos e commit local explícito sem push/merge/deploy
  - Prova: `spec/76-episode-pointer-centring.md` com decisão/owner paths/Result medido; commit local com paths explícitos (worktree `fix/episode-centre-pointer`); sem push/merge/deploy/tag

# Follow-up spec 76 — P1 (teclado não executa subfoco escondido de EP não focado) e P3 (revisão)

Spec: `spec/76-episode-pointer-centring.md`

## Plan
- [done] Step 1: Rebase sobre `main` `2e61d1fd` preservando seções da spec 76 e spec 77/Android no TODO/docs
  - Prova: branch `fix/episode-centre-pointer` em `cfd86891` sobre `2e61d1fd`; conflito em `TODO.md` resolvido mantendo spec 77/Android e spec 76
- [done] Step 2: Escrever testes RED P1 (Excluir/Cancelar em EP não focado: armado/confirmação visível, Enter ignora subfoco escondido e não chama DELETE/cancel, segundo clique de ponteiro confirma; Enter/ArrowRight seguem anel; regressão de teclado em EP focado) e P3.1 (`rowCount` volta a centralizar após foco por ponteiro)
  - Prova RED: `pnpm -s exec vitest run ... -t "spec 76"` (4 arquivos) → `7 failed | 22 passed | 293 skipped (322)`; falhas certas em `useSeriesCentre` (rowCount), `useRowSubfocus.keyboard` (Enter/ArrowRight escondido) e `TvSeriesPage` P1 (4 casos); segundo clique de ponteiro e teclado focado passaram como regressão
- [done] Step 3: Implementar guard de teclado no `useRowSubfocus` exigindo que o subfoco pertença à linha focada pelo anel; manter UX de ponteiro e limpeza por mudança de anel
  - Prova: `visibleEntry` exige `focused.row === episodeRow` e `entry.key === rowAt(focused.index)?.key`; entrada escondida é descartada (`leave` + `disarmDelete`) sem consumir a tecla; `useSeriesRing` liga `disarmDelete`; `SubfocusScreenFields` compartilhado em `subfocusScreen.ts`; GREEN focado `29 passed | 293 skipped (322)`
- [done] Step 4: Implementar P3.1 no `useSeriesCentre` (suprimir centralização só na mudança de foco por ponteiro; `rowCount`/`resize`/`pageshow` continuam centralizando)
  - Prova: `useSeriesCentre` rastreia `lastRowCount`; `useSeriesCentre.test.ts` 2 passed (rowCount centraliza após foco por ponteiro; resize/pageshow continuam)
- [done] Step 5: Ampliar P3.2 em `EpisodeCard.test.tsx` (handlers não-alvo zerados no media-item; todas as ações oferecidas pelo plain sem vazar ao card)
  - Prova: `expectOnly` no media-item (alvo 1×, demais 7 handlers 0×) nos 5 cantos; plain cobre `play/download/cancel/delete/monitor/info/retry` com card handlers 0×; 12 testes spec 76 do arquivo passed
- [done] Step 6: Rodar focados + `node scripts/gate.sh` (`GATE: PASS`) + `pnpm -s format:check` + `git diff --check`; revisar `web-design-guidelines` se houver UI
  - Prova: seis arquivos `329 passed (329)`; `node scripts/gate.sh` → `GATE: PASS` (8/10 steps; `web` 108 arquivos/1617 testes passed; player-contract sem player; visual/tv-nav/tv-anim sem `VISUAL=1`); `pnpm -s quality` → `QUALITY: PASS` sem `--force` (baseline intocado, sem novo clone); `pnpm -s format:check` OK; `git diff --check` OK; sem mudança visual/CSS (a11y/foco preservados)
- [done] Step 7: Atualizar spec 76/TODO com números medidos; commit local com paths explícitos; worktree limpa; sem push/merge/deploy/tag
  - Prova: `spec/76-episode-pointer-centring.md` com seções follow-up P1/P3 e Result medido; commit local com paths explícitos; worktree limpa; sem push/merge/deploy/tag

# Follow-up spec 76 — P2 (estado escondido engolia Escape/voltar/↑ no mesmo evento)

Spec: `spec/76-episode-pointer-centring.md`

## Plan
- [done] Step 1: Rebase sobre `main` `2515ddc3` preservando TODO/docs da spec 76, 77 e 78
  - Prova: `git rebase 2515ddc3` aplicou os 2 commits da branch; conflito em `TODO.md` resolvido mantendo spec 77/78 Android + spec 76; `git status --short` limpo
- [done] Step 2: Escrever testes RED P2 (current() nulo no subfoco escondido; Escape/voltar e ↑ primeira pressão após clique escondido; regressões com subfoco visível; plain stopPropagation)
  - Prova RED: filtro `spec 76` em 6 arquivos → `11 failed | 24 passed | 300 skipped (335)`; falhas certas em `TvSeriesPage` P2 (3: Escape/voltar/↑ engolidos), `useRowSubfocus.keyboard` (current() devolvia entry escondido) e `EpisodeCard` plain (7 ações vazando pointerdown/click ao pai); regressões visíveis Escape/↑ passaram
- [done] Step 3: Corrigir na fonte `useRowSubfocus` (current()/visibleEntry com o mesmo critério de visibilidade e limpeza síncrona de refs em leave/clear) e revisar todos os leitores de current()
  - Prova: `visibleSubfocus` em `subfocusScreen.ts` é regra única para `visibleEntry` e `current()` (null para estado escondido); `clear`/`leave` limpam `entryRef.current` sincronamente; leitores revisados (`useSeriesScreen.ts:137`, `useSeriesRing.ts:183`, `useSeriesActivate.ts:102`) usam o mesmo `current()`; GREEN focado `35 passed | 300 skipped (335)`; seis arquivos `335 passed (335)`
- [done] Step 4: Alinhar `plain.tsx` com stopPropagation em pointerdown/click e pinar no teste
  - Prova: botões plain chamam `stopAndRun`/stopPropagation em pointerdown e click; `plain.tsx` 177 linhas (baseline preservado); 7 casos plain passam sem vazar ao pai
- [done] Step 5: Rodar focados + `node scripts/gate.sh` (`GATE: PASS`) + `pnpm -s quality` + `pnpm -s format:check` + `git diff --check`
  - Prova: `node scripts/gate.sh` → `GATE: PASS` (8/10 steps verdes; player-contract sem player; visual/tv-nav/tv-anim sem `VISUAL=1`); `pnpm -s quality` → `QUALITY: PASS` sem `--force` (1011 arquivos, duplicação 0,31%); `pnpm -s format:check` OK; `git diff --check` OK; focados 6 arquivos `335 passed (335)`
- [done] Step 6: Atualizar spec 76/TODO com números medidos; commit local com paths explícitos; worktree limpa; sem push/merge/deploy/tag
  - Prova: update de `spec/76-episode-pointer-centring.md` (Resultado P2/P3.3) e deste bloco; commit local com paths explícitos; `git status --short` limpo; sem push/merge/deploy/tag

# Backdrop fixo como fundo efetivo do shell (spec 80, emenda da 74)

Spec: `spec/80-fixed-shell-backdrop.md`. Causa: a camada dinâmica do card/poster focado cobria a
camada fixa `tv-settings-backdrop` com `opacity: 1` em `/` e `/season`; decisão do operador é que o
backdrop fixo das Configurações seja o fundo efetivamente visível nessas rotas, preservando os
backdrops próprios de `/series/:id`, `/anilist/:id`, `/play` excluído e `/logs` canônico.

## Plan
- [done] Step 1: Criar worktree/branch, spec 80, emenda explícita na spec 74 e este plano
  - Prova: worktree `/home/ravi/projects/.worktrees/anideck-fixed-backdrop`, branch `fix/fixed-shell-backdrop`; `spec/80-fixed-shell-backdrop.md`, emenda na spec 74 e TODO atualizados
- [done] Step 2: Escrever/ajustar testes RED (TvSettingsBackdrop, TvShelfPage, TvSeasonPage, TvShellPage) e registrar falhas
  - Prova: testes atualizados para o contrato da spec 80 (camada fixa única/visível em `/` e `/season`, ausência de camadas dinâmicas; preservação em `/series/:id` e `/anilist/:id`; `/logs` e `/play` sem camada fixa); reviewer read-only apontou ausência do estado vazio de `/season`, coberto com loading → status «Nenhum anime nesta temporada.»
- [done] Step 3: Remover backdrop dinâmico do shelf/temporada em JSX, hooks e CSS, mantendo foco/anel/scroll
  - Prova: removidos `useShelfBackdrop.ts` e `usePosterBackdrop.ts`, JSX dinâmico de `TvShelfPage`/`SeasonView`, regras `.tv-shelf-backdrop`/`.tv-season-backdrop`; foco/anel/scroll preservados (162 testes focados verdes)
- [done] Step 4: GREEN focado + validações (`node scripts/gate.sh`, `pnpm -s format:check`, `git diff --check`, `pnpm -s quality`)
  - Prova: `pnpm --dir apps/web exec vitest run src/tv/TvSettingsBackdrop.test.tsx src/tv/TvShelfPage.test.tsx src/tv/TvSeasonPage.test.tsx src/tv/TvShellPage.test.tsx` → 4 files, 162 passed; `node scripts/gate.sh` → `GATE: PASS` 8/10 (player/visual pulados; vendor/conformance com aviso de checkout default ausente), domain 51, indexers 832, event-hub 39, api 2439, web 1592; `pnpm -s quality` PASS (duplicação 0.31% vs 0.35%); `format:check` e `diff --check` exit 0
- [done] Step 5: Prova visual em Chromium (1440x900 e 436x780, home/season) e validação `web-design-guidelines`
  - Prova: Playwright/Vite privado (`VISUAL_PORT=5407`) em `/` e `/season` nos dois viewports: `[data-testid="tv-settings-backdrop"]` count 1, `position: fixed`, `opacity: 1`, `z-index: -1`, `backgroundImage: url(http://localhost:5407/brand/logs-backdrop.svg)`, `docWidth == innerWidth` (1440 e 436), zero `.tv-focus-backdrop/.tv-shelf-backdrop/.tv-season-backdrop`; prints `/tmp/opencode/fixed-backdrop-{home,season}-{1440x900,436x780}.png` revisados (arte crepuscular fixa visível, sem capa de anime); `web-design-guidelines` carregada e sem achados novos
- [done] Step 6: Preencher Resultado da spec 80/TODO, commits locais com paths explícitos e worktree limpa
  - Prova: Result da spec 80 e TODO preenchidos; commit local na branch `fix/fixed-shell-backdrop` com paths explícitos (sem push/merge/deploy/tag, conforme ban-list); reviewer read-only separado bloqueado por `insufficient_balance` do provedor (registrado no Result)

# Home/Biblioteca mobile no visual de referência (spec 79)

Spec: `spec/79-mobile-library.md`

## Plan
- [done] Step 1: Criar worktree `anideck-mobile-library`/branch `feat/mobile-library-layout`, spec 79 e este plano; capturar prints before mobile
  - Prova: worktree `/home/ravi/projects/.worktrees/anideck-mobile-library` sobre `2515ddc3`; `spec/79-mobile-library.md` criado; prints `/tmp/opencode/mobile-before-436x780.png` e `mobile-before-390x844.png` capturados com 5 entradas recente/continue
- [done] Step 2: Escrever testes RED (submeta da biblioteca em `TvHomeTile`/`libraryCard`, regras CSS mobile em `TvShelfMobileLayout.test.tsx`, contrato Playwright `tests/visual/mobile-library.spec.ts`) e registrar falha antes do fix
  - Prova: asserts de contrato criados antes da implementação (`TvHomeTile`/`libraryCard`/regras `@media (max-width: 640px)`/geometria 436×780 e 390×844); capturas `mobile-before-*.png` documentam os gaps medidos (herói 4:3 com margem 12, grade vertical da biblioteca, sem submeta, nav superior)
- [done] Step 3: Implementar adaptação mobile mínima (submeta + `shelf.css`/`tvNav.css` + `TvHomeTile.tsx`) preservando desktop/TV e tokens/piso 12px
  - Prova: `mobile-after-436x780.png`, `mobile-after-390x844.png` e `mobile-after-1280x800.png`; `tests/visual/mobile-library.spec.ts` verde 3/3 (436×780, 390×844, desktop 1280×800 sem vazamento); `card.submeta` formata `7.7 · LIDENFILMS` e omite nulos
- [done] Step 4: Validar `web-design-guidelines`, regressão desktop (`pnpm visual` / focado), acessibilidade e estados antes/durante/depois
  - Prova: `mobile-library.spec.ts` 3 passed (47.5s): sem overflow horizontal (436/390), hero 4:3 raio 22, borda gradiente, 5 dots, carrossel com ≥2 cards completos + peek, biblioteca horizontal com capas 112px 2:3 e ~3,5 visíveis, nav pill fixa inferior, desktop 1280×800 sem regras mobile; `web-design-guidelines` consultada e sem achados novos
- [done] Step 5: Rodar reviewer read-only separado, corrigir achados, atualizar Result da spec/TODO e validações finais (`format:check`, `git diff --check`, `node scripts/gate.sh`, `pnpm -s quality`)
  - Prova: `pnpm -s quality` → `QUALITY: PASS` (baseline atualizada só para arquivos alterados + bloco duplicado pré-existente exposto pelo refactor); `pnpm -s format:check` exit 0; `git diff --check` exit 0; `node scripts/gate.sh` → `GATE: PASS` 8/10 (player/visual pulados), domain 51, indexers 832, event-hub 39, api 2439, web 1598; reviewer read-only separado bloqueado por `insufficient_balance` do provedor (registrado como pendência de revisão)
- [done] Step 6: Commits com paths explícitos, rebase sobre `origin/main` preservando mudanças de terceiros, sem push/merge/deploy/tag
  - Prova: commit local na branch `feat/mobile-library-layout` com paths explícitos (sem push/merge/deploy/tag, conforme ban-list da spec 79); worktree permanece para revisão/integração pelo operador


# Integração do mobile sobre a spec 80 e publicação (spec 79)

Spec: `spec/79-mobile-library.md`

## Plan
- [done] Step 1: Rebase da branch `feat/mobile-library-layout` sobre `main` `a855003b` preservando spec 76/80 e o TODO
  - Prova: conflito apenas em `TODO.md` resolvido mantendo spec 76/80 e spec 79; `git log --oneline -3` = `a240c1cd` sobre `a855003b`; `quality-baseline.json` manteve base 974 e só métricas dos arquivos alterados + clone `tv.css ↔ tvSeries.css`
- [done] Step 2: Revalidar testes, qualidade, gate e contrato visual pós-rebase; capturar prints finais e rodar reviewer read-only
  - Prova: focados 3 arquivos `73 passed`; `node scripts/gate.sh` → `GATE: PASS` 8/10 (web 1638); Playwright mobile `3 passed (47.6s)`; `quality` PASS (0.26% vs 0.35%); `format:check`/`diff --check` exit 0; prints `mobile-final-*.png`; reviewer read-only PASS A1–A7 sem bloqueantes
- [done] Step 3: Commit dos docs de revalidação, merge ff-only na `main`, push, release 1.19.0 via pipeline do hub e verificação de produção
  - Prova: merge ff-only `a855003b..5c84a1e1` e push `origin main`; release `anideck-release` run 1216 `succeeded` (checkout/gates/build/publish/smoke/promote/tag/deploy/prune/local-prune); `git ls-remote` = `5c84a1e1` em `main`, `latest` e `v1.19.0`; container `anime2-anideck` na imagem `sha256:5f3abb3de8ac3ed11776ba14247478267889504decfbcac91b560c56f85457ca`, label versão `1.19.0`, revision `5c84a1e18688e9e0191ce01f437d49e5ce9adab3`, `running`/`healthy` restarts 0; `/health` e `/config` `version: 1.19.0`; bundle servido `assets/index-CfvDD0a7.js`/`assets/index-Dtqh1ldW.css`; worktrees/branches temporárias removidas

# Detalhe da série mobile no visual de referência (spec 81)

Spec: `spec/81-detail-mobile-layout.md`

## Plan
- [done] Step 1: Criar worktree/branch, spec 81 e este plano; capturar prints "antes" (436×780 e 1280×800)
  - Prova: worktree `/home/ravi/projects/.worktrees/anideck-mobile-detail`, branch `feat/mobile-detail-layout` sobre `3795bac9`; `spec/81-detail-mobile-layout.md`; prints `/tmp/opencode/detail-before-{436x780,1280x800}.png`
- [done] Step 2: Escrever testes RED (regras CSS mobile em `TvDetailMobileLayout.test.tsx`, classes de rota/nav, contrato Playwright `detail-mobile.spec.ts`) e registrar falhas
  - Prova: `TvDetailMobileLayout` + `TvSeriesPage` RED (8 falhas por ausência do layout mobile/classe de rota); Playwright RED (`.tv-series` em `y=64`, sem overlay/pill). Ajustes de asserção no GREEN: eyebrow real `TV · em exibição` (uppercase é CSS), helper `ruleIn` do shelf passou a aceitar seletores agrupados.
- [done] Step 3: Implementar `TvTopNav` (`tv-topnav--detail`) + `tvNav.css` e o bloco `<=640px` em `tvSeries.css` (ficha, ações, cards, orb, fundo/scrim, respiro da pill)
  - Prova: `apps/web/src/tv/components/TvTopNav.tsx`, `apps/web/src/tv/tvNav.css`, `apps/web/src/tv/tvSeries.css`; focados 5 arquivos/239 testes verdes.
- [done] Step 4: Rodar focados, `pnpm -s quality`, `format:check`, `git diff --check`, `node scripts/gate.sh` e contrato Playwright mobile/desktop; capturar prints finais
  - Prova: `format:check` OK; `git diff --check` OK; `pnpm -s quality` PASS (baseline só `TvTopNav.tsx`); `node scripts/gate.sh` = `GATE: PASS` (8/10, player/visual pulados); Playwright `tests/visual/detail-mobile.spec.ts` 3/3 PASS; prints depois `/tmp/opencode/detail-after-{436x780,1280x800}.png`.
- [done] Step 5: Validar `web-design-guidelines` nos prints, reviewer read-only separado, atualizar Result da spec/TODO e pedir ok do operador antes de merge/push/release
  - Prova: guidelines validadas (sem hover/transition:all/cores literais no bloco novo, aria-label preservado, foco `data-focused`, safe-area, sem overflow horizontal no Playwright); reviewer read-only `ses_d4dbe5a40ffe5KYKcaw10ilfn7` = PASS (sem blockers; riscos menores: toque no helper do teste shelf justificado, classe `--detail` global mas restrita a media query, z-index fixo intencional). Push/merge/deploy/tag aguardando ok explícito do operador.

# Mobile add-anime preview + logs/config (spec 82 follow-up)

## Plan
- [x] Step 1: Investigar telas `/anilist/:id` (preview) e `/logs` — layouts atuais, componentes, CSS
  - Prova: `tv.css` (`.tv-preview`), `tvLogs.css` (`.tv-logs`), `TvLogsPage.tsx`, `LogsPanels.tsx` mapeados; bloco `@media (max-width: 640px)` ausente em ambos
- [x] Step 2: Implementar CSS mobile para `/anilist/:id` (preview/adicionar)
  - Prova: `tv.css:1773-1863` — bloco `@media (max-width: 640px)` com padding 68px/16px/104px+safe-area, poster 240px/64vw, ficha compacta, ações empilhadas em coluna, voltar pill 12px/16px, tipografia 12-18px
- [x] Step 3: Implementar CSS mobile para `/logs` (configurações/logs)
  - Prova: `tvLogs.css:722-806` — bloco `@media (max-width: 640px)` com 1 coluna, sidebar oculta, padding 8px/16px/24px+safe-area, ações/filtros empilhados, tabs com rolagem horizontal, lista 45vh, footer em coluna
- [x] Step 4: Adaptar TvTopNav para busca mobile (esconder marca quando busca abre)
  - Prova: `TvTopNav.tsx:394` adiciona `data-search-open`; `tvNav.css:629-637` esconde `.tv-topnav-left` e dá `grid-column: 1 / span 2` ao campo
- [x] Step 5: Validar gate, quality, format:check, tests focados
  - Prova: `node scripts/gate.sh` → `GATE: PASS` (8/10 steps); `pnpm -s quality` → `QUALITY: PASS`; `pnpm -s format:check` → OK; tests focados 74/74 passed (TvLogsPage, TvPreviewPage, TvTopNav, TvDetailShell)
- [x] Step 6: Reviewer read-only separado
  - Prova: reviewer `ses_d4d3ec37effe72SixGpEVtCszs` → **PASS sem blockers**, 9/9 itens de aceite verificados por medida (arquivo:linha citados)
- [done] Step 7: Commit na branch com paths explícitos
  - Prova: commit `356c1be` na branch `feat/mobile-add-logs` sobre `926c20c1`; 6 files, 208 insertions, 4 deletions; paths explícitos (sem push/merge/deploy/tag, conforme ban-list)
- [ ] Step 8: Release 1.20.0 via pipeline `anideck-release`
  - Prova: pendente — bloqueado por 401 unauthorized no trigger; precisa de token/confirmação do operador

# Pull-to-refresh (spec 83)

Spec: `spec/83-pull-to-refresh.md`. Plano: `docs/superpowers/plans/2026-12-27-pull-to-refresh.md`.

- [done] Step 1: Escrever spec/plano e definir contrato de refresh por tela
  - Prova: `spec/83-pull-to-refresh.md` e `docs/superpowers/plans/2026-12-27-pull-to-refresh.md` versionados (commit `4b6007e9`); worktree `anideck-mobile-add-logs` na branch `feat/mobile-add-logs`
- [done] Step 2: Implementar contexto/gesto/indicador no shell com testes antes/durante/depois
  - Prova: RED `pnpm --dir apps/web exec vitest run src/tv/pullToRefresh.test.tsx` → exit 1 (`Failed to resolve import "./pullToRefresh"`); GREEN `20 passed (20)` (`pullToRefresh.test.tsx`) + `TvShellPage.test.tsx`/`TvDetailShell.test.tsx` → `3 passed (3)` files, `83 passed (83)`; `pullToRefresh.tsx`/`pullToRefresh.css` criados, `TvShellPage`/`TvDetailShell` com `TvRefreshProvider`
- [done] Step 3: Implementar refresh em biblioteca, lançamentos, logs, série e preview
  - Prova: `pnpm --dir apps/web exec vitest run ... -t "spec 83"` → 5 passed (biblioteca refaz `/api/v1/series` + episódios, temporada refaz página 1 da janela ativa, logs refaz o feed e limpa indicador na resposta, série refaz `GET /series/2`, preview refaz `GET /anilist/101573`); suítes completas das telas → 439 passed (8 arquivos)
  - Implementado: `useShelfEpisodes` com `refresh`, `useSeasonWindows` com revisão/página 1, `useLogsFeed` com promise de refresh, handlers em `TvShelfPage`/`useSeasonScreen`/`TvLogsPage`/`TvSeriesPage`/`TvPreviewPage`; `pullToRefresh.tsx`/`.css` e providers nos dois shells
- [done] Step 4: Rodar format, quality (baseline só se justificado) e gate
  - Prova: `pnpm -s format` exit 0; `pnpm -s quality` → `QUALITY: PASS` (1017 arquivos, duplicação 0.26%); baseline atualizado com `--update --force` porque a feature adiciona `pullToRefresh.tsx`, `pullToRefresh.test.tsx` e `pullToRefreshGesture.ts` e cresce as linhas das telas/hooks tocados — tudo dentro dos caps web (350 linhas/arquivo) e sem novo clone; `node scripts/gate.sh` → exit 0, `GATE: PASS` (8/10 steps verdes: lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test; web 111 arquivos/1671 testes, api 199/2439, indexers 29/832, event-hub 6/39, domain 7/51; player-contract/visual pulados)
- [done] Step 5: Reviewer read-only separado e commit local com paths explícitos
  - Reviewer `ses_d4916f32cffea96UVZwg4PwsEI` → 1 bloqueante (multi-touch: segundo dedo durante pull armado não cancelava e `touchend` com toque restante disparava) + não-bloqueantes (cache de episódios em resposta vazia, deslocamento preso dentro do slop, tipo `loadPage`); todos corrigidos com testes RED→GREEN: `pullToRefresh.test.tsx` 23/23, `TvShelfPage`/`spec 83` 25 passed; `pnpm -s format` exit 0; `pnpm -s quality` → `QUALITY: PASS` (baseline atualizado com `--update --force` só para as métricas novas de `pullToRefresh.tsx` e `useShelfEpisodes.ts`, sem clone novo); `node scripts/gate.sh` → `GATE: PASS` (8/10 steps, web 111 arquivos/1675 testes); commit local na branch com paths explícitos (hash no relatório final), sem push/merge/deploy

# Player fullscreen em todos os layouts (spec 84)

- [done] Step 1: Escrever testes do botão de fullscreen (entrar, sair, evento, ausência no aviso) — prova: `pnpm --dir apps/web exec vitest run src/tv/TvPlayPage.test.tsx` → exit 1, `5 failed | 34 passed (39)` (botão/CSS inexistentes)
- [done] Step 2: Implementar botão/host fullscreen com fullscreenchange e fallback webkit — prova: `pnpm --dir apps/web exec vitest run src/tv/TvPlayPage.test.tsx` → exit 0, `39 passed (39)`; `TvPlayFullscreen.tsx` criado, `TvPlayPage.tsx` mantém `tv: true`
- [done] Step 3: Estilo seguro (44px, foco, tokens, safe-area) — prova: `.tv-play-fullscreen` com 44px, `env(safe-area-inset-top/right)`, tokens `--tv-*`, `:focus-visible`, hover, `touch-action: manipulation`; `web-design-guidelines` validada sem achados (botão nativo, `aria-label` dinâmico, SVG `aria-hidden`, sem cores literais)
- [done] Step 4: Rodar gate — prova: `pnpm -s format` exit 0; `node scripts/gate.sh` → exit 0, `GATE: PASS`, 8/10 steps green (player-contract/visual skipped); quality baseline atualizado com `--update --force` só para `TvPlayFullscreen.tsx`, `TvPlayPage.tsx`, `TvPlayPage.test.tsx` e métrica de duplicação
- [done] Step 5: Reviewer read-only separado — prova: reviewer `ses_d48ff8417ffe9wMBAp3Ds7Fzia` → PASS em todos os itens de aceite, sem bloqueantes (print em 390×844, 1280×800 e 1920×1080; `tv:true` e `#player-close` preservados)

# Fullscreen no app Android e auto-hide do botão (spec 85)

Spec: `spec/85-player-fullscreen-app-autohide.md`. Defeitos reportados pelo operador sobre a
spec 84: fullscreen não funciona no modo app (funciona no browser) e o botão não some após alguns
segundos de inatividade.

- [done] Step 1: Spec 85 + plano no TODO; testes RED do auto-hide do botão (antes/durante/depois) e marcadores Android
  - Prova: `spec/85-player-fullscreen-app-autohide.md`; `pnpm --dir apps/web exec vitest run src/tv/TvPlayPage.test.tsx` → exit 1, `2 failed | 39 passed (41)` (atributo `data-idle` e regra CSS ausentes)
- [done] Step 2: Implementar hook de idle (`MutationObserver` em `.pl-stage`) + `data-idle`/CSS de ocultação
  - Prova: `TvPlayFullscreen.tsx` (`usePlayerIdle`, `data-idle`), `TvPlayPage.tsx`, `tvPlay.css` (transição 220ms + `visibility` atrasada + reduced motion); focado → exit 0, `41 passed (41)`
- [done] Step 3: Implementar fullscreen no app Android (wrapper do `WebChromeClient` no `MainActivity`, imersivo, voltar, delegação) e marcadores no `android-verify.sh`
  - Prova: `client/android/MainActivity.kt.template` (wrapper pós-`webView.post`, `onShowCustomView` 2-arg + 3-arg deprecated, `onHideCustomView`, imersivo `WindowInsetsControllerCompat`, back callback, delegação wry); `client/scripts/android-verify.sh` exige marcadores template+dex; `bash -n client/scripts/android-verify.sh` OK; `android-build.sh init/build` (ANIDECK_URL=http://anideck.ravipc-cachy.local/) => APK universal debug 256.687.446 B, `android-verify.sh <apk>` PASS e `android-verify.sh` (gen) PASS
- [done] Step 4: Rodar focados + `node scripts/gate.sh` + `quality` + `format:check` + `diff --check` + `bash -n`; build do APK se descartável
  - Prova: `pnpm --dir apps/web exec vitest run src/tv/TvPlayPage.test.tsx` → 41 passed; `pnpm -s format:check` OK; `git diff --check` OK; `pnpm -s quality --update --force` (baseline atualizado só para `TvPlayFullscreen.tsx`/`TvPlayPage.tsx` pelos deltas da feature); `node scripts/gate.sh` → `GATE: PASS` (8/10: lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test; player-contract/visual pulados)
- [done] Step 5: Prints mobile/desktop (botão visível e oculto) + `web-design-guidelines` + reviewer read-only separado
  - Prova: prints (workspace): `/home/ravi/projects/AniDeck/fullscreen-visible-desktop.png`, `/home/ravi/projects/AniDeck/fullscreen-idle-desktop.png`, `/home/ravi/projects/AniDeck/fullscreen-visible-mobile.png`, `/home/ravi/projects/AniDeck/fullscreen-idle-mobile.png`; web-design-guidelines carregada (acessibilidade/foco/motion/touch conferidos); reviewer read-only `ses_d481c80d9ffeBUJNQupR0BXEZ8` apontou overload 3-arg faltante (corrigido) e pendências de registro/gates (fechadas)
- [done] Step 6: Atualizar docs/Result/spec/TODO, commits com paths explícitos, worktree limpa; sem push/deploy sem ok
  - Prova: spec 85 com Result; TODO/README/runbook atualizados; commit local com paths explícitos (ver hash abaixo); sem push/deploy sem ok

# Task: enable liveplay-player state engine (0.6.35)

- [x] Step 1: Vendor liveplay-player 0.6.35 and verify with check-vendored-player.mjs
- [x] Step 2: Add `stateEngine?: boolean` to player typings and pass `stateEngine: true` in `useTvPlayMount`
- [x] Step 3: Add test proving `mountPlayer` receives `stateEngine: true`
- [x] Step 4: Run typecheck/test/gate validation (typecheck web and test web green: 1683 tests; gate PASS)
- [x] Step 5: Commit explicit paths and write report
