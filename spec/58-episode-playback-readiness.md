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
