# Frente Playback identity ULP (spec 60 — branch `fix/playback-mtime-identity`)

Spec: `spec/60-playback-mtime-identity.md`. Bug medido em prod: `playbackIdentityMatches` compara
`mtimeMs` com `===` e o round-trip do storage perde 1 ULP de float64 → linhas `ready` leem
`unverified` na série (Tokyo Revengers S04E03/E10; 4 de 45 linhas com desvio ±0.000244140625 ms).

- [x] MTI-1 — teste RED de regressão (1 ULP nas duas direções → veredito válido; substituição real
      e size/path divergentes → inválido; anti-regressão `ready` preservada) — status: done
      - RED medido (22/12/2026, antes do fix): `nx test api -- --run src/player/player.failures.spec.ts
        src/player/player.probes.spec.ts` → **2 arquivos, 5 failed | 16 passed (21 testes)**.
        Falhas: (1) `verdictFromPlayback` 1 ULP abaixo → `null` em vez de `{ok:true}`; (2) 1 ULP
        acima → idem; (3) `playbackIdentityMatches` direto com 1 ULP → `false`; (4) `settleFilePlayback`
        previous `ready` (fração) + identity integral + `player_unreachable` transiente → rebaixou para
        `player_unavailable` em vez de manter `ready` (o bug de prod exato: `Expected ready / Received
        player_unavailable, mtimeMs 1796403139285 vs 1796403139285.38`); (5) `fileIdentityOf` gravou
        `mtimeMs` fracionário (`Number.isInteger` false). Os 16 passes são as guardas (substituição
        real +2 s, size/path divergente, mapeamento de estados, anti-regressão com identidade real
        alterada) — passam antes e depois do fix de propósito.
- [x] MTI-2 — fix: comparação tolerante a ULP em `playbackIdentityMatches` + `fileIdentityOf` com
      `mtimeMs` inteiro — status: done
      - `playbackIdentityMatches`: `Math.round` dos dois lados antes de comparar (guarda `!== null`
        preservada — row nunca-verificada não pode casar); decisão documentada no comentário da
        função (escolha do spec: arredondar p/ ms inteiros; tolerância efetiva < 1 ms na fronteira,
        desvio medido 0.00024 ms; substituição real por segundos ainda diverge).
      - `fileIdentityOf`: grava `mtimeMs: Math.round(stats.mtimeMs)` (inteiro, round-tripa limpo).
      - `fileMtime` (chaves de cache/verdict em memória): também arredonda — mesma base temporal
        inteira; sem isso `verdictFor` compararia identity inteira vs stat fracionário e descartaria
        todo verdict lembrado (regressão da spec 58). Coberto por `player.service.spec.ts` (15
        arquivos/206 testes do player verdes).
- [x] MTI-3 — suites api do player verdes + `node scripts/gate.sh` PASS + TODO/spec com números
      reais + commit local explícito — status: done
      - Focado player (`nx test api -- --run src/player`): 15 arquivos / 206 testes verdes.
      - API completa (`nx test api`): 181 passed | 1 skipped arquivos (182), 2167 passed |
        1 skipped testes (2168).
      - Quality: 2 violações `lines` medidas (player.failures.ts 289 > baseline 277; player.probes.ts
        288 > baseline 278 — os blocos de comentário do spec 60) → `quality.mjs --update --force`
        restrito aos arquivos tocados (+2 specs novas só com métricas não-isentas) → `QUALITY: PASS`.
      - Gate: `node scripts/gate.sh` → **`GATE: PASS`** (8/10 steps green: lint, format:check,
        vendor:check, typecheck, quality, conformance, contracts, test; player-contract skipped
        player down; visual/tv-nav/tv-anim skipped sem `VISUAL=1`). Step `test` por projeto: api
        181 passed | 1 skipped arquivos (2167 passed | 1 skipped testes), web 103/1543, indexers
        28 passed | 1 skipped (797 passed | 1 skipped), event-hub 6/39, domain 7/51.
      - `pnpm -s format:check` ok; `git diff --check` exit 0.
      - Commit local explícito (caminhos explícitos, branch `fix/playback-mtime-identity`, sem
        push/merge/deploy): fix + 2 specs novas + TODO + spec 60 + `quality-baseline.json`.

---

# TODO: TV como front padrão; desktop removido

## Passos

- [ ] 1. Reescrever `apps/web/src/routes.tsx` com nova tabela de rotas
- [ ] 2. Atualizar `apps/web/src/App.tsx` - tvMode=true constante, remover AppSidebar
- [ ] 3. Apagar arquivos desktop listados no spec
- [ ] 4. Atualizar `webos/index.html` route: '/'
- [ ] 5. Rodar testes (`nx test web`) e verificar resultados

## Arquivos a apagar (do spec)

### Pages desktop
- [ ] `apps/web/src/pages/LibraryPage.tsx`
- [ ] `apps/web/src/pages/SeriesPage.tsx`
- [ ] `apps/web/src/pages/ScoringPage.tsx`
- [ ] `apps/web/src/pages/ScoringGlobalPage.tsx`
- [ ] `apps/web/src/pages/AnimePreviewPage.tsx`
- [ ] `apps/web/src/pages/SeasonPage.tsx`
- [ ] `apps/web/src/pages/QueuePage.tsx`

### Components desktop
- [ ] `apps/web/src/components/AppSidebar.tsx`
- [ ] `apps/web/src/pages/components/ContinueWatching.tsx`
- [ ] `apps/web/src/pages/components/SeriesCard.tsx`
- [ ] `apps/web/src/pages/components/AnimeSearchPanel.tsx`
- [ ] `apps/web/src/pages/components/AppSidebar.tsx` (duplicate path)
- [ ] `apps/web/src/pages/components/SeriesModeModal.tsx`
- [ ] `apps/web/src/pages/components/TorrentHistoryModal.tsx`
- [ ] `apps/web/src/pages/components/EpisodeOptionsModal.tsx`
- [ ] `apps/web/src/pages/components/EpisodeFailureModal.tsx`
- [ ] `apps/web/src/pages/components/PlayerModal.tsx`
- [ ] `apps/web/src/pages/components/QueueRow.tsx`
- [ ] `apps/web/src/pages/components/QueueRowHistory.tsx`
- [ ] `apps/web/src/pages/components/QueueRowDismiss.tsx`
- [ ] `apps/web/src/pages/components/EpisodeRow.tsx`
- [ ] `apps/web/src/pages/components/EpisodeDownloadModal.tsx`
- [ ] `apps/web/src/pages/components/PlaybackButton.tsx`
- [ ] `apps/web/src/pages/components/PlayControl.tsx`
- [ ] `apps/web/src/pages/components/CollapsibleSection.tsx`
- [ ] `apps/web/src/pages/components/RowIconActions.tsx`
- [ ] `apps/web/src/pages/components/icons.tsx`
- [ ] `apps/web/src/pages/components/playGlyph.tsx`

### Pages subdirectories
- [ ] `apps/web/src/pages/scoring/` (entire directory)
- [ ] `apps/web/src/pages/queue-screen/` (entire directory, exceto o que TV reusa)
- [ ] `apps/web/src/pages/components/anime-preview/` (se existir)
- [ ] `apps/web/src/pages/components/library/` (se existir)
- [ ] `apps/web/src/pages/components/series-screen/` (se existir)
- [ ] `apps/web/src/pages/series-screen/` (exceto o que TV reusa)
- [ ] `apps/web/src/pages/scoring-global/` (se existir)

### API
- [ ] `apps/web/src/api/scoring.ts` + barrel `apps/web/src/api/scoring/`

