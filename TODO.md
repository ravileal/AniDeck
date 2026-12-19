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
- [ ] Nenhum buffer/console local como fonte nem chamada Docker API; UI só lê API do AniDeck que fala com o hub.
- [ ] `Copiar Logs`/`Exportar arquivo .log` chamam `/api/v1/logs/export`; `Limpar console` só limpa a tabela local (sem chamada mutante; reload traz histórico intacto).
- [ ] `Em tempo real • Ativo`/uptime refletem status+stream; filtros nível/módulo/busca recarregam/reconectam sem corrida/duplicidade.
- [ ] Tela sem overflow horizontal em 1280/1440/1920 e visual fiel à foto; prints anexados como evidência.
- [x] `format:check` e `git diff --check` limpos; `quality` QUALITY: PASS; `contracts` strict sem drift novo; `check-tokens` TOKENS_OK.
- [x] `node scripts/gate.sh` → `GATE: PASS` (8/10 steps green: lint, format:check, vendor:check, typecheck, quality, conformance, contracts, test; player-contract skippado por player down; visual skippado sem `VISUAL=1`). Primeira rodada falhou em `api:test` porque `status-codes.spec.ts` não conhecia as 4 rotas novas → corrigido em `apps/api/test/contract/status-codes.spec.ts`.
- [x] commit local explícito na branch `feat/tv-logs-ui` (sem push/merge/deploy).

## Medições
- API nova: `apps/api/test/logs.spec.ts` 10 testes + `apps/api/src/logs/logs.client.spec.ts` 2 testes verdes; config/deployment/status-codes 39 + 6 verdes.
- Web nova: 27 testes verdes em `TvLogsPage.test.tsx`, `TvLogsRoute.test.tsx`, `logsModel.test.ts`, `logsStream.test.ts`; suíte web completa 101 arquivos / 1486 testes verdes.
- Chromium: `tests/visual/logs.spec.ts` cobre 1280×800, 1440×900, 1920×1080, 3840×2160 com overflowX 0, 5/5 landmarks, mono 14 px, navCurrent 0, auto-scroll real; 2/2 assertions por viewport verdes (12 testes, 1 skip de print em 3840); `/tv` baseline também verde nos 4 viewports (4/4); prints `docs/evidence/logs-{live,empty,error}-1920x1080.png`, `logs-live-1280x800.png` e `logs-live-1440x900.png`.
- Nota fora do escopo: a suíte visual completa (`pnpm visual`) ainda contém specs legados das rotas desktop removidas (ex.: `.library-page` em `library.spec.ts`) que falham/timeout por seletores que não existem mais no front TV-only; não é regressão desta frente. `VISUAL=1` não foi exigido no gate final.
