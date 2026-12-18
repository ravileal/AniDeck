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
