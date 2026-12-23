Leia `/home/ravi/AGENTS-DEVELOPMENT.md` inteiro antes de começar.

# 61 — Fake Transmission Server (test double)

## Objetivo

Um servidor HTTP fake, determinístico e sem dependências novas que fala o RPC do Transmission e simula configurações diversas de torrent (packs, arquivos faltando/duplicados, metadados atrasados, falhas de RPC, torrents compartilhados), com uma matriz de cenários reutilizável pelos testes da API, pela suíte de contrato do gate e por um smoke opt-in do executor real.

## Arquitetura

O double vive isolado em `tests/fake-transmission/`: um servidor Node ESM (`node:http`) com estado em memória, relógio virtual, injeção de falhas e API de controle `/__control/*`; um modelo puro de cenário com builders e presets; e um cliente auxiliar de RPC/controle. Os testes usam três camadas:

1. **Contrato do fake** — `scripts/fake-transmission-*.test.mjs` (roda no passo `contracts` do gate via `node scripts/gate.sh`).
2. **Integração HTTP real da API** — `apps/api/test/queue/fake-transmission*.spec.ts` com `TransmissionClient` real + `createQueueTestApp({env:{TRANSMISSION_URL}})`.
3. **Smoke opt-in do executor real** — `tests/fake-transmission/executor-smoke.sh` roda `transmission-add.sh` e `torrent-health.sh` reais dentro de `hub-executor:local` (fora do gate).

O E2E com Transmission real + tracker local (`scripts/e2e-queue.sh`) continua sendo a prova de fio real e **não é substituído**.

## O que NÃO é este plano

- Não altera seleção, score, parser, watchdog, executor ou contrato de eventos.
- Não substitui o Transmission real no `scripts/e2e-queue.sh`.
- Não cria tracker novo (já existe `tests/queue-e2e/sandbox.py`).
- Não muda portas, compose de produção, pipeline de deploy ou imagem publicada.
- Não faz push, merge, deploy ou commit em `main`.

## Escopo detalhado

| Arquivo | Responsabilidade |
|---------|------------------|
| `tests/fake-transmission/scenario.mjs` | Modelo puro: `seededInfoHash`, `makeFile`, `makeTorrent`, `episodeFileName`, `normaliseScenario`, 23 `PRESETS` (incl. `pack-missing-e08-duplicate-e18` DBZ), `buildPreset`. |
| `tests/fake-transmission/server.mjs` | Servidor HTTP: RPC Transmission (handshake 409, auth, rotação de sessão, projeção de `fields`, `files`/`fileStats` paralelos, add/set/start/stop/remove/fila/sessão), relógio virtual, timeline, metadata atrasada/ausente, falhas injetáveis (http-500, result-error, invalid-json, disconnect, delay), hash divergente, remoção recusada, API `/__control/*` (state, advance, torrents/:hash, reset), CLI com port-file + SIGTERM. |
| `tests/fake-transmission/client.mjs` | `FakeTransmissionClient` (RPC + controle) + `startFakeTransmission` (spawn CLI, wait readiness, cleanup). |
| `tests/fake-transmission/executor-smoke.sh` | Opt-in: sobe fake em porta efêmera, roda `transmission-add.sh` + `torrent-health.sh` reais em `hub-executor:local` (`--network host`), valida estado via `/__control/state`, cleanup por trap. 7 casos: narrowing season-pack, pack DBZ sem E08 (exit 3), duplicado E03, metadata atrasada/timeout, add-duplicate, torrent-health. Não entra no gate. |
| `apps/api/test/queue/fake-transmission.ts` | Harness TS: `startFakeTransmissionServer` (spawn CLI fake, wait port-file + `/__control/state`, client RPC/control tipado, `stop()` idempotente com SIGTERM→SIGKILL). |
| `apps/api/test/queue/fake-transmission.http.spec.ts` | 13 testes: `TransmissionClient` real sobre TCP (`listFiles`, metadata atrasada, remoção seletiva `deleteLocalData` true/false, hash ausente, falhas HTTP/JSON/disconnect/timeout, Basic auth/rotação 409, API completa `GET/POST /queue/:id/files` com idempotência, isolamento `two-series-isolation`). |
| `apps/api/test/queue/fake-transmission.safety.spec.ts` | 29 testes: leitura de 10 presets + DBZ (291 arquivos, 290 únicos, E08 ausente, E18 duplicado), metadata atrasada/timeout, torrent compartilhado entre episódios/temporadas (recompute republisha irmão, remove só no último terminal), cancel/swap sem tocar vizinho, remoção externa/reconcile, retry/re-add, mesmo hash em dois indexers, busca/download de outro episódio continua `download.queued`, identidade/remoção seletiva. |

## Contratos de aceitação

- `node --test scripts/fake-transmission-*.test.mjs` → **22/22 testes verdes** (modelo 6, servidor 8, falhas 8).
- `pnpm -s exec nx test api --skip-nx-cache -- --run test/queue/fake-transmission.http.spec.ts test/queue/fake-transmission.safety.spec.ts` → **42/42 testes verdes**.
- `bash tests/fake-transmission/executor-smoke.sh` → **`EXECUTOR_SMOKE: PASS`** (7/7 casos, fora do gate).
- `node scripts/gate.sh` → **`GATE: PASS`** (8/10; player-contract e visual skipped por ambiente).
- `git diff --check` limpo; nenhum arquivo de produção/compose/deploy alterado.
- Documentação: `tests/fake-transmission/README.md` (o que é/não é, CLI, handshake, API controle, schema cenário, presets, 3 camadas de teste, garantias), `docs/queue-e2e.md` (seção "Fake vs Real"), `README.md` (Verify), `docs/quality-gates.md` (passo `contracts` coleta `fake-transmission-*.test.mjs` por glob; smoke é opt-in).

## Fora de escopo deste spec (próximos specs)

- Correção de fallback/cobertura de episódios (pack faltando/ambíguo → remover torrent pausado, tentar próximo candidato, `failed` legível, sem blocklist global) — **spec 62**.
- Correção do swap `already_active` e alinhamento season×hash — **spec 62**.

## Referências

- Plano detalhado: `docs/superpowers/plans/2026-12-22-fake-transmission-server.md`
- Implementação feita no worktree `feat/fake-transmission` (branch `feat/fake-transmission`, base `main`).
- Harness usado pelo spec 62 (pack coverage fallback).