### Testes desktop (apagar ou adaptar)
- [ ] Todos os `.test.tsx` das páginas/components apagados

## Verificação final
- [ ] `git diff --stat` mostrando deleções + rotas novas
- [ ] `nx test web` passa
- [ ] `grep -r "detectTvMode" apps/web/src/tv/tvMode.ts` → função mantida
- [ ] `cat webos/index.html | grep route` → `route: '/'`

# TODO: pipeline contract (F1.4) — version/health contract

Spec: `spec/40-pipeline-contract.md`.

## Passos

- [x] 1. `/health` reflete dependências reais: `status` `ok|unhealthy`, HTTP `503` quando `db` ou `hub` está `down`, mantendo shape `{status,db,hub,version}`; atualizar controller, DTO web e testes consumidores
- [x] 2. Versão canônica: `APP_VERSION` (build arg/OCI label) ou `package.json`, normalizada (sem `v` inicial), inválida falha boot; sem default fixo `0.0.0` no `Dockerfile`; expor a mesma versão em `/health` e `/config`
- [x] 3. Testes antes/durante/depois e negativos: health com `db down`, `hub down`, ambos `down`, recuperação do hub e do db; versão via env/package e /health+/config
- [x] 4. Workflow de release alinhado à política: build comum local, sem push `latest`+`sha` direto; publish/smoke/promoção separados na pipeline do hub; atualizar docs/contratos/runbook/README e comentários de compose
- [x] 5. Rodar suíte relevante (API, web client, gate/contract tests) e commitar caminhos explícitos na branch `feat/pipeline-contract` (sem push/merge/deploy)

## Critérios de aceite

- [x] `GET /health` saudável: 200 `{status:'ok',db:'ok',hub:'ok',version}`.
- [x] `GET /health` com `hub` ou `db` down: 503 `{status:'unhealthy',...,version}`; nunca 200 com dependência down.
- [x] `/health` e `/config` reportam a mesma versão semver, derivada de `APP_VERSION` (aceita `vX.Y.Z`) ou `package.json`; `APP_VERSION` inválida falha boot nomeando a variável.
- [x] `apps/api/Dockerfile` sem `ARG APP_VERSION=0.0.0`, com labels OCI version/revision/source e ENV vindo do build arg.
- [x] `.github/workflows/image.yml` não faz login/push nem tags `latest`/`sha`; build local + gate sob `workflow_dispatch` com versão explícita, documentado que publish/smoke/promote pertencem à pipeline do hub (Actions desligada, não é deploy).
- [x] Testes de estado medem antes/durante/depois com asserção positiva e negativa.
- [x] Suíte relevante verde com números medidos; commits em caminhos explícitos.

## Medições

- API (vitest completo): 172 arquivos, 2077 testes passaram, 1 pulado.
- Web client (`client.test.ts`): 12 testes passaram; web completo no gate: 97 arquivos, 1459 testes passaram.
- Gate (`node scripts/gate.sh`): `GATE: PASS` (lint, format:check, vendor:check, typecheck, quality, conformance, contracts 73 testes + 3 novos, test; player/visual pulados por ambiente).
- Quality baseline atualizado com `--update --force` apenas para o crescimento justificado de `version.ts`, `health.controller.ts`, `health.controller.spec.ts` e `client.test.ts` (e redução em `version.spec.ts`).

# TODO: docs/regras locais de deploy pela pipeline (spec 44, F3.1/F3.2)

Spec: `spec/44-anideck-docs-pipeline.md`.

## Passos

- [x] 1. `AGENTS.md`: ponteiro curto para o ban central em `/home/ravi/AGENTS.md` e pipeline do hub; marcar comandos compose/build como dev/test only
- [x] 2. `README.md`: política de CI/release aponta deploy/publish à pipeline do hub; build local como dev-only; exceções explícitas
- [x] 3. `docs/runbook.md`: sandbox dev/test only; §9 rebuild marcado dev-only; §11 cutover reescrito como notas da pipeline (sem comandos manuais de deploy normais)
- [x] 4. `infra/sandbox/README.md` e docs correlatos: marcar compose/upgrade de player como sandbox/dev-only e apontar pipeline
- [x] 5. Validar por grep/testes relevantes (sem Actions como publish/deploy atual), atualizar este TODO e committar caminhos explícitos na branch

## Critérios de aceite

- [x] Nenhum doc vivo incentiva `docker compose up`/build manual como deploy normal
- [x] Referência local curta ao ban central e à pipeline, sem duplicar o texto global
- [x] Nenhum doc diz que Actions faz publish/deploy como caminho atual
- [x] Validações possíveis executadas e commit explícito na branch `feat/pipeline-docs-rules`

## Medições

- `node --test scripts/pipeline-contract.test.mjs`: 3 testes passaram, 0 falharam.
- Grep de comandos manuais (`docker compose up|build`, `docker build`) em docs vivos: todas as ocorrências restantes são sandbox/dev/test only, output de log do script ou texto do próprio ban; `git diff --check` limpo.
- Grep de Actions em docs vivos: `README.md` declara `disabled_manually` e "never an active publish/deploy path"; workflows são referência local/desligada.

# Frente Logs do Sistema no AniDeck (branch `feat/tv-logs-ui`)

Spec: `spec/56-logs-ui.md`; contrato de produto `~/projects/nervature/docs/LOGS.md`.

- [x] LGUI-1 — API Nest: config `HUB_LOGS_TOKEN`, `LogsClient`/controller com `/api/v1/logs`, `/logs/export`, `/logs/stream`, `/logs/status` (escopo forçado `service=anideck`, auth upstream, mapeamento de erros); testes API + docs de contrato
  - [x] LGUI-1a config `hubLogsToken` + default seguro/SAFE_ABSENCE + census/docs
  - [x] LGUI-1b módulo `logs/` (tipos, query, client, controller, module) e registro no `AppModule`
  - [x] LGUI-1c testes API (rotas, escopo, erros, status up/down, export, SSE + cleanup) e regressão de config
  - [x] LGUI-1d docs vivas (`docs/contracts.md`, `README.md`, `docs/runbook.md`, `docs/architecture.md`)
- [x] LGUI-2 — Web: rota `/logs`, tela TV `Logs do Sistema` conforme foto (sidebar settings, header/status/uptime, ações, filtros nível/módulo/busca, linhas mono, rodapé total/auto-scroll), API client, stream/status, CSS/tokens; testes de componente cobrindo os 16 itens
  - [x] LGUI-2a tipos/client/stream/helpers de formatação degradada
  - [x] LGUI-2b `TvLogsPage` + boundary + rota `/logs` + `TvTopNav` sem current + CSS/tokens
  - [x] LGUI-2c testes de componente cobrindo os 16 itens + contrato/fixture
- [x] LGUI-3 — Prova visual/layout real em Chromium (1280/1440/1920) + prints dos estados live/vazio/erro, gate (`node scripts/gate.sh`), medições reais no TODO/spec e commit local explícito (sem push/merge/deploy)
  - [x] LGUI-3a spec Playwright `/logs` (medidas sem overflow, fonte >=12, auto-scroll) + baseline se aplicável
  - [x] LGUI-3b prints live/vazio/erro em `docs/evidence/`
  - [x] LGUI-3c gate/checks + medições + commit local (gate PASS; commit local na branch)

