Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 62 — Pack Coverage & Fallback (DBZ fix)

## Objetivo

Quando a lista REAL de arquivos de um release selecionado não serve os episódios que uma linha da fila pediu (episódio faltando, ou duplicado/ambíguo), a linha não pode ficar presa em `published`: remover só o torrent pausado, cair no próximo candidato ranqueado ou terminar a linha em `failed` com motivo legível — sem tocar em nenhum outro torrent, episódio, temporada ou série.

## Contexto

Caso de produção medido: release `1147` (`[King Cold] Dragon Ball Z 1-291`), 291 arquivos / 290 episódios únicos / E08 ausente / E18 duplicado, torrent pausado em 0%, linha presa em `published`, entrega do hub em `permanent_failure`. O executor (`transmission-add.sh` → `narrow-failed: no-file`, exit 3) já pausa o torrent, mas nunca avisa a API.

O harness de teste já existe e é verde: **spec 61** (Fake Transmission Server) provê o double RPC com 23 presets (incluindo o pack DBZ), testes de contrato no gate, integração API real via HTTP e smoke opt-in do executor real.

## Arquitetura

Fix **API-only** (sem mudança no executor/media-stack): o watchdog faz um *coverage check* — lê a lista real de arquivos (`TransmissionClient.listFiles`), classifica contra os episódios pedidos com o matcher compartilhado + regra de versão `vN`, e em falha de cobertura: remove só o torrent pausado (`deleteLocalData:false`), exclui o hash **row-local** (nunca blocklist global), pega o próximo candidato ranqueado pela cadeia existente (`TorrentSwapService`) ou termina a linha `failed` com `lastError = pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>`.

## O que já está feito (verde, `GATE: PASS`)

| Item | Descrição | Commit |
|------|-----------|--------|
| **PC-1** | Worktree `feat/pack-coverage-fallback` (base `feat/fake-transmission`), spec 62, TODO | `eba5385a` |
| **PC-2** | `classifyCoverage` puro (`apps/api/src/queue/pack-coverage.ts`): matcher compartilhado + regra de versão `vN` (basename idêntico exceto `vN` final → maior versão vence; sem sufixo = v1; empate/mixed-ext/core distinto → ambiguous com `chosen: null`), `coverageReason`, 19 testes (incl. DBZ 291 arquivos, E08 missing, E18 resolvido por v2). | `e90b7b0f` |
| **PC-3** | `QueueCoverageService.checkRow` (`coverage.service.ts`): lê lista REAL via `listFiles`, classifica com alvo single-season (evita colisão cross-season), falha remove só torrent pausado entry-only, nunca escreve blocklist, NÃO transiciona a linha (Task 4 faz fail/swap). Cross-season guard: antes de `removeTorrent`, `activeRowsForHash` sem filtro de season → se outra temporada viva depende do hash, mantém o torrent e devolve verdict/reason. 10 testes (DBZ, duplicado, metadata, season-scope, shared-hash union, cross-season S1↔S2). | `ce47b278` + fix `7eea17fd` |

## O que falta (TODO — este spec cobre PC-4 a PC-8)

### PC-4 — Fallback para o próximo candidato ranqueado + fix `already_active`

**Objetivo:** Em falha de cobertura, pegar o próximo candidato ranqueado pela cadeia existente (`TorrentSwapService`) para os mesmos episódios, **sem ser barrado por `GrabService.rejectEpisodeAlreadyActive`** contra a própria linha em substituição.

**Mudanças necessárias:**
1. `GrabService.grab` + `rejectEpisodeAlreadyActive`: aceitar `excludeDownloadId` opcional → pular essa linha ao checar `findActiveByEpisode`.
2. `TorrentSwapService.swap`: nova opção `failOnNoCandidate` + `coverageReason` → caminho de cobertura **falha a linha** (em vez de keep-instead-of-fail do health path) quando não há candidato.
3. Serviço de fallback (novo `CoverageFallbackService` ou extensão do `QueueCoverageService`): em `checkRow` com verdict `failed`/`ambiguous`, chamar swap com `excludeDownloadId = item.id` e `failOnNoCandidate = true`.
4. Sem candidato → transiciona linha `failed` com `lastError = coverageReason` (`pack_missing_episode:<n>` / `pack_ambiguous_episode:<n>`). Sem blocklist global.
5. Teste: preset DBZ + candidato armazenado mais saudável cobrindo E08 → linha original `swapped` + nova linha `published` + `download.queued` para candidato; hash original **não** em blocklist; outra série intocada.

