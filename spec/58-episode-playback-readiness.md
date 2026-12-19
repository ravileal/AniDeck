Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de comecar.

# 58 — EP importado nao e "baixado" antes de playback validado

## Contexto e evidencia

Incidente Dragon Ball Z S2E2/S2E3 (logs `media-stack-60f0fdac`, 18–19/12/2026):
- o arquivo S02E03 foi colocado em `/animes/Dragon Ball Z/...` e o `ImportFiles` registrou
  `player_unreachable`, mas o import seguiu gravando `episode_files` + `episodes.has_file=1`;
- na UI o front pediu `GET /episodes/:id/playback`, recebeu 502/erro, transformou em `null`/
  `unanswered`, e `fileStep`/`deriveEpisodeCardState` pintaram **baixado/success**, selo
  "Pronto para assistir" e habilitaram play;
- o verdict do player so vivia em memoria (`PlayerProbes`) e o `PlayerState` derivava ausencia
  de verdict como `ready`; depois de restart/eviccao a API tambem dizia pronto.

Duas verdades precisam ficar separadas: **arquivo no disco** (`has_file`/`episode_files`) nao e
o mesmo que **pronto para assistir** (playback validado).

## Contrato

### 1. Verdade de disco (nao pode regredir)

- Importer continua gravando `episode_files` + `episodes.has_file=1` para todo arquivo colocado,
  mesmo quando o probe de playback falha (`player_unreachable`, timeout, 5xx).
- O import continua `imported` (nao vira `failed`, nao e bloqueado, nao e reenfileirado) e
  `media.imported` continua sendo publicado uma vez. Player fora do ar nao apaga `has_file` nem
  `episode_files`.
- Delete/forget limpa arquivo e verdict persistido; `file_missing`/arquivo sumido vira `no_file`.
- Pack: somente episodios cujo arquivo foi efetivamente `placed` recebem `has_file`/verdict;
  irmaos sem arquivo continuam `has_file=0`/`no_file`, sem verdict.

### 2. Verdade de prontidao/playback (duravel)

Estados de playback: `no_file | unverified | player_unavailable | ready`.

- **Sem verdict persistido** (legado, scan/boot, recém-importado antes do probe) => `unverified`,
  nunca `ready`.
- **Probe falhou** (`player_unreachable`/timeout/erro de leitura) => `player_unavailable` com
  reason nomeado persistido; nao e sucesso.
- **Probe OK** => `ready`, somente com playback verificavel (`enabled:true` no contrato atual).
- Persistir o verdict em SQLite por arquivo importado (migracao aditiva nova; nunca editar
  migracao antiga), com identidade do arquivo suficiente para invalidar quando o arquivo mudar
  (path/size/mtime ou equivalente ja disponivel no schema). Linhas antigas de `episode_files`
  ficam `unverified`; `has_file` e bytes existentes preservados.
- `ImportFiles.verify` retorna os verdicts por arquivo colocado; `ImporterService`/`ImportRecorder`
  gravam o verdict junto do `persist`. Probe falho nao impede o import.
- Regra anti-regressao: arquivo ja `ready` com mesma identidade path/size/mtime nao regride para
  `unverified`/`player_unavailable` por um probe transitorio posterior; arquivo substituido
  (identidade mudou) invalida o verdict antigo.
- `forgetFiles`/delete e `file_missing` limpam/ignoram o verdict antigo.
- API/DB: `EpisodeDTO.playback.state` ganha `unverified` e reflete o verdict persistido;
  `status` nunca pode ser `ready`/equivalente a baixado com `unverified`/`player_unavailable`/
  `no_file`. Atualizar DTOs API + tipos web + `docs/contracts.md` (e `docs/architecture.md` se
  necessario) para o novo estado/contrato.

### 3. UI/Web

- A UI nao pode tratar falha/timeout/502/ausencia de resposta de `GET /playback` como sucesso:
  usar o estado de playback do `EpisodeDTO` como fallback imediato e mostrar
  `unverified`/`player_unavailable` como estado **nao-sucesso** (texto neutro/alerta, ex. "nao
  verificado"/"player indisponivel", com retry).
- Somente `ready` + playback `enabled:true` pode renderizar:
  `baixado`/badge `success`, selo "Pronto para assistir", `downloadedEntry`/acoes equivalentes
  e play. `unverified`/`player_unavailable` nao podem ter badge/selo de sucesso nem play.
- `unanswered` existente nao pode mais ser mapeado para sucesso/baixado; deve ser estado neutro
  de verificacao/retry ou removido/renomeado se o fluxo novo o tornar obsoleto.
- Delete continua disponivel quando ha arquivo no disco; retry de verificacao/playback deve
  atualizar UI imediatamente apos verdict OK (invalidacao de cache inclui estado/verdict).
- `watch`/acao de abrir episodio so considera pronto com playback `ready`, nunca apenas por
  `imported`/`has_file=true`.
- Antes de codar front, carregar a skill `web-design-guidelines` e validar contra ela; manter
  design system/tokens/contrato visual; testes de componente e visual existentes que fixavam o
  comportamento enganoso (ex.: `unanswered` como baixado/success/selo) devem ser atualizados
  intencionalmente com assercoes positivas e negativas.

## Fora de escopo (backlog separado)

- Outbox/retry duravel do `download.queued` no AniDeck (`40bed6fe`, `eventId null`).
- `transmission-add` metadata-unavailable/paused, investigacao do Transmission/DB/filesystem.
- `player` DNS/rede/saude do stack (`ENOTFOUND player`).

## Owner paths

Backend/API/DB:
- `apps/api/src/importer/{importer.files,importer.service,importer.recorder}.ts` + specs/test dirs
- `apps/api/src/player/{player.probes,player.port,player.failures}.ts` (se necessario) + specs
- `apps/api/src/db/migrations/` (nova migracao) + `migrations/index.ts`,
  `db/types/{episode.types.ts}`, `db/rows/episode-file.row.ts`, `db/repositories/episode.repository.ts`
  (ou arquivos equivalentes comprovados pelo schema atual) + `test/db/schema-contract.spec.ts`
- `apps/api/src/series/{series.episode.dto,series.episode.status,series.episode.build,series.read,series.mapper}.ts`
  + specs
- `docs/contracts.md`, `docs/architecture.md` (somente o contrato tocado)

Front:
- `apps/web/src/api/types/episode.ts`, `apps/web/src/api/tv/{calls,normalize}.ts` (se tocado)
- `apps/web/src/tv/episode/{useEpisodeData,episodePlayback,state,statusTag,row,display,stillNote,copy,actions}.ts`
- `apps/web/src/tv/episode/episode-card/{plain.tsx,service/state.ts,service/tagOrb.ts,media-item/double-button/stateActionConfig.ts}`
- `apps/web/src/tv/focus/series/{labels.ts,watch.ts}`
- testes web/component/visual (`apps/web/src/**/*.test.*`, `tests/visual/*`, baseline se mudanca
  visual intencional)
- `TODO.md` (status/evidencias desta frente), `spec/58-episode-playback-readiness.md`

## Ban-list

- Nao fazer `verify` lancar erro/falhar import, criar blocklist ou limpar `episode_files`/`has_file`
  por player fora; nao voltar fila `imported` para `downloading/failed` por probe.
- Nao marcar episodios do pack por `row.episodes`; so arquivos `placed`.
- Nao pintar `unanswered`/pendente/`unverified`/`player_unavailable` como `baixado/success`/selo/
  pronto; nao tratar erro HTTP de `/playback` como sucesso; nao habilitar play sem `enabled:true`.
- Nao alterar `contracts/player/*` nem `contracts-drift-baseline.json` para esconder drift; nao
  relaxar tolerancias/baseline visual sem mudanca intencional revisada; nao editar migracoes antigas.
- Nao tocar arquivos sujos do checkout principal (`apps/web/src/tv/TvLogsRoute.test.tsx`,
  `TvTopNav.tsx`, evidencia docs/logs) nem outra worktree.
- Nao fazer merge/push/deploy/deploy no sandbox real; nao usar Docker daemon/producao; nao
  aumentar timeout de teste para esconder falha; nao incluir outbox/Transmission nesta frente.
- Disco: pre-check `df -k /home`; piso `11010048 KiB`; nao cruzar o piso em builds/testes; usar
  `pnpm` cache compartilhado; um executor por worktree.

## Aceite (medir antes/durante/depois, positivo + negativo)

1. **Backend RED->GREEN:** comportamento atual falha em teste novo:
   - import com `player_unreachable` persistido: `episode_files`/`has_file=1`, fila `imported`,
     `media.imported` 1x, verdict `player_unavailable` persistido (sobrevive a restart/leitura de
     novo servico), API `playback.state=player_unavailable`, nunca `ready`; retry probe OK grava
     `ready` e reflete na API; delete limpa verdict e `has_file`.
   - legado: `episode_files`/`has_file=1` sem verdict => `unverified` (nao `ready`), bytes/has_file
     preservados; probe OK => `ready`.
   - pack: so E03 colocado tem verdict; E02/E04 sem arquivo continuam `no_file`/`has_file=0`.
   - identidade: `ready` com mesmo path/size/mtime nao regride em probe falho posterior; arquivo
     alterado invalida verdict; `file_missing` => `no_file`.
2. **Front RED->GREEN:** testes de estado/render provam:
   - `has_file + player_unavailable` e `has_file + unverified` (inclusive quando `/playback`
     responde 502/falha/timeout/pendente) mostram estado neutro/alerta/retry, **sem** "baixado",
     sem success badge/selo, sem "Pronto para assistir", sem play; delete permanece.
   - `ready` + `enabled:true` mostra baixado/success/selo/play.
   - transicao durante->depois: falha inicial -> retry -> probe OK muda a UI para pronto e
     invalida cache; falha transitoria posterior em arquivo ready nao volta a enganar.
   - `watch` nao abre episodio so por `imported`/`has_file`.
   - testes antigos que fixavam `unanswered` como sucesso foram ajustados intencionalmente;
     nenhum teste existente afrouxado sem justificativa.
3. **Contrato/visual:** `docs/contracts.md` atualizado; `scripts/contract-drift` limpo; rodar gate
   do repo (`node scripts/gate.sh`/equivalentes aplicaveis), `nx test api`, `nx test web`,
   `pnpm visual` (e `VISUAL_UPDATE=1` apenas se mudanca visual intencional com diff conferido);
   capturar prints/evidencia dos estados afetados conforme regra de front e `web-design-guidelines`.
4. **Processo:** commits locais convencionais com paths explicitos na branch
   `fix/episode-playback-readiness`; `TODO.md` atualizado na mesma acao de cada status; reviewer
   separado read-only por item de aceite (front com prints/screenshot), correcoes/re-review; relatorio
   com SHA, suites/numeros, disco. Sem merge/push/deploy sem ok explicito do operador.

## TODO (processo)

- [pending] Task 1 (backend/DB/API): RED->GREEN dos verdicts persistentes, import/API/legado/pack/
  identidade/delete, migracao aditiva + contrato docs; suites API e contrato medidas; commit local.
- [pending] Task 2 (front): carregar `web-design-guidelines`; RED->GREEN de estados/fallback 502/
  retry/ready/watch; testes componente+visual e prints; suites web/gate/visual medidas; commit local.
- [pending] Reviewer separado read-only por item de aceite + correcoes/re-review; gate do gestor;
  merge/push/deploy so com ok do operador.


## Review round 1 — correções (medido)

Executado na branch `fix/episode-playback-readiness` sobre `25a5d99a`, com `spec/58-review-round1.md` versionado neste commit.

- **RED->GREEN backend (I-1, M-3, M-4):** `apps/api/test/importer/playback-readiness.spec.ts` RED `3 failed | 5 passed (8)`; GREEN `8 passed (8)`. Cobertura nova: `ready + probe refused => player_unavailable/player_refused` e `enabled:false`; retry com `LIBRARY_PATH` em symlink persistindo verdict no row pelo path original; `PLAYER_ENABLED=0` ou `PLAYER_URL=''` lendo `ready` persistido como `unverified`/`status:'failed'` sem apagar o verdict do banco. Suite completa API: RED intermediário `3 failed | 2096 passed | 1 skipped (2100)` por 3 fixtures legadas que gravavam `ready` sem playback configurado — ajustadas para configurar playback no cenário (sem afrouxar asserts); GREEN `174 passed | 1 skipped` arquivos (175), `2099 passed | 1 skipped` testes (2100).
- **RED->GREEN front (M-1, M-2, M-5):** 6 arquivos focados (`statusTag`, `display`, `facade`, `state`, `useStartWatch`, `playbackReadiness`) RED `11 failed | 159 passed (170)`; GREEN `170 passed (170)`. Suite web completa GREEN: 102 arquivos, 1526 testes. Cobertura nova: tag `arquivo ausente` para `file_missing`/`no_file` com `hasFile=true` em display, statusTag, facade e componente renderizado (e `player indisponível` preservado para `player_unavailable`); aria `Verificar playback de <code>` em `unanswered`; `library_file,player_refused:outside_library` normalizado para `player_refused` no card e no watch.
- **Visual (I-2):** pré-fix o retry tinha corrida (spec antiga 9 passed/3 skipped em 32.5s com retry 8.2s; reviewer mediu 8 passed/1 failed/3 skipped). Stub reescrito com fila de resolvers + `released` e screenshots com fontes/2 rAF + `animations:'disabled'`. Pós-fix 3 rodadas nos 4 projetos: `9 passed | 3 skipped` (1920 só tira prints; 8.4s/9.1s/7.8s), retry ~0.8–1.4s, hashes sha256 idênticos nas 3 rodadas: ready `dd8ae5b16208fd82edf0f6a7d1797fddeafd25769749780f684a2db301e245a7`, states `7997329068454700203ce003c5f7c60958f74d77312f5bee37f7ec1b90f651ab`, verifying `eb0b367348e5d6812cab855d3cc1c1a0cd2b02b103a2dea3ed64056bf9b8abee`.
- **Gate/contrato/disco:** `node scripts/gate.sh` → `GATE: PASS` (8/10 steps; player-contract skipped player down, visual skipped sem `VISUAL=1`); `node scripts/contract-drift.mjs --strict` sem drift novo (baseline 4 findings, 0 new); `quality` PASS com `quality-baseline.json` atualizado via `--update --force` para crescimento justificado dos arquivos tocados; `/home` ficou em 26.36M–26.90M KiB livres durante a frente (piso 11.0M).
- **Skill/front:** `web-design-guidelines` carregada antes de alterar front; sem CSS/cores/tokens novos, microcopy pt-BR clara e aria-label com ação/código; prints conferidos.