## Critérios de aceite
- [x] Nenhum buffer/console local como fonte nem chamada Docker API; UI só lê API do AniDeck que fala com o hub.
- [x] `Copiar Logs`/`Exportar arquivo .log` chamam `/api/v1/logs/export`; `Limpar console` só limpa a tabela local (sem chamada mutante; reload traz histórico intacto).
- [x] `Em tempo real • Ativo`/uptime refletem status+stream; filtros nível/módulo/busca recarregam/reconectam sem corrida/duplicidade.
- [x] Tela sem overflow horizontal em 1280/1440/1920 e visual fiel à foto; prints anexados como evidência.
  - Produção `anime2`: run `999` no commit `a165b7b0`; `/health` ok, `/logs/status` `live:true`, `/logs/export` 200; Chromium em HTTP inseguro (`navigator.clipboard` indefinido) copiou com fallback e abriu o diálogo manual quando `execCommand` foi forçado a falhar.
- [x] `format:check` e `git diff --check` limpos; `quality` QUALITY: PASS; `contracts` strict sem drift novo; `check-tokens` TOKENS_OK.
- [x] `node scripts/gate.sh` → `GATE: PASS` (8/10 steps green: lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test; player-contract skippado por player down; visual skippado sem `VISUAL=1`). Primeira rodada falhou em `api:test` porque `status-codes.spec.ts` não conhecia as 4 rotas novas → corrigido em `apps/api/test/contract/status-codes.spec.ts`.
- [x] commit local explícito na branch `feat/tv-logs-ui` (sem push/merge/deploy).

## Medições
- API focada: 6 arquivos / 57 testes verdes (`test/logs.spec.ts` 10, `src/logs/logs.client.spec.ts` 2, config/deployment/status-codes 45); inclui `HUB_LOGS_TOKEN` encaminhado no compose sandbox e `.env.example` vazio.
- Web focada: 4 arquivos / 33 testes verdes (`TvLogsPage.test.tsx`, `TvLogsRoute.test.tsx`, `logsModel.test.ts`, `logsStream.test.ts`); suíte web completa no gate: 101 arquivos / 1492 testes verdes.
- Chromium: `tests/visual/logs.spec.ts` → 9 passed + 3 skipped (3 prints do estado 1920; 3840 sem print); `/tv` baseline → 4 passed nos 4 viewports; `overflowX=0`, 5/5 landmarks, mono 14 px, navCurrent 0, auto-scroll real; prints regenerados em `docs/evidence/logs-{live,empty,error}-1920x1080.png`, `logs-live-1280x800.png` e `logs-live-1440x900.png`.
- Nota fora do escopo: a suíte visual completa (`pnpm visual`) ainda contém specs legados das rotas desktop removidas (ex.: `.library-page` em `library.spec.ts`) que falham/timeout por seletores que não existem mais no front TV-only; não é regressão desta frente. `VISUAL=1` não foi exigido no gate final.

# Correções do reviewer — base `b78ae62c` (branch `feat/tv-logs-ui`)

- [x] REV-1 — Wiring operacional: `HUB_LOGS_TOKEN: ${HUB_LOGS_TOKEN:-}` no api do compose sandbox, `HUB_LOGS_TOKEN=` no `.env.example` (sem segredo), ajustar `deployment-env.spec.ts`/docs e provar por teste
- [x] REV-2 — Contador/stream: total só incrementa ao anexar registro novo; reconexão usa cursor atualizado (`after=<último id>`), sem replay fixo/inflação; testes de id duplicado e reconexão
- [x] REV-3 — Menores: erro da UI em pt-BR (sem mensagem inglesa), teste de falha de exportação, `order=asc` em copy/export alinhado à lista, estrelas reais no CSS
- [x] REV-4 — Restaurar comentários alheios em `app.module.ts`, `config.ts`, `routes.tsx`, `TvTopNav.tsx`, `types.ts`; revisar docs alteradas (só o necessário)
- [x] REV-5 — Números reais em TODO/spec (logs Playwright 9 passed + 3 skipped), rodar testes focados + gate + logs/tv visual + regenerar prints, `git diff --check`, commit local explícito

## Critérios de aceite (reviewer)
- [x] Compose sandbox recebe `HUB_LOGS_TOKEN` com fallback vazio e `.env.example` documenta a chave vazia; nenhum segredo versionado.
- [x] Duplicata SSE não muda lista nem total; reconexão de stream reutiliza cursor atualizado sem duplicar/inflar.
- [x] Erro da UI em pt-BR; falha de exportação testada; copy/export com `order=asc`; CSS com campo de estrelas.
- [x] Comentários originais restaurados; docs apenas com mudanças necessárias.
- [x] Testes focados, gate, Playwright `/logs` e `/tv` verdes; prints regenerados; `git diff --check` EXIT=0; commit local.
- [x] Ajuste final pós-reviewer: top doc do reconnect compactado em `logsStream.ts` (145 → 143 linhas, baseline 144); `pnpm -s quality` PASS; `logsStream` 5 testes; `node scripts/gate.sh` → `GATE: PASS` (web 101/1492).

# Rodada visual translúcida — spec 57 (branch `feat/tv-logs-ui`)

- [x] G57-1 — Tokens: remover os 12 `--tv-logs-*` de `theme.css`/`design-tokens.json`; CSS de logs/topnav só com tokens existentes + `color-mix`; `check-tokens` → `TOKENS_OK`
- [x] G57-2 — Arte: criar `apps/web/public/brand/logs-backdrop.svg` (crepúsculo com estrelas, lua, nuvens, cidade, poste/fios) e aplicar `.tv-shell--logs` atrás de todo o viewport `/logs`
- [x] G57-3 — Top nav `/logs`: `Voltar` (`aria-label="Voltar"`, navega `/`) e `Configurações` (`aria-label="Configurações"`, ativo) em vidro circular; manter rotas atuais e baseline `/tv` intactos
- [x] G57-4 — Tela: sidebar/cabeçalho/filtros/lista/rodapé/linhas em vidro real (`backdrop-filter: blur`), labels sr-only, linhas em spans com badge colorido e `textContent` contínuo; estados pt-BR preservados
- [x] G57-5 — Testes: atualizar `TvLogsPage.test.tsx`/`TvLogsRoute.test.tsx` (glass, sem tokens custom, top nav logs-only), `tests/visual/logs.spec.ts` (blur/transparência/arte/prints), rodar focados + `logs.spec.ts` 9 passed/3 skipped + `/tv` 4/4
- [x] G57-6 — Docs/provas: prints regenerados em `docs/evidence/`, medições reais em `spec/56-logs-ui.md`/`spec/57-logs-glass-redesign.md`/TODO, `git diff --check`, commit local explícito (sem push/merge/deploy)

## Critérios de aceite (spec 57)
- [x] Zero `--tv-logs-*` em theme/JSON/CSS (12 removidos de theme + JSON); zero hex/rgb literal novo em CSS de logs/nav (medido: tvLogs.css 0, adições tvNav.css 0).
- [x] `backdropFilter` computa `blur` em sidebar e main, fundo translúcido (alpha 0.52/0.44) e arte `/brand/logs-backdrop.svg` HTTP 200; sem overflow em 1280/1440/1920/3840; mono 14px; `navCurrent=0`.
- [x] `check-tokens` → `TOKENS_OK`; `quality` → `QUALITY: PASS`; `node scripts/gate.sh` → `GATE: PASS` (8/10; web 101 arquivos/1495 testes; skips player down e VISUAL); foco/aria/auto-scroll/cópia/limpeza local inalterados. Nota: `test-no-hardcoded-colors` legado falha só em `tv.css`/`tvSeries.css` não tocados (64 literais pré-existentes); nenhum literal novo em `tvLogs.css`/`tvNav.css`.

## Resultado spec 57 (medido)
- Focados web (4 arquivos: TvLogsPage/route/logsModel/logsStream): 36 testes verdes; Playwright `logs.spec.ts`: 9 passed + 3 skipped; baseline `/tv`: 4 passed nos 4 viewports; prints `docs/evidence/logs-{live,empty,error}-1920x1080.png` + `logs-live-{1280x800,1440x900}.png` regenerados.
- Gate: `GATE: PASS` (8/10 steps green; web completo 101 arquivos / 1495 testes). `quality-baseline.json` atualizado com `--update --force` para novos `LogsPanels/LogsIcons` e crescimento justificado de `TvTopNav/TvShellPage` (controles logs-only).
- Bloqueio residual nomeado: `node scripts/design-system/test-no-hardcoded-colors.mjs` sai 1 por 64 literais pré-existentes em `apps/web/src/tv/tv.css` e `tvSeries.css` (não tocados nesta frente); arquivos novos/alterados da frente têm 0 literais de cor.

# Frente EPR — EP importado não é "baixado" sem playback validado (branch `fix/episode-playback-readiness`, spec `spec/58-episode-playback-readiness.md`)

EPR-1. [done] Separar arquivo no disco (`episode_files`/`has_file`) de prontidão de playback (`no_file|unverified|player_unavailable|ready` persistido): import com `player_unreachable` continua importando mas API/UI não mostram baixado/sucesso; legado sem verdict vira `unverified`; retry OK vira `ready`; delete/arquivo ausente limpa/ignora verdict; pack só marca arquivos colocados. Ver `spec/58-episode-playback-readiness.md`.
   - [done] Task 1 (backend/DB/API): RED→GREEN dos verdicts persistentes/migracao/API/legado/pack/identidade/delete + contrato; suites API/contract medidas; commit local.
     - [done] 1a. Testes RED de playback-readiness (import/legado/pack/identidade/delete/API) antes do código — `test/importer/playback-readiness.spec.ts`: 5/5 falharam contra o código atual (verdict colunas ausentes, legado ready, pack sem verdict persistido)
     - [done] 1b. Migracao aditiva `episode_files` playback state/reason/identidade + tipos/row/repository — `20261219000001_episode_file_playback`, `EpisodeFilePlayback`, repo `findFileByPath/saveFilePlaybackByPath/clearFilePlaybackByPaths`; spec novo 5/5 verde
     - [done] 1c. Probe/verify persiste verdict, anti-regressao/identidade, import/recorder/delete/forget — `ImportFiles.verify` devolve verdicts, recorder persiste com identidade, probes persistem/forget async, anti-regressao `settleFilePlayback`; suites legadas ajustadas (API 2096 verdes)
     - [done] 1d. API EpisodeDTO `unverified`/status/derivacao persistida + docs/contracts/architecture + tipo web espelho — DTO/status/read, `docs/contracts.md` (secao T47/spec 58, status, import), `docs/architecture.md`, `apps/web/src/api/types/episode.ts`, teste de migracao legada
     - [done] 1e. GREEN API/contrato, gate, disco medido, TODO/commit local explicito — `nx test api` 175 arquivos (174 passed, 1 skipped), 2097 testes (2096 passed, 1 skipped); `nx test web` 101/1495; `node scripts/gate.sh` → `GATE: PASS` (8/10; player-contract e visual skipped por ambiente); `contract-drift --strict` sem deriva nova; disco `/home` ~29.7M KiB livres pós-gate (piso 11.0M)
   - [done] Task 2 (front): carregar skill `web-design-guidelines`; RED→GREEN estados/fallback 502/retry/ready/watch; testes componente/visual + prints; gate/visual medidos; commit local.
     - [done] 2a. Skill `web-design-guidelines` carregada e plano de UI/estados definido; testes RED de playback-readiness (DTO fallback, 502/timeout, unverified/player_unavailable sem baixado/selo/play, ready+enabled:true, retry/transição, watch) e ajustes intencionais dos testes antigos de `unanswered`/sucesso — RED medido: `playbackReadiness.test.tsx` 10 falharam / 3 passaram (os 3 positivos de ready); GREEN inicial focado 13/13.
     - [done] 2b. Implementar `EpisodeDTO.playback` como fallback e estado neutro/alerta/retry (sem success badge/selo/play em não-ready), manter delete, cache identity inclui verdict, retry re-verifica + refresh, watch alinhado; validação contra `web-design-guidelines` aplicada — skill carregada (`command.md` lido): sem novos anti-padrões de acessibilidade/foco/animação/formulário/mídia; copy pt-BR com `…` e `aria-label` já existente do orb/tag para retry/estados; sem estilos/cores novos. Web completo 102 arquivos/1513 testes verdes; typecheck verde; spec visual novo 9 passed/3 skipped (prints em `docs/evidence/episode-readiness-*-1920x1080.png`); `episode-states.spec.ts` legado falha por seletores desktop removidos e `tv-series.spec.ts` baseline `/tv/series/2` falha por redirect pré-existente `/tv/series/:id` → `/series/:id` literal em `routes.tsx` (ambos fora do escopo, não regressão).
     - [done] 2c. Suites web focadas/completas + gate + visual aplicáveis com números RED/GREEN e disco medidos; prints dos estados afetados em `docs/evidence/`; commit local explícito — `node scripts/gate.sh` → `GATE: PASS` (8/10; lint/format/vendor/typecheck/quality/conformance/contracts/test; player-contract skipped player down, visual skipped sem VISUAL=1); API 174 passed/1 skipped arquivos (2096 passed/1 skipped testes), web 102 arquivos/1513 testes; `quality-baseline.json` `--update --force` (crescimento justificado em arquivos tocados; `filePlayback.ts` novo sob caps); `contract-drift --strict` sem deriva nova; visual novo `playback-readiness.spec.ts` 9 passed/3 skipped (4 viewports, prints 1920); disco `/home` medido: 26.5M–27.0M KiB livres no início/fim do gate, mínimo observado 16.8M KiB durante Playwright, sempre acima do piso 11.0M KiB.
   - [done] Reviewer separado read-only por item de aceite (front com prints) + correções/re-review; gate do gestor; merge/push/deploy só com ok do operador. Re-review PASS no commit `3d96686e` (sem Critical/Important/Minor bloqueantes; prints conferidos, `nx test api` 2099/1 skipped, `nx test web` 1526, visual 9 passed/3 skipped em 2 rodadas com prints byte-idênticos). Gate do gestor nos bytes atuais: `node scripts/gate.sh` → `GATE: PASS` (8/10; player-contract/visual skipped pelo ambiente), `playwright tests/visual/playback-readiness.spec.ts` → 9 passed/3 skipped (8.3s), `git diff --check a1ae20f4..HEAD` EXIT=0, árvore limpa, disco ~26.9M KiB. Merge/push/deploy e deploy no sandbox aguardam ok explícito do operador.

# EPR — Review round 1 (branch `fix/episode-playback-readiness`, spec `spec/58-review-round1.md`)

