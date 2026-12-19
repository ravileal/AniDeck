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
