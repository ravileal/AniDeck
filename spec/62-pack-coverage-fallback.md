Leia /home/ravi/AGENTS-DEVELOPMENT.md inteiro antes de começar.

# 62 — Pack coverage & fallback (DBZ fix)

## Objetivo

1. Implementar o plano `docs/superpowers/plans/2026-12-22-pack-coverage-fallback.md`, que é a fonte detalhada de tarefas, interfaces, regras, cenários e comandos. Este spec fixa o contrato de escopo, goal, owner paths, ban-list e critérios de aceite.
2. Goal: quando a lista REAL de arquivos de um release selecionado não serve os episódios que uma linha da fila pediu (episódio faltando, ou duplicado/ambíguo), a linha não pode ficar presa em `published`: remover somente o torrent pausado, cair no próximo candidato ranqueado (swap) ou terminar a linha em `failed` com motivo legível — sem tocar em nenhum outro torrent, episódio, temporada ou série.
3. Caso de produção medido que motivou a frente: release `1147`, `[King Cold] Dragon Ball Z 1-291`, 291 arquivos / 290 episódios únicos / E08 faltando / E18 duplicado, torrent pausado em 0%, linha presa em `published`, entrega do hub em `permanent_failure`. O executor (`transmission-add.sh` → `narrow-failed: no-file`, exit 3) já pausa o torrent, mas nunca avisa a api.
4. Arquitetura escolhida: API-only. A api lê a lista real de arquivos (`TransmissionClient.listFiles`), classifica contra os episódios pedidos com o matcher compartilhado (`fileNamesEpisode`) + regra de versão (`vN`), e em falha de cobertura: remove só o torrent pausado (`deleteLocalData:false`, entry-only), exclui o hash apenas para aqueles episódios (row-local, nunca blocklist global), pega o próximo candidato ranqueado pela cadeia existente (`TorrentSwapService`) ou termina a linha `failed` com `lastError = pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>`. A alternativa rejeitada (executor reporta `download.coverage-failed`) exige mudança cross-repo em `media-stack` + novo tópico/route/assinante e fica como otimização futura.
5. Dois bugs latentes são corrigidos porque o fallback depende deles: (a) `GrabService.rejectEpisodeAlreadyActive` barra o grab de fallback contra a própria linha em substituição (ainda ativa) → passa a honrar `excludeDownloadId` opcional; (b) `recomputeWantedAfterTerminal` remove torrent compartilhado de escopo temporada enquanto o cancel remove por hash → a decisão de REMOVE vira hash-wide (temporada irmã ativa mantém o torrent) e o union republished fica season-scoped.
6. Trigger: watchdog (ator periódico existente). Cobertura é verificada para linhas in-flight cujo torrent tem lista de arquivos não vazia; o veredito de cobertura é definitivo e preempta o caminho de health/strike daquela linha. `not_ready` (`listFiles === []`, torrent/metadata ausente) nunca falha a linha.
7. Ranking/score preservado exatamente (rank do verdict, `HEALTH_ORDER_BONUS=32` para seeders ≥ 10, seeders, fetchedAt, id; `seeders === 0` é morto). Sem penalizar packs; preferência PT-BR inalterada.
8. Testes sobre o harness do fake Transmission (`tests/fake-transmission/`, `apps/api/test/queue/fake-transmission*.spec.ts`): unitários de `classifyCoverage`, end-to-end cobertura→fallback→failed sobre o harness, matriz de isolamento preservada e a characterization de swap atualizada para o comportamento coverage-aware.

## Owner paths

- `apps/api/src/queue/pack-coverage.ts` (novo)
- `apps/api/src/queue/coverage.service.ts` (novo)
- `apps/api/src/queue/torrent-watchdog.service.ts`
- `apps/api/src/queue/torrent-swap.service.ts`
- `apps/api/src/queue/grab.service.ts`
- `apps/api/src/queue/active-episodes.ts`
- `apps/api/src/queue/queue.providers.ts`, `apps/api/src/app.module.ts` (somente registro do serviço novo)
- `apps/api/test/queue/pack-coverage.spec.ts` (novo)
- `apps/api/test/queue/coverage.fallback.spec.ts` (novo)
- `apps/api/test/queue/fake-transmission.safety.spec.ts` (atualização da characterization de swap)
- `apps/api/src/queue/wanted-recompute.spec.ts`
- `TODO.md`, `spec/62-pack-coverage-fallback.md`, `docs/superpowers/plans/2026-12-22-pack-coverage-fallback.md`
- `README.md`, `docs/architecture.md` (seções de fila/watchdog), `docs/contracts.md` (se os motivos `failed` forem enumerados)
- `quality-baseline.json` somente se `pnpm -s quality` exigir, com justificativa restrita aos arquivos medidos tocados