### PC-5 — Cobertura no watchdog (veredito preempta health)

**Objetivo:** O `TorrentWatchdogService.runOnce` deve rodar o coverage check **antes** do health probe para cada linha in-flight, e um veredito de cobertura (`failed`/`ambiguous`) preempta o caminho de health/strike para aquela linha. Linhas `not_ready` ficam intocadas.

**Mudanças:**
- `TorrentWatchdogService` injeta `QueueCoverageService`.
- Em `runOnce`/`judge`: para cada linha due, se `listFiles` não vazio → roda `checkRow`; se `failed`/`ambiguous` → transiciona via fallback (Task 4) e **pula** o health probe para essa linha.
- Teste: linha `published` no preset DBZ + health probe `healthy` → coverage ainda falha a linha (prova que preempta saúde). Linha `metadata-delayed` → `not_ready` intocada.

### PC-6 — Alinhamento season×hash em `active-episodes.ts`

**Objetivo:** Corrigir a assimetria documentada: cancel é hash-wide (irmão de outra temporada mantém o torrent e re-seleciona), mas `recomputeWantedAfterTerminal` é season-scoped (terminal de uma temporada remove o torrent mesmo com a outra ativa no mesmo hash). Ambos devem concordar: **REMOVE é hash-wide** (temporada irmã ativa mantém o torrent), republish continua season-scoped.

**Mudanças:**
- `recomputeWantedAfterTerminal`: antes de remover (`removeTorrent(hash, false)`), checar `activeRowsForHash(queue, hash)` **sem filtro de season** — se houver linha viva em OUTRA temporada, manter o torrent (`deleteLocalData:false` NÃO chamado) e só republicar o union season-scoped.
- Estender `wanted-recompute.spec.ts` com casos cross-season: S1 terminal enquanto S2 ativa → torrent mantido, union de S2 republicado; ambas terminais → removido uma vez `deleteLocalData:false`.

### PC-7 — Documentação

Atualizar:
- `README.md` / `docs/architecture.md` (seção Queue + Watchdog + Fallback).
- `docs/contracts.md` (novos motivos `failed`: `pack_missing_episode:<n>`, `pack_ambiguous_episode:<n>`, regra de versão `vN`, exclusão row-local, alinhamento season×hash).
- `docs/quality-gates.md` (se houver novo passo de teste).
- `README.md` (seção Verify: comandos de teste focados).

### PC-8 — Verificação final + commit explícito

- Suítes focadas: `nx test api --skip-nx-cache -- --run test/queue/pack-coverage.spec.ts test/queue/coverage.fallback.spec.ts` (esperado: PC-2 19 + PC-3 10 + PC-4/5/6 novos = verde).
- `node scripts/gate.sh` → **`GATE: PASS`** (8/10).
- `git diff --check` limpo.
- `TODO.md` atualizado com números reais (PC-4..PC-8 → done, medições).
- Commit final com caminhos explícitos. **Sem push/merge/deploy.**

## Regras globais (herdadas do spec 61)

- Deploy/publish é hub pipeline only; este spec muda api source + testes + docs só.
- `download.queued` durável via `queue_outbox` (spec 59): nunca publicar fora do outbox, nunca marcar `delivered` sem event id numérico, nunca limpar outbox pendente fora da transação, nunca mover linha fora de `cancelled`.
- Nunca blocklist global/series-wide por falha transitória de cobertura; exclusão é row-local (esta linha só).
- Preservar ranking/score exato (verdict rank, `HEALTH_ORDER_BONUS=32` seeders ≥ 10, seeders, fetchedAt, id; `seeders === 0` é morto). Não penalizar packs; PT-BR inalterado.
- Isolamento é invariante dura: atuar num torrent/linha/episódio/temporada/série nunca muda outro.
- Nomes/flags/rotas/eventos/logs em inglês; conversa em PT.
- Bug fixes nascem com teste que falha antes e passa depois.
- `node scripts/gate.sh` → `GATE: PASS` antes de done.

## Dependência

- **Spec 61** (Fake Transmission Server) — já implementado e verde, provê o harness que este spec consome.

## Referências

- Plano detalhado: `docs/superpowers/plans/2026-12-22-pack-coverage-fallback.md`
- Worktree de implementação: `feat/pack-coverage-fallback` (base `feat/fake-transmission`, HEAD `7eea17fd`).
- Spec 61: `spec/61-fake-transmission-server.md`