RV1. [done] Corrigir I-1/I-2 e M-1..M-5 com RED->GREEN medido por item; regenerar prints estaveis; suites/gate/contract-drift/visual nos 4 projetos; atualizar TODO/spec com numeros reais; commit local explicito com `spec/58-review-round1.md`.
  - [done] I-1 (API) `settleFilePlayback` so preserva `ready` em falha transitoria (`player_unreachable`); `player_refused` persiste `player_unavailable/player_refused` com `enabled:false` — RED `test/importer/playback-readiness.spec.ts` 3 falhas/5 passes (8) incluindo I-1; GREEN 8/8; teste `ready + probe refused => player_unavailable/enabled:false`.
  - [done] I-2 (visual) stub de retry deterministico: fila de resolvers pendentes + flag `released`; antes de liberar 502 na primeira e enfileira demais; `releasePlayback` resolve TODAS e depois `released` responde `playable` imediato; `capture` aguarda `document.fonts.ready`/2 rAF e usa `animations:'disabled'` — pre-fix race medido (spec antiga 9 passed/3 skipped em 32.5s, retry 8.2s; reviewer 8 passed/1 failed/3 skipped); pos-fix 3 rodadas 9 passed/3 skipped (8.4s/9.1s/7.8s), retry ~0.8–1.4s, prints byte-identicos nas 3 rodadas.
  - [done] M-1 (web) tag por reason: `file_missing`/`no_file` com `hasFile=true` => `arquivo ausente` (danger) em `statusTag.ts` e `stateActionConfig.ts`/`tagOrb.ts`, `player indisponível` preservado para falha real — RED statusTag 2 falhas + display 3 + facade 1 + screen 1; GREEN focados.
  - [done] M-2 (web) `display.ts` `spokenState` inclui `Verificar playback de <code>` para `unanswered` (mantem `Tentar de novo <code>` em `failed`) — RED display M-2 + screen assertion; GREEN focados.
  - [done] M-3 (API) `recordVerdict` consulta/persiste pelo path candidato original da linha (`episode_files.path`) e remove fallback morto; teste com `LIBRARY_PATH` symlink RED->GREEN.
  - [done] M-4 (API) `resolveStoredFileVerdict` recebe config e trata `ready` sem `PLAYER_ENABLED=1`/`PLAYER_URL` como `unverified`/nao-ready; teste de config alterada RED->GREEN; 3 testes legados de API ajustados intencionalmente para configurar playback no cenario ready (sem afrouxar assertivas).
  - [done] M-5 (web) token de reason normalizado para prefixo em `watch.ts` e `filePlayback.ts` (`player_refused:outside_library` => `player_refused`); testes `library_file,player_refused:outside_library` RED (state + useStartWatch) -> GREEN.
  - [done] Fechamento medido: `nx test api` 174 passed | 1 skipped arquivos (175), 2099 passed | 1 skipped testes (2100); `nx test web` 102 arquivos, 1526 testes passed; `node scripts/gate.sh` -> `GATE: PASS` (8/10; player-contract skipped player down, visual skipped sem `VISUAL=1`); `node scripts/contract-drift.mjs --strict` sem drift novo (4 known findings, 0 new); `quality` PASS com `quality-baseline.json` atualizado via `--update --force` (crescimento justificado nos arquivos tocados); visual `playback-readiness.spec.ts` 9 passed/3 skipped nos 4 projetos com prints estaveis (sha256: ready `dd8ae5b16208fd82edf0f6a7d1797fddeafd25769749780f684a2db301e245a7`, states `7997329068454700203ce003c5f7c60958f74d77312f5bee37f7ec1b90f651ab`, verifying `eb0b367348e5d6812cab855d3cc1c1a0cd2b02b103a2dea3ed64056bf9b8abee`); disco `/home` 26.36M–26.90M KiB livres (piso 11.0M); skill `web-design-guidelines` carregada antes do front e validada (sem estilos/cores novos; aria-label pt-BR claro); docs/contracts atualizado; commit local explicito com `spec/58-review-round1.md`.

# Frente hub log forwarding (spec 58 — branch `feat/hub-log-forwarding`)

- [x] HLF-1 — `HubLogEmitter`: registro estruturado `{ts,service:'anideck',module,level,message,attrs?}`, lote assíncrono/best-effort via `POST ${HUB_URL}/logs` + `x-log-token`, timeout curto, fila limitada com backpressure/drop, `flush()`, token vazio desliga sem fetch, sem token em URL/log/body, escape de falhas sem recursão
- [x] HLF-2 — `HubLogsLogger` (`ConsoleLogger` estendido): mapeamento nível/módulo canônico (`GrabService`/Queue/Download/Torrent→downloader; Importer/Library→importer; Release/Airing/scoring→tracker; Player/Playback/subtitle→player; Bootstrap/rotas/health→system; Hub→hub), filtro de ruído de bootstrap, stdout preservado via super
- [x] HLF-3 — Wiring em `main.ts`: `bufferLogs: true`, `app.useLogger(new HubLogsLogger(...))`/emitter, `flushLogs()` no shutdown e flush final best-effort; `flush` controlável
- [x] HLF-4 — Testes unitários emitter/logger + integração foco API (batch/header, token vazio, falha/500/timeout, fila limitada, flush, níveis/módulos, `GrabService`→downloader, ruído filtrado, stdout preservado)
- [x] HLF-5 — Docs (`docs/contracts.md`, `README.md`, `docs/architecture.md` se aplicável), `TODO.md`/spec com medições reais; rodar testes focados API + typecheck/lint/quality/format/diff-check; commit local explícito na branch


## Resultado spec 58 (medido)
- Novos arquivos: `apps/api/src/logs/hub-log-emitter.ts` (`HubLogEmitter`: lote `POST ${HUB_URL}/logs`, `x-log-token`, fila limitada 500 com descarte do mais antigo/`droppedCount`, batch 50, timeout 2 s, truncamento 16 KiB, scrub do token em mensagem/attrs, `flush()` e timer `unref`), `hub-logs.logger.ts` (`HubLogsLogger extends ConsoleLogger`, mapeamento puro de nível/módulo, filtro de bootstrap `RoutesResolver`/`RouterExplorer`/`InstanceLoader` etc, stdout preservado) e wiring em `main.ts` (`bufferLogs: true`, `new HubLogsLogger(...)`, `app.flushLogs()`, flush no `beforeExit`).
- Testes focados: `vitest run --root apps/api src/logs` → 3 arquivos / 18 testes verdes (2 novos specs: emitter 6, logger 10 + client 2); `test/logs` existente não alterado.
- `tsc --noEmit -p apps/api/tsconfig.json --rootDir ..` sem erros; eslint dos arquivos novos/main sem erros; `pnpm -s quality` → `QUALITY: PASS` (`quality-baseline.json` atualizado com `--update --force` para o wiring de `main.ts` e os novos arquivos, justificado no commit); `pnpm -s format:check` ok; `git diff --check` EXIT=0.
- Docs: `docs/contracts.md` nova seção `### API log forwarding (outbound)` e linha `HUB_LOGS_TOKEN`; `README.md` e `docs/architecture.md` atualizados; proxy/front não tocados.

# Frente Copiar Logs fallback (spec 59 — branch `fix/logs-copy-fallback`)

- [x] CF-1 — Helper puro `apps/web/src/tv/logs/clipboard.ts`: `navigator.clipboard.writeText` quando disponível (catch), fallback `textarea readonly` fora da tela + `execCommand('copy')` + cleanup `finally`, retorna boolean sem lançar/logar segredo
- [x] CF-2 — `useLogsActions`: usar helper, sucesso `Logs copiados!`, falha total expõe `copyFallbackText`/`closeCopyFallback` + mensagem pt-BR; falha de fetch preserva `Não foi possível copiar os logs.`; guarda busy/click duplo
- [x] CF-3 — `TvLogsPage`: dialog acessível (role dialog, título/instrução, textarea readonly aria-label `Logs para copiar`, foco/select automático, `Fechar`, Escape, clique fora? e retorno de foco ao `Copiar Logs`), CSS só tokens existentes/color-mix, mobile/longo rolável
- [x] CF-4 — Testes: clipboard rejeitando + execCommand true/false/throw, clipboard ausente, dialog texto exato/fechamento/Escape/foco, repetição, determinismo; atualizar `TvLogsPage.test.tsx` e helper spec
- [x] CF-5 — Docs (`spec/59`, TODO, `spec/56`/runbook se necessário) com medições reais; rodar testes focados web, tsc, lint, quality, format/check, diff-check; commit local explícito