## Approach 2 scope update (2026-12-24)

- O caso medido de produção (DBZ, release 1147, queue rows em season 2 mas arquivos reais `S01E...`, release `parsed.season === null`) mostrou que o root cause real era mismatch de rótulo de temporada, não só "episódio ausente no torrent". A correção passa a tratar o lote whole-series explicitamente sem season (`isUnlabeledBatch`) como evidência de season única quando a lista real de arquivos tem no máximo **um** rótulo `Sxx` distinto.
- Regra de segurança preservada: release com season explícita continua estrito; lista com S01+S02 continua estrita; `active_episodes`/target union continuam season-scoped; a decisão usa lista real de arquivos.
- O cache de cobertura por hash removido foi substituído por snapshot da lista real + reclassificação por linha (sem herdar motivo stale de outra linha).
- Contrato de eventos: **aditivo** apenas. `season_agnostic?: boolean` opcional em `download.queued.v1` e `download.files-selected.v1` (shape `episodes`) para alinhar executor; nenhum campo obrigatório renomeado/removido, nenhum tópico/rota nova. Executor `media-stack` recebeu o mesmo guard (single-label) para não falhar com `narrow-failed: no-file`.

## Ban-list

- Proibido blocklist global/da série para falha transitória de cobertura; a exclusão do hash é row-local (apenas o fallback daquela linha).
- Proibida mudança incompatível no contrato de eventos de produção: apenas campo opcional aditivo (`season_agnostic`) é permitido; nenhum `AppTopic`/rota/route nova no event-hub; `download.queued` permanece durável via `queue_outbox` (spec 59) — nunca publicar fora do outbox, nunca marcar `delivered` sem id numérico de evento, nunca limpar outbox pendente fora da transição da fila, nunca mover linha fora de `cancelled`.
- Proibido deploy/publicação manual: deploy só pela pipeline do hub (`nervature-release`) ou `hub-deploy.sh` para self-deploy do hub; nenhum `docker build`/`docker compose up` ad-hoc para entregar serviço, nenhuma edição de compose/.env vivo, nenhum GitHub Actions como caminho de deploy.
- Proibido alterar compose, infraestrutura de stack, Dockerfile ou imagem publicada.
- Proibido alterar ranking/score, penalizar packs ou mudar a preferência PT-BR.
- Proibido relaxar/apagar testes existentes ou reduzir cobertura; mudanças no executor limitadas ao guard explícito do Approach 2 com testes.
- Proibido que a ação sobre um torrent/linha/episódio/temporada/série mude estado, arquivos, flags wanted ou labels de outro torrent ou de outra linha (isolamento é invariante duro, provado pelo harness).
- Proibido push, merge, deploy ou commit em `main`; commits locais apenas com caminhos explícitos.
- Proibido declarar `GATE: PASS` sem `node scripts/gate.sh` executado; proibido declarar correção sem teste que falha antes e passa depois.

## Critérios de aceite

- [ ] `classifyCoverage` é puro, unit-testado, resolve duplicados por versão (`S01E01.mkv` + `S01E01v2.mkv` não é ambíguo; dois arquivos distintos são) e sinaliza ambiguidade genuína; um duplicado nunca cobre um episódio diferente; `coverageReason` produz `pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>` / `null`.
- [ ] Linha cujo torrent não serve um episódio pedido não fica mais `published`: termina `failed` com `pack_missing_episode:<n>` (ou `swapped` para candidato real), o torrent pausado é removido entry-only (`deleteLocalData:false`) e NENHUMA linha de blocklist global/da série é escrita.
- [ ] `not_ready` (torrent/metadata ausente, `listFiles === []`) nunca falha a linha (sem transição, sem remoção); pack completo nunca é tocado (zero torrent ops).
- [ ] O grab de fallback não é recusado por `already_active` contra a linha em substituição (regressão pinada: sem `excludeDownloadId` o grab seria recusado; com ele, a linha substituta existe).
- [ ] O veredito de cobertura no watchdog preempta o veredito de health de swarm saudável para a mesma linha; linha `not_ready` fica intocada numa passada.
- [ ] `recomputeWantedAfterTerminal` não remove mais torrent compartilhado enquanto outra temporada está ativa; cancel e recompute concordam (remoção hash-wide, republish season-scoped).
- [ ] Todas as invariantes de isolamento da matriz de segurança do harness continuam válidas (operar em um torrent/linha/episódio/temporada/série deixa os outros byte-idênticos); a characterization de swap da matriz é atualizada para o comportamento coverage-aware com comentário explicando a mudança.
- [ ] Ranking/score inalterado; `download.queued` segue durável via `queue_outbox`; `node scripts/gate.sh` imprime `GATE: PASS`; nenhuma mudança de contrato de eventos de produção, compose ou deploy; nenhum push/merge/deploy.