## Resultado spec 59 (medido)
- `apps/web/src/tv/logs/clipboard.ts`: `copyTextToClipboard` tenta `navigator.clipboard.writeText` (catch para rejeição/contexto inseguro), depois textarea readonly fora da tela (`focus`/`select`/`setSelectionRange`, cleanup em `finally`, restaura foco) com `document.execCommand('copy')`; retorna boolean sem lançar/logar.
- `useLogsActions`: sucesso → `Logs copiados!`; falha total → `copyFallbackText` + `Não foi possível copiar automaticamente. Selecione o texto e copie.` + `closeCopyFallback`; falha de fetch preserva `Não foi possível copiar os logs.` e não abre dialog; guarda de clique duplo preservada.
- `CopyFallbackDialog` (`TvLogsPage`): portal `role=dialog`/`aria-modal`, título/instrução, textarea readonly `aria-label="Logs para copiar"` com foco/seleção automática, `Fechar`/Escape, focus trap Tab, retorno de foco ao botão `Copiar Logs`; CSS só tokens/`color-mix`, `user-select:text`, rolagem/overscroll contido e `touch-action: manipulation`.
- Testes: `pnpm -s exec nx test web -- --run src/tv/TvLogsPage.test.tsx src/tv/TvLogsRoute.test.tsx src/tv/logs/logsModel.test.ts` → 3 arquivos / 41 testes verdes; com `src/tv/logs/clipboard.test.ts` → 4 arquivos / 47 testes verdes (rejeição+exec true/textareas limpos, ausente+exec true/false/throw, dialog manual/textarea exato/seleção/Fechar/Escape/foco devolvido/reabertura, double-click). `tsc --noEmit` web limpo; eslint focado limpo; `pnpm -s quality` → `QUALITY: PASS` (`quality-baseline.json` forçado para o dialog/helper/novas specs, justificado no commit); `pnpm -s format:check` ok; `git diff --check` EXIT=0.
- Docs: `docs/runbook.md` documenta o fallback; backend rotas/export não tocados.

# Frente OQG — outbox durável de `download.queued` (branch `fix/download-queued-outbox`, spec `spec/59-download-queued-outbox.md`)

OQG-1. [in progress] Publicação de `download.queued` deixa de se perder quando o hub está fora: linha `queue_items` + outbox `pending` atômicos, retry automático com backoff/single-flight/boot, ack idempotente pela mesma chave, esgotamento vira `failed` retentável, cancel/delete/extend/reconcile/legado coerentes; sem mudança de DTO wire; critérios e owner paths em `spec/59-download-queued-outbox.md`.
   - [done] Task 1 (core): migração `queue_outbox` + store/row + `OutboxService` (boot/timer/backoff/ack/esgotamento/config) + enqueue atômico/fast path do grab; testes RED→GREEN casos 1–5; commit local.
     - [done] RED: `test/queue/outbox.spec.ts` 7/7 falharam antes da migração/serviço (sem tabela `queue_outbox`/knobs). GREEN: outbox integração (7) + `outbox.service.spec.ts` (6) + migrações/schema/contract/grab/retry focados verdes; `nx test api` 176 passed | 1 skipped arquivos, 2114 passed | 1 skipped testes; lint/typecheck verdes; `contract-drift --strict` 0 new; `quality` PASS (`quality-baseline.json` `--update --force` justificado só nos arquivos tocados); `node scripts/gate.sh` → `GATE: PASS` (8/10; player-contract/visual skipped por ambiente); disco `/home` 24.7M KiB livres (piso 11.0M). Task 2 (integração cancel/delete/extend/watch/reconcile/legado/docs) permanece pendente.
   - [done] Task 2 (integração): retry/cancel/delete/extend/watch/reconcile/legado + docs/contracts/architecture/runbook + testes casos 6–7 + `gate.sh`/contract-drift/quality medidos; commit local.
     - [done] RED→GREEN casos 6–7: `outbox-integration.spec.ts` + `queue.reconcile.spec.ts` falharam 6/24 (cancel `pending`, reconcile pending, extend/watch payload antigo, legado pendente/irrecuperável, reconcile unit) e passaram 24/24; cascata de delete já verde pela FK da Task 1; API completa 177 passed | 1 skipped arquivos, 2122 passed | 1 skipped testes; foco 7 arquivos 71/71; `GATE: PASS` (8/10, player-contract/visual skipped por ambiente); `contract-drift --strict` 0 new (4 known); quality PASS (`quality-baseline.json` atualizado com `--update --force` só nos arquivos tocados); disco `/home` 24.70M→24.70M KiB livres (piso 11.01M). Docs/contrato do outbox atualizados; sem mudança de DTO wire.
   - [done] Review round 1 (`spec/59-review-round1.md`): I-1 (corrida cancel×ack: `transitionFrom` CAS + releitura antes de `episode.grabbed`), I-2 (retry `failed→queued` + rearme do outbox na mesma transação via `rearmRetry`; boot reconcile de qualquer `queued` sem outbox ativo), M-1 docs, M-2 owner paths de wiring/harness no spec, M-3 coberturas novas; commit local explícito.
     - [done] Testes RED: `outbox-integration.spec.ts -t "review round 1"` 5 falhas | 1 passe (cancel após ack, cancel durante `episode.grabbed`, rollback do retry no UPDATE e no INSERT do outbox, reconcile de qualquer `queued` sem outbox ativo). GREEN 6/6 (inclui retry com hub fora → `pending/origin=retry` → entrega automática e reconcile de outbox `failed`/linha sem outbox/irrecuperável).
     - [done] Correções I-1/I-2 e cobertura M-3 com GREEN medido: foco outbox/reconcile (4 arquivos) 44/44; `nx test api` 177 passed | 1 skipped arquivos, 2128 passed | 1 skipped testes.
     - [done] Docs atualizados: `README.md`, `AGENTS.md`, `docs/architecture.md`, `docs/contracts.md`, `docs/runbook.md`; owner paths de wiring/harness registrados em `spec/59-download-queued-outbox.md` (M-2).
     - [done] Verificações finais: `node scripts/gate.sh` → `GATE: PASS` (8/10; player-contract/visual skipped por ambiente); `node scripts/contract-drift.mjs --strict` 0 new/4 known; `quality` PASS após `--update --force` restrito aos arquivos do diff; `format:check` verde; disco `/home` 14.7M→12.6M KiB livres (piso 11.01M).
   - [pending] Reviewer separado read-only + re-review; gate do gestor; merge/push/deploy só com ok do operador.

# Frente Fake Transmission Server (test double — branch `feat/fake-transmission`)

Plano: `docs/superpowers/plans/2026-12-22-fake-transmission-server.md`. Servidor HTTP fake do RPC do
Transmission para simular configurações de torrent sem rede/bytes; não altera produção.

- [x] FT-1 — modelo de cenário + presets + testes de contrato do modelo — status: done
      - `node --test scripts/fake-transmission-scenarios.test.mjs`: 6 testes verdes (6/6); 23 presets
        normalizados (291 arquivos no pack DBZ, 290 episódios únicos, E08 ausente, E18 duplicado).
- [x] FT-2 — servidor RPC fake (handshake/auth/campos/métodos) + cliente auxiliar — status: done
      - `node --test scripts/fake-transmission-server.test.mjs`: 8 testes verdes (8/8) — handshake
        409, auth 401, rotação de sessão, projeção de campos, add/duplicado/erro, set/start/stop/
        queue/remove seletivo, controle/state/reset, CLI com port-file + SIGTERM e shape da fixture.
- [x] FT-3 — metadata atrasada/ausente, relógio virtual, falhas e API de controle — status: done
      - `node --test scripts/fake-transmission-faults.test.mjs`: 8 testes verdes (8/8) — metadata
        atrasada por 3 gets e revelada no 4º, timeout sem inventar arquivos, timeline idempotente
        (25%/1024 B/s em 1000 ms; 100%/status 6/0 B/s em 4000 ms), `metadata.afterMs` por relógio
        virtual, falhas http-500/result-error/invalid-json/disconnect/delay por `onCall`,
        hash divergente, remove recusado e remoção externa via controle.
      - Suíte fake completa: `node --test scripts/fake-transmission-*.test.mjs` = 22/22 verdes.
- [x] FT-4 — integração HTTP real da API (`TransmissionClient`, `GET/POST /queue/:id/files`) — status: done
      - `pnpm -s exec nx test api -- --run test/queue/fake-transmission.http.spec.ts`:
        **1 arquivo, 13 testes verdes** — `TransmissionClient` sobre TCP real (`season-pack-12` com 14
        arquivos e `wanted` lido de `fileStats`, metadata atrasada 3×409 → 200 e timeout sem arquivos,
        remoção seletiva com `deleteLocalData` true/false, hash ausente sem tocar o presente,
        HTTP 500/result-error/invalid-json/disconnect/timeout como `TransmissionUnavailableError`
        sem lista vazia, Basic auth errada 401 e rotação de sessão absorvida) e API completa
        (`createQueueTestApp` com `TRANSMISSION_URL`): GET DTO indexado, 409 `torrent_not_live` →
        200, POST `download.files-selected` com idempotência, 400 fora da faixa sem publicar, vizinho
        `two-series-isolation` intacto nos snapshots do controle e 502 `transmission_unavailable`.
      - Contrato do fake intacto: `node --test scripts/fake-transmission-*.test.mjs` = **22 testes
        verdes (22/22)**; nenhum ajuste necessário em `tests/fake-transmission/*`.
- [x] FT-5 — matriz de cenários e invariantes de isolamento (torrent irmão, outra série, sem blocklist global) — status: done
      - `pnpm -s exec nx test api -- --run test/queue/fake-transmission.safety.spec.ts`:
        **1 arquivo, 29 testes verdes (29/29)** — leitura da matriz de configurações via
        `GET /queue/:id/files` (10 presets + `pack-missing-e08-duplicate-e18` com 291 arquivos,
        290 episódios únicos, E08 ausente e E18 duplicado; classificação por `selectedFileIndices`),
        metadata atrasada/ausente (`torrent_not_live` até liberar, vizinho intacto), torrent
        compartilhado entre episódios (`recomputeWantedAfterTerminal` republisha o irmão e só remove
        no último terminal, `deleteLocalData=false`), duas temporadas no mesmo hash (cancel mantém o
        torrent e re-seleciona o irmão), cancelamento isola o vizinho (`two-series-isolation`),
        watchdog/swap real sobre o fake, grab de outra série continua publicando `download.queued`,
        identidade/remoção (remove recusado, remoção externa → `torrent_missing`, hash inexistente não
        altera o fake), mesmo hash em dois indexers (um único torrent, cancel mantém o irmão),
        retry/cancel lifecycle e completo vs. parcial.
      - **Achado sinalizado (correção é do plano seguinte):** no swap real o grab do candidato é
        barrado por `GrabService.rejectEpisodeAlreadyActive` (a própria linha antiga ainda está ativa
        no episódio), então o watchdog **mantém** o torrent (contrato keep-instead-of-fail T39/S56) em
        vez de trocar; a suíte characterization pinna esse comportamento e as invariantes de
        isolamento valem de qualquer forma.
- [x] FT-6 — smoke opt-in do executor real contra o fake (`transmission-add.sh`, `torrent-health.sh`) — status: done
      - `bash tests/fake-transmission/executor-smoke.sh` com Docker + `hub-executor:local` + scripts
        reais do media-stack montados `:ro`: **`EXECUTOR_SMOKE: PASS`, 7/7 casos** — narrowing
        `season-pack-12` (E02/E04 wanted, vizinho intacto), pack DBZ sem E08 (exit 3, pausado, sem
        `torrent-set`), duplicado E03 (baseline `ambiguous`, ambos wanted), metadata atrasada
        (`afterGets=2`, exit 0, seleção E01), metadata timeout (exit 3, pausado), `add-duplicate`
        (sem segundo add, narrowing/label no existente) e `torrent-health.sh` (`no_peers`/`missing`,
        somente `torrent-get`). `bash -n` OK, `git diff --check` limpo, 0 containers restantes, porta
        efêmera fechada, `executor-smoke` ausente de `scripts/gate.sh` (opt-in). Commit `8228c7c6`.
- [x] FT-7 — docs (`tests/fake-transmission/README.md`, `docs/queue-e2e.md`, `README.md`, `docs/quality-gates.md`) — status: done
      - `tests/fake-transmission/README.md` completo (o que é/não é, CLI, handshake/`torrent-get`/
        `torrent-add` em `curl`, API `/__control/*`, schema de cenário comentado, tabela dos 23
        presets, as três camadas de teste e garantias); `docs/queue-e2e.md` com a seção
        "Fake Transmission vs Transmission real"; `README.md` (Verify) e `docs/quality-gates.md`
        (passo `contracts` coleta `fake-transmission-*.test.mjs` por glob; smoke é opt-in).
      - Comandos documentados conferidos: `node tests/fake-transmission/server.mjs --help` sai 0;
        `node --test scripts/fake-transmission-*.test.mjs` = 22/22; as quatro docs citam o fake.
- [x] FT-8 — suíte focada + gate (`GATE: PASS`) + números reais no TODO/plano — status: done
      - Focado: `nx test api --run fake-transmission.http.spec.ts fake-transmission.safety.spec.ts` =
        **2 arquivos, 42 testes verdes (13 + 29)**; contrato `node --test
        scripts/fake-transmission-*.test.mjs` = **22/22**.
      - Suíte API completa no gate: **2209 passed | 1 skipped**.
      - `node scripts/gate.sh` → **`GATE: PASS`** (8/10: lint, format:check, vendor:check, typecheck,
        quality, conformance, contracts, test; player-contract e visual skipped por ambiente — player
        down e `VISUAL`≠1). `git diff --check` limpo.
- [x] FT-9 — commit local explícito dos caminhos, sem push/merge/deploy — status: done
      - 8 commits locais em `feat/fake-transmission` (setup/plano, cenários, servidor/cliente,
        metadata/falhas, integração HTTP, smoke executor, matriz de segurança, docs); nenhum toque em
        `main`, push, merge, deploy, compose ou imagem. Sem alteração de código de produção.

# Frente Pack Coverage & Fallback (DBZ) (branch `feat/pack-coverage-fallback`)

Plano: `docs/superpowers/plans/2026-12-22-pack-coverage-fallback.md`; spec
`spec/62-pack-coverage-fallback.md`. Quando a lista REAL de arquivos de um release não serve os
episódios pedidos pela linha (episódio faltando ou duplicado/ambíguo), a linha não pode ficar
presa em `published`: remover só o torrent pausado, cair no próximo candidato ranqueado ou
terminar `failed` com motivo legível — sem tocar outro torrent, episódio, temporada ou série.
Corrige na mesma frente os dois bugs latentes de que o fallback depende (`already_active` na
linha em substituição e remoção season-scoped de torrent compartilhado em
`recomputeWantedAfterTerminal`).

## Pack Coverage & Fallback

- [x] PC-1 — Worktree `feat/pack-coverage-fallback` (base `feat/fake-transmission`) + spec 62 +
      seção do TODO + commit docs explícito — status: done
      - Worktree `feat/pack-coverage-fallback` baseada em `feat/fake-transmission` (HEAD `d70e26cc`).
      - Spec `spec/62-pack-coverage-fallback.md` com `Leia /home/ravi/AGENTS-DEVELOPMENT.md inteiro antes de começar.`
      - Commit docs `47d13e0c`: spec 62 + cópia do plano + seção `## Pack Coverage & Fallback` no TODO.md.
      - Gate: `GATE: PASS` (8/10).
- [x] PC-2 — `classifyCoverage` puro (`apps/api/src/queue/pack-coverage.ts`): matcher
      compartilhado + regra de versão `vN` + `coverageReason`; testes RED→GREEN em
      `apps/api/test/queue/pack-coverage.spec.ts` (incluindo a forma DBZ: 291 arquivos, E08
      ausente, E18 duplicado) — status: done
      - Commit `e90b7b0f`: `pack-coverage.ts` + spec + `torrentBasename` exportado de
        `transmission.wanted.ts` (dono único do convênio de basename; sem reimplantar matcher).
        Regra de versão: basename idêntico exceto `vN` final (mesma extensão, mesmo core,
        versão máxima única; sem sufixo = v1, comparação numérica) → covered; empate, extensão
        mista ou core distinto → ambiguous com `chosen: null`. Buckets disjuntos por construção.
      - RED medido: `Cannot find module '../../src/queue/pack-coverage.js'` (1 suite falhou,
        0 testes). GREEN: 19/19 focais (`nx test api --skip-nx-cache -- --run
        test/queue/pack-coverage.spec.ts`), incluindo forma DBZ (291 arquivos → covered 290 com
        E18 resolvido por v2, missing [8], reason `pack_missing_episode:8`), guarda de folder
        leak, escopo por temporada, disjunção, determinismo/imutabilidade.
      - Ratchet de qualidade cobrou layering (cognitivo 14 > cap 12 no primeiro gate) → refactor
        em camadas planas, `QUALITY: PASS` sem exceção no baseline. Consumidor direto
        (`wanted-recompute.spec.ts`) 9/9.
      - API completa com `--skip-nx-cache` (cache do Nx é compartilhado entre worktrees):
        **184 passed | 1 skipped arquivos (185), 2228 passed | 1 skipped testes (2229)**,
        EXIT=0. `node scripts/gate.sh` → **`GATE: PASS`** (8/10; player-contract e visual
        skipped por ambiente). Observação pré-existente (não tocada): warning de chave duplicada
        `torrent_path` em `test/series/delete.spec.ts:170`.
- [x] PC-3 — `QueueCoverageService.checkRow` (`coverage.service.ts`): falha legível da linha sem
      blocklist global; `not_ready` nunca falha; remoção entry-only do torrent pausado; testes
      sobre o harness fake (`coverage.fallback.spec.ts`) — status: done
      - Commit `ce47b278`: `coverage.service.ts` + `coverage.fallback.spec.ts` + registro no
        `app.module.ts` (+2 linhas: import e provider) + `quality-baseline.json` (app.module.ts
        130→132, justificado no corpo do commit). `checkRow(item)`: `listFiles(hash)` → `[]` vira
        `not_ready` (nunca falha, nunca remove); senão `classifyCoverage` com target
        SINGLE-season (`{ season: item.season, episodes: activeEpisodesForHash(hash, season) }` —
        resolve o achado carry-over do review do Task 2: a cobertura de uma linha nunca depende
        dos arquivos de outra temporada); `coverageReason` não-nulo → `removeTorrent(hash, false)`
        (entry-only, payload fica como cache) + veredito legível `failed`/`ambiguous` com o motivo.
        Sem blocklist global; a transição `failed`/`swapped` da linha e o fallback grab são do
        Task 4 — o serviço nunca escreve a linha da fila.
      - RED medido: (1) `Cannot find module '../../src/queue/coverage.service.js'` (1 suite falhou,
        0 testes); (2) com stub `checkRow → ok` registrado: **6 failed | 2 passed (8)** com
        `expected { status: 'ok' } to deeply equal { status: 'failed', … }` (os 2 passes são os
        guardas `ok`). GREEN: **8/8** focais (`nx test api --skip-nx-cache -- --run
        test/queue/coverage.fallback.spec.ts`).
      - Cobertura (positiva E negativa, antes/durante/depois): DBZ (291 arquivos, E08 ausente, E18
        resolvido por v2) → `failed`/`pack_missing_episode:8`, remoção `deleteLocalData:false`,
        vizinho byte-idêntico, blocklist vazio, linha própria ainda `published` (Task 3 não
        transiciona); duplicado genuíno → `ambiguous`/`pack_ambiguous_episode:3`; metadata
        atrasada → `not_ready` sem transição/remoção; pack completo → `ok` com um único
        `torrent-get` (zero ops mutantes); season-scope (S02E01 nunca cobre S1E01; S01E05 cobre
        S1E05) e union do hash compartilhado ({5,8} julgado junto; irmão sem o episódio pedido
        reprova a linha).
      - API completa com `--skip-nx-cache`: **185 passed | 1 skipped arquivos (186), 2236 passed |
        1 skipped testes (2237)** (Task 2 era 2228; +8 novos). `node scripts/gate.sh` →
        **`GATE: PASS`** (8/10; player-contract e visual skipped por ambiente). `quality` PASS com
        baseline mínimo (só a linha do app.module.ts; o `--update --force` amplo foi revertido para
        não tocar `pack-coverage.ts`, que o Task 2 manteve fora do baseline de propósito).
- [ ] PC-4 — Fallback para o próximo candidato ranqueado + fix `already_active`
      (`excludeDownloadId` em `grab.service.ts`/`torrent-swap.service.ts`); sem candidato →
      `failed` com `pack_missing_episode:<n>`; characterization de swap atualizada — status: pending
- [ ] PC-5 — Cobertura no watchdog (`torrent-watchdog.service.ts`): veredito de cobertura
      preempta health para a linha; linha `not_ready` intocada; testes RED→GREEN — status: pending
- [ ] PC-6 — Alinhamento season×hash em `active-episodes.ts`: REMOVE hash-wide (temporada irmã
      ativa mantém o torrent), republish season-scoped; extensão de `wanted-recompute.spec.ts` —
      status: pending
- [ ] PC-7 — Docs: `README.md`/`docs/architecture.md`/`docs/contracts.md` (motivos `failed`
      `pack_missing_episode`/`pack_ambiguous_episode`, regra de versão, exclusão row-local,
      alinhamento season×hash, executor como rede de segurança) — status: pending
- [ ] PC-8 — Verificação final: suites focadas + `node scripts/gate.sh` → `GATE: PASS` + números
      reais no TODO + commit final explícito (sem push/merge/deploy) — status: pending
