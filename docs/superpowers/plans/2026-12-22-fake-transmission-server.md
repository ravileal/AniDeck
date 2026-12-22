# Servidor Fake de Torrents (Transmission RPC) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ter um servidor HTTP fake, determinístico e sem dependências novas que fala o RPC do Transmission e simula configurações diversas de torrent (packs, arquivos faltando/duplicados, metadados atrasados, falhas de RPC, torrents compartilhados), com uma matriz de cenários reutilizável pelos testes da API, pela suíte de contrato do gate e por um smoke opt-in do executor real.

**Architecture:** O double vive isolado em `tests/fake-transmission/`: um servidor Node ESM (`node:http`) com estado em memória, relógio virtual, injeção de falhas e API de controle `/__control/*`; um modelo puro de cenário com builders e presets; e um cliente auxiliar de RPC/controle. Os testes usam três camadas: (1) contrato do próprio fake em `scripts/fake-transmission-*.test.mjs`, coletado automaticamente pelo passo `contracts` do gate; (2) integração real da API via HTTP (`createQueueTestApp` + `TRANSMISSION_URL` apontando para o fake), provando `TransmissionClient`, `QueueFilesService`, seleção, isolamento de torrents e episódios compartilhados; (3) smoke opt-in do executor real (`transmission-add.sh`, `torrent-health.sh`) dentro de `hub-executor:local`, fora do gate. O E2E com Transmission real + tracker local continua sendo a prova de fio real e não é substituído.

**Tech Stack:** Node 22+ ESM sem dependências (`node:http`, `node:crypto`, `node:test`, `fetch`), TypeScript/Vitest/NestJS já existentes na API, `bash` + Docker apenas no smoke opt-in. Nenhum arquivo de produção importa o fake.

**Spec/Contexto:** issue medida em produção: release `1147` (`[King Cold] Dragon Ball Z 1-291 ...`) foi escolhido com 11 seeders, mas o pack tem 291 arquivos, não nomeia `S01E08` e repete `S01E18`; o torrent ficou pausado em 0% e a linha da fila continuou `published` enquanto a entrega do hub virou `permanent_failure`. O fake precisa reproduzir esses formatos e provar que qualquer correção futura não quebra buscas/downloads de outros torrents, séries ou episódios.

## Fora de escopo deste plano

- Alterar seleção, score, parser, watchdog, executor ou contrato de eventos para implementar o fallback de pack incompleto/ambíguo. Este plano entrega o observatório e os testes de segurança; a correção de produto é o próximo plano, que consumirá esta matriz.
- Substituir o Transmission real no `scripts/e2e-queue.sh`. O fake não move bytes nem fala BitTorrent; o tracker/Transmission reais continuam obrigatórios para importação e progresso de arquivo.
- Criar tracker novo: `tests/queue-e2e/sandbox.py` já tem tracker HTTP mínimo e SSE.
- Mudar portas, compose de produção, pipeline de deploy ou qualquer imagem publicada.

## Cobertura: suíte atual preservada + lacunas novas

O plano **não troca nem reduz** a cobertura atual: a suíte existente continua rodando no gate sem alteração de expectativas (exceto se um teste existente já estiver errado e for corrigido com justificativa). O fake adiciona uma camada de integração sobre RPC HTTP real para os casos que hoje só existem como stub, teste de shell em outro repo ou não têm cobertura nenhuma.

| Caso já coberto hoje | Onde vive | Como este plano preserva e amplia |
| --- | --- | --- |
| ranking/score/verdict, zero-seeders fora, bônus de seeders | `series.selection.spec.ts`, `scoring.*.spec.ts`, `scoring.preview.spec.ts` | Testes intocados; cenário `healthy-and-stalled` roda o mesmo critério sobre releases reais no fake |
| pack queria episódios, extend/união, temporada separada | `queue.files.service.spec.ts`, `pack-wanted-journey.spec.ts`, `grab.service.spec.ts` | Testes intocados; `GET/POST /queue/:id/files` passa a falar HTTP real com o fake |
| torrent compartilhado / cancelamento de irmão | `queue.service.spec.ts`, `queue.cancel.episode.spec.ts`, `queue.cancel.pack.spec.ts` | Testes intocados; cenário `shared-hash-two-episodes` prova via RPC que o torrent irmão fica no fake e só o último sai |
| torrent sumiu do cliente / reconcile | `queue.reconcile.spec.ts`, `torrent-watchdog.orphan.spec.ts` | Testes intocados; novo caso remove o torrent pelo `/__control/torrents/:hash` e confirma `torrents: []` real |
| saúde ruim, stall, swap e limite de cadeia | `torrent-watchdog.service.spec.ts`, `torrent-swap.service.spec.ts`, `dto/torrent-health.dto.spec.ts` | Testes intocados; cenário `healthy-and-stalled` + snapshot do fake provam que o swap não toca no torrent saudável |
| outbox durável, retry, cancel, import | `outbox.service.spec.ts`, `outbox-integration.spec.ts`, `queue-retry-cancel.spec.ts`, `download-completed.spec.ts` | Testes intocados; cenário de retry/re-add após remoção prova que não nasce duplicata nem exclusão global |
| fluxo real de fila com Transmission/tracker | `scripts/e2e-queue.sh`, `scripts/e2e-sandbox.sh`, `e2e-player.sh` | Scripts e provas reais intocados; continuam opt-in e não são substituídos pelo fake |

| Lacuna atual que passa a ser cenário/teste | Onde entra neste plano |
| --- | --- |
| pack falta o episódio pedido (formato DBZ 291 arquivos, E08 ausente) | preset `pack-missing-e08-duplicate-e18`; Task 5 (leitura real), Task 6 (classificação/isolamento) e Task 7 (executor sai 3 e deixa pausado) |
| dois arquivos para o mesmo episódio / versões duplicadas | presets `duplicate-same-episode`, `versioned-duplicates`; Task 5/6 e Task 7 (log `ambiguous` + ambos wanted no baseline) |
| metadata atrasada e metadata que nunca chega | presets `metadata-delayed`, `metadata-timeout`; Task 4 (fake), Task 5 (`torrent_not_live` real) e Task 7 (executor espera/timeout) |
| torrent-add erro, duplicado e torrent já presente | presets `add-error`, `add-duplicate`; Task 3/4 e Task 7 |
| hash divergente e remoção recusada | presets `hash-mismatch`, `remove-refused`; Task 4/6 |
| mesmo infohash vindo de dois indexers | novo preset `same-hash-two-indexers`; Task 6 prova uma única entrada no cliente, união de episódios ativos e cancelamento seletivo |
| candidato saudável vs. morto/travado | novo preset `healthy-and-stalled` (dois torrents, um sem peers/parado, outro baixando); Task 6 roda seleção/watchdog/swap sobre os dois estados reais |
| completo e parcial (100% / 37%) | preset `already-complete-partial`; Task 5/6 verificam `percentDone`, `leftUntilDone` e `fileStats` sem rebaixar torrent completo |
| já-presente compartilhado, cancelar e depois retomar/re-adicionar | cenário com `shared-hash-two-episodes` + `add-duplicate` + ações de controle; Task 6 cobre retry/re-add e garante que não sobra exclusão global |
| fluxo de busca/download de outro episódio/série durante falha | Task 6 item 7: com cenário faltando/duplicado ativo, outro `POST /api/v1/queue` continua publicando `download.queued` e o fake só muda o hash alvo |
| falha de RPC/HTTP/timeout e rotação 409 | Task 4 e Task 5; cobre timeout de metadata, erro de protocolo e sessão rotacionada sem confundir com lista vazia |

**Regra de ouro:** os novos testes devem morder (falhar antes do fake existir ou antes da feature que testam). Onde o comportamento de produto ainda é o baseline conhecido (pack faltando continua `published`, executor sai 3), o teste é rotulado `characterization` e não é apresentado como correção; o plano seguinte de fallback substitui esse baseline por asserção de política.

## Regras globais do plano

- Branch/worktree: `git worktree add -b feat/fake-transmission /home/ravi/projects/.worktrees/AniDeck-fake-transmission main`. Nunca commitar em `main`; commits locais com caminhos explícitos; sem push, merge ou deploy.
- Gate obrigatório ao final: `node scripts/gate.sh` deve imprimir `GATE: PASS`.
- O fake só escuta em `127.0.0.1` por padrão e usa porta efêmera `0` nos testes; nunca há rede externa, download de fixture ou escrita em disco do projeto.
- Tempo é virtual: progresso, atraso de metadata e timeouts são controlados por contadores, `POST /__control/advance` e patches de estado; nenhum teste do gate depende de `sleep` longo. Atrasos de falha (`delay`) ficam abaixo de 500 ms.
- Toda resposta RPC segue o envelope real `{ "result": "...", "arguments": { ... } }`; o handshake 409 com `X-Transmission-Session-Id` é obrigatório, incluindo rotação de sessão.
- Cenários usam hashes hex de 40 caracteres derivados de `sha1(seed)`; nunca hashes reais, tokens ou segredos. Credenciais de auth são strings descartáveis de teste.
- O formato de `files` e `fileStats` é sempre paralelo e do mesmo tamanho; `files[]` traz `name`, `length`, `bytesCompleted`, e `fileStats[]` traz `wanted`, `priority`, `bytesCompleted`.
- Regressões de testes existentes não podem ser mascaradas: nenhum tolerance, skip ou alteração de fixture gravada sem justificativa no commit.

---

### Task 1: Worktree, plano e TODO

**Files:**
- Create: `docs/superpowers/plans/2026-12-22-fake-transmission-server.md` (este arquivo, copiado para o worktree)
- Modify: `TODO.md` (anexar seção nova no fim)

**Interfaces:**
- Consumes: checkout limpo em `main`.
- Produces: worktree `~/projects/.worktrees/AniDeck-fake-transmission` na branch `feat/fake-transmission`; seção `## Fake Transmission Server (test double)` no TODO com itens `FT-1` a `FT-9`.

- [ ] **Step 1: Criar o worktree isolado a partir de `main`**

Run:
```bash
git -C /home/ravi/projects/AniDeck status --short --branch
git -C /home/ravi/projects/AniDeck worktree add -b feat/fake-transmission /home/ravi/projects/.worktrees/AniDeck-fake-transmission main
cp /home/ravi/projects/AniDeck/docs/superpowers/plans/2026-12-22-fake-transmission-server.md /home/ravi/projects/.worktrees/AniDeck-fake-transmission/docs/superpowers/plans/2026-12-22-fake-transmission-server.md
```
Expected: worktree criado; `git -C <worktree> status --short` mostra apenas o plano novo.

- [ ] **Step 2: Adicionar a frente ao TODO**

Anexar ao fim de `TODO.md`:

```markdown
# Frente Fake Transmission Server (test double — branch `feat/fake-transmission`)

Plano: `docs/superpowers/plans/2026-12-22-fake-transmission-server.md`. Servidor HTTP fake do RPC do
Transmission para simular configurações de torrent sem rede/bytes; não altera produção.

- [ ] FT-1 — modelo de cenário + presets + testes de contrato do modelo — status: pending
- [ ] FT-2 — servidor RPC fake (handshake/auth/campos/métodos) + cliente auxiliar — status: pending
- [ ] FT-3 — metadata atrasada/ausente, relógio virtual, falhas e API de controle — status: pending
- [ ] FT-4 — integração HTTP real da API (`TransmissionClient`, `GET/POST /queue/:id/files`) — status: pending
- [ ] FT-5 — matriz de cenários e invariantes de isolamento (torrent irmão, outra série, sem blocklist global) — status: pending
- [ ] FT-6 — smoke opt-in do executor real contra o fake (`transmission-add.sh`, `torrent-health.sh`) — status: pending
- [ ] FT-7 — docs (`tests/fake-transmission/README.md`, `docs/queue-e2e.md`, `README.md`, `docs/quality-gates.md`) — status: pending
- [ ] FT-8 — suíte focada + gate (`GATE: PASS`) + números reais no TODO/plano — status: pending
- [ ] FT-9 — commit local explícito dos caminhos, sem push/merge/deploy — status: pending
```

- [ ] **Step 3: Commit de setup (somente docs)**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  TODO.md docs/superpowers/plans/2026-12-22-fake-transmission-server.md
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "docs: plan fake transmission torrent server harness"
```

---

### Task 2: Modelo de cenário, builders e catálogo de presets

**Files:**
- Create: `tests/fake-transmission/scenario.mjs`
- Create: `tests/fake-transmission/presets.mjs`
- Create: `tests/fake-transmission/README.md` (esqueleto inicial; completado na Task 7)
- Create: `scripts/fake-transmission-scenarios.test.mjs`

**Interfaces:**
- Consumes: nenhum código de produção.
- Produces:
  - `seededInfoHash(seed: string): string` — 40 hex minúsculos de `sha1`.
  - `normaliseScenario(input): Scenario` — valida e congela defaults.
  - `episodeFileName({ series, season, episode, style?, variant?, ext?, folder? }): string`
  - `makeTorrent(spec): TorrentSpec` e `makeFile(name, options): FileSpec`
  - `PRESETS: Record<string, Scenario>` e `presetNames(): string[]`
  - `buildPreset(name: string): Scenario` (cópia profunda para permitir override no teste)

**Escopo do modelo:**

```js
// tests/fake-transmission/scenario.mjs (formas exportadas)
export function seededInfoHash(seed) {}
export function makeFile(name, { length = 100_000_000, bytesCompleted = 0, wanted = true } = {}) {}
export function makeTorrent({
  infoHash,
  name,
  downloadDir = '/downloads',
  files,
  status = 4,          // 0 stopped, 3 download-wait, 4 downloading, 6 seeding
  percentDone,          // derivado dos arquivos quando omitido
  peersConnected = 10,
  rateDownload = 0,
  rateUpload = 0,
  addedDate,
  activityDate,
  error = 0,
  errorString = '',
  labels = [],
  metadata = { afterGets: 0, never: false },
  timeline = [],
  reportedHash,         // opcional: resposta com identidade divergente
  add = {},             // opcional: duplicate/error/remap
} = {}) {}
export function episodeFileName({ series, season, episode, style = 'SxxExx', variant, ext = 'mkv', folder } = {}) {}
export function normaliseScenario(input) {}
export function buildPreset(name) {}
export const PRESETS = {};
```

`normaliseScenario` deve rejeitar com erro legível: hash fora de `/^[0-9a-f]{40}$/`, arquivo com `length` negativo/não inteiro, `percentDone` fora de `[0,1]`, `afterGets` negativo, método de falha desconhecido, `timeline` fora de ordem. Deve normalizar arquivos (`bytesCompleted` limitado a `length`), derivar `totalSize`, `sizeWhenDone`, `leftUntilDone`, `percentDone` (quando omitido), `fileStats` paralelo e `wanted` inicial. `files` com mesmo basename em pastas diferentes ou com sufixo `v2` são permitidos de propósito.

**Presets obrigatórios da Task 2** (os presets podem ser compostos a partir dos builders; o catálogo final é validado na Task 5):

| preset | configuração mínima |
| --- | --- |
| `single-episode` | 1 arquivo `S01E01.mkv`, status 4, 12 peers |
| `season-pack-12` | 12 arquivos `S01E01..S01E12`, com extras `.nfo` |
| `pack-missing-e08-duplicate-e18` | formato DBZ: arquivos `S01E01..S01E291` exceto E08 e com E18 duas vezes (`[v2]`/pasta extra) → 291 arquivos, 290 episódios únicos |
| `duplicate-same-episode` | dois arquivos distintos que casam `S01E03` (ex.: `Show - S01E03.mkv` e `Show - S01E03 [BD].mkv`) |
| `versioned-duplicates` | `S01E01.mkv` e `S01E01v2.mkv` |
| `batch-unnamed-absolute` | arquivos `Show - 008.mkv` e `Show - 009.mkv` sem `SxxExx` |
| `multi-season-pack` | `S01E01..S01E12` e `S02E01..S02E12` em pastas de temporada |
| `nested-paths-extras` | pastas com espaços/Unicode, `.nfo`, `.ass`, fontes, sample, `OP/ED` |
| `zero-byte-and-oversized` | arquivo de vídeo com `length: 0`, outro com `length` > 1 TiB (só metadado) e um normal |
| `metadata-delayed` | `metadata.afterGets: 3`, arquivos só aparecem após 3 `torrent-get` do hash |
| `metadata-timeout` | `metadata.never: true` |
| `add-duplicate` | torrent já presente antes do `torrent-add` |
| `add-error` | `torrent-add` responde `result: "invalid or corrupt torrent file"` |
| `hash-mismatch` | `reportedHash` diferente do informado no magnet |
| `shared-hash-two-episodes` | pack único com E05 e E08 para duas linhas ativas do mesmo hash (formato S2E6/S2E8) |
| `shared-hash-two-seasons` | mesmo hash com arquivos S01 e S02 |
| `already-complete-partial` | um torrent 100% (status 6) e um parcial 37% com `bytesCompleted` por arquivo |
| `stalled-zero-peers` | status 4, `percentDone < 1`, `peersConnected: 0`, `addedDate`/`activityDate` antigos |
| `remove-refused` | `torrent-remove` responde erro |
| `auth-and-session-rotation` | Basic auth exigida e sessão rotacionada a cada 2 chamadas |
| `two-series-isolation` | dois torrents completos de séries diferentes com arquivos e labels distintos |
| `same-hash-two-indexers` | um torrent/um hash com dois títulos de release diferentes (Nyaa e TokyoTosho) para provar identidade única no cliente |
| `healthy-and-stalled` | torrent A parado/sem peers e antigo; torrent B baixando com peers e taxa > 0 no mesmo cliente |

- [ ] **Step 1: Escrever o teste que falha**

`scripts/fake-transmission-scenarios.test.mjs` usando `node:test` e `node:assert/strict`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PRESETS, buildPreset, seededInfoHash, episodeFileName } from '../tests/fake-transmission/scenario.mjs';
```

Cobrir:
1. `seededInfoHash('single-episode')` é estável entre chamadas e casa `/^[0-9a-f]{40}$/`; seeds diferentes geram hashes diferentes.
2. `episodeFileName` gera `Show - S01E08.mkv`, `Show - 08.mkv` (`style: 'number'`), `Show - S01E08v2.mkv` e preserva pasta.
3. Todo preset em `PRESETS` normaliza sem lançar e tem nome único; `buildPreset` devolve cópia mutável sem alterar `PRESETS`.
4. `files` e `fileStats` de todo preset normalizado têm o mesmo tamanho; todo `fileStats[i].wanted` é booleano; `bytesCompleted <= length`; `totalSize`/`leftUntilDone`/`percentDone` coerentes.
5. `pack-missing-e08-duplicate-e18`: 291 arquivos, nenhum casa E08, exatamente dois casam E18, e `duplicate-same-episode` tem dois matches para E03.
6. Rejeições: hash inválido, `length: -1`, `percentDone: 2`, `afterGets: -1`, `fault.kind` desconhecido, timeline fora de ordem.

Run: `node --test scripts/fake-transmission-scenarios.test.mjs`
Expected: falha por módulo inexistente.

- [ ] **Step 2: Implementar `scenario.mjs` e `presets.mjs` até os testes passarem**

Run: `node --test scripts/fake-transmission-scenarios.test.mjs`
Expected: todos os testes verdes.

- [ ] **Step 3: Commit**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  tests/fake-transmission/scenario.mjs tests/fake-transmission/presets.mjs \
  tests/fake-transmission/README.md scripts/fake-transmission-scenarios.test.mjs
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "feat(tests): add fake transmission scenario model and presets"
```

---

### Task 3: Servidor RPC fake (núcleo) e cliente auxiliar

**Files:**
- Create: `tests/fake-transmission/server.mjs`
- Create: `tests/fake-transmission/client.mjs`
- Create: `scripts/fake-transmission-server.test.mjs`

**Interfaces:**
- Consumes: `scenario.mjs`, `presets.mjs`.
- Produces:
  - `createFakeTransmission({ scenario, host = '127.0.0.1', port = 0, quiet = true }): Promise<FakeServer>` com `{ url, port, close(), state(), control(path, method, body), advance(ms), rpcRaw(body, headers) }`.
  - CLI `node tests/fake-transmission/server.mjs --scenario <preset|arquivo.json> --port 0 --port-file <arquivo> [--host 127.0.0.1] [--quiet]`; imprime `READY <url>` no stdout e grava JSON `{ "port": N, "url": "http://..." }` atomicamente no `--port-file`; encerra limpo em SIGTERM/SIGINT.
  - `tests/fake-transmission/client.mjs`: `class FakeTransmissionClient { rpc(method, args); raw(body, headers); state(); advance(ms); patchTorrent(hash, patch); reset(); }` e `startFakeTransmission({ scenario, portFile? }): Promise<{ client, child, url, stop() }>`.

**Contrato HTTP/RPC mínimo:**

- `POST /transmission/rpc`:
  - Sem `X-Transmission-Session-Id` ou com valor errado: HTTP `409`, header `X-Transmission-Session-Id: <id>`, corpo vazio/curto; a próxima requisição com o header correto é aceita.
  - Configuração opcional de auth Basic: sem/mal credencial → HTTP `401`; credencial correta → segue handshake 409.
  - Sessão pode rotacionar (`auth-and-session-rotation`): após N chamadas bem-sucedidas, a próxima com id antigo volta a 409 com id novo.
- Envelope de resposta sempre `{ "result": "success", "arguments": {...} }`; erro de RPC é HTTP 200 com `result` não-`success` quando o Transmission real faz assim; falhas HTTP/invalid JSON vêm de `faults`.
- `torrent-get`:
  - `fields` deve ser array; se ausente ou não-array → `{ "result": "no fields specified", "arguments": {} }` (paridade com a fixture real `apps/api/test/fixtures/transmission/torrent-get-error.json`).
  - `ids` aceita número, hash string, array misto ou omitido (= todos); hash desconhecido é omitido da resposta (`torrents: []`), nunca erro.
  - Projeta somente os campos pedidos; campo desconhecido é ignorado (comportamento real). Deve suportar todos os campos usados pelo código atual: `id`, `name`, `hashString`, `status`, `percentDone`, `rateDownload`, `rateUpload`, `eta`, `addedDate`, `activityDate`, `peersConnected`, `peersSendingToUs`, `peersGettingFromUs`, `seedsConnected`, `seedsSendingToUs`, `trackers`, `trackerStats`, `error`, `errorString`, `downloadDir`, `labels`, `files`, `fileStats`, `wanted`, `priorities`, `queuePosition`, `bandwidthPriority`, `leftUntilDone`, `sizeWhenDone`, `totalSize`, `doneDate`, `startDate`, `isFinished`, `metadataPercentComplete`, `magnetLink`, `comment`, `creator`, `dateCreated`, `isPrivate`, `pieceCount`, `pieceSize`.
  - `torrents[]` mantém ordem da fila/inserção; `files[]` e `fileStats[]` index-parallel; `id` numérico estável por sessão.
- `torrent-add`:
  - aceita `filename` magnet (`magnet:?xt=urn:btih:<hash>`), URL mapeada por alias no cenário, ou `metainfo`; descobre o hash pelo magnet ou alias; sem hash reconhecido usa comportamento configurado (`error` por padrão ou template do cenário).
  - `paused: true` grava status 0; caso contrário usa status inicial do cenário/torrent.
  - duplicado (hash já presente) responde `result: "success"`, `arguments: { "torrent-duplicate": {...} }`; novo responde `torrent-added` com id/name/hashString; nunca cria cópia.
  - aplica `download-dir` e `labels`; cenário `add-error` retorna resultado não-success legível.
- `torrent-set`: aplica `files-wanted`, `files-unwanted`, `priority-high/normal/low/off`, `labels`, `queuePosition`, `downloadLimit`, `downloadLimited`; altera `fileStats[].wanted/priority` de forma coerente; índice inválido retorna erro de RPC (ou é rejeitado conforme cenário) sem corromper o estado.
- `torrent-start`, `torrent-start-now`, `torrent-stop`: mudam status; `start` sai de 0 para status ativo do cenário (4 se incompleto, 6 se completo); `stop` vai para 0 preservando progresso.
- `torrent-remove`: remove só os ids pedidos; grava `deleteLocalData` booleano no histórico/estado; `remove-refused` mantém o torrent e responde erro.
- `queue-move-top`, `queue-move-up`, `queue-move-down`, `queue-move-bottom`: reordenam `queuePosition` dos torrents como o cliente real; mantêm as posições contíguas a partir de 0.
- `session-get`, `session-set`, `free-space`: devolvem/guardam campos de sessão declarados no cenário.
- Método desconhecido: HTTP 200 `result: "unknown method"`; JSON inválido: HTTP 400/result de erro (nunca derruba o processo).
- Toda chamada é registrada em `calls[]` com `{ seq, method, arguments, outcome }` para asserções; GET no controle não polui `calls`.

**API de controle `/__control/*` (mesma porta, sem handshake):**
- `GET /__control/state` → `{ clockMs, sessionId, torrents: [...], calls, removed }`.
- `POST /__control/advance` `{ "ms": N }` → aplica timeline e metadata por tempo, devolve estado.
- `POST /__control/torrents/:hash` → patch de campos runtime (status, percentDone, rateDownload, peersConnected, error, errorString, addedDate, activityDate, removed: true); `removed: true` simula desaparecimento externo sem registrar `torrent-remove` RPC.
- `POST /__control/reset` → recria estado inicial do cenário e zera `calls`/`clockMs`.

- [ ] **Step 1: Escrever os testes de contrato que falham**

`scripts/fake-transmission-server.test.mjs` deve subir o servidor in-process em porta efêmera e cobrir:
1. Handshake 409 → retry com header → sucesso; header errado → 409; sessão rotacionada após N chamadas → 409 e novo retry; auth 401 sem/mal credencial e sucesso com credencial correta.
2. `torrent-get` em `single-episode`: campos pedidos exatamente presentes; campo desconhecido omitido; `fields` inválido retorna `no fields specified`; hash ausente retorna `torrents: []`; `files`/`fileStats` index-parallel.
3. `torrent-add` de magnet com `paused: true` → status 0, labels e `downloadDir` corretos; segundo add do mesmo hash → `torrent-duplicate`, contagem de torrents continua 1; `add-error` retorna erro e não cria torrent.
4. `torrent-set` wanted/unwanted/priorities/labels/queuePosition reflete em `torrent-get` e no estado; `torrent-stop`/`torrent-start`/`queue-move-top` atualizam status/ordem; `torrent-remove` com `delete-local-data: true` remove só o hash pedido e registra a flag.
5. `GET /__control/state` mostra `calls` em ordem, torque, removidos e sessão; `POST /__control/reset` restaura estado inicial.
6. CLI: `node server.mjs --scenario single-episode --port 0 --port-file <tmp>` imprime `READY`, grava port-file, responde RPC e encerra em SIGTERM sem deixar porta aberta.
7. Shape de resposta compatível com as fixtures gravadas: para os campos pedidos, tipos de `id`, `hashString`, `status`, `files[].name/length/bytesCompleted` e `fileStats[].wanted` são os mesmos de `apps/api/test/fixtures/transmission/torrent-get.json`.

Run: `node --test scripts/fake-transmission-server.test.mjs`
Expected: falha por módulos inexistentes.

- [ ] **Step 2: Implementar `server.mjs` e `client.mjs`**

Run: `node --test scripts/fake-transmission-server.test.mjs scripts/fake-transmission-scenarios.test.mjs`
Expected: todos verdes.

- [ ] **Step 3: Commit**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  tests/fake-transmission/server.mjs tests/fake-transmission/client.mjs \
  scripts/fake-transmission-server.test.mjs
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "feat(tests): add fake transmission RPC server and client"
```

---

### Task 4: Metadata atrasada/ausente, timeline, falhas e controle

**Files:**
- Modify: `tests/fake-transmission/server.mjs`
- Modify: `scripts/fake-transmission-server.test.mjs` (ou criar `scripts/fake-transmission-faults.test.mjs` se o arquivo passar do teto de complexidade)

**Interfaces:**
- Consumes: infraestrutura da Task 3.
- Produces: comportamento completo de `metadata`, `timeline`, `faults`, `reportedHash`, `add` e `remove-refused` usado pelos presets.

- [ ] **Step 1: Escrever os testes que falham**

Cobrir com asserção positiva e negativa:
1. `metadata-delayed` (`afterGets: 3`): torrent adicionado (`torrent-add`); primeiras 3 chamadas `torrent-get` que incluem o hash retornam `files: []`, `fileStats: []`, `metadataPercentComplete: 0`, `percentDone: 0`; a 4ª retorna os arquivos reais e `metadataPercentComplete: 1`. `GET /__control/state` confirma que a metadata não estava “inventada” antes.
2. `metadata-timeout`: qualquer número de `torrent-get` continua sem arquivos; `files` nunca vira lista não-vazia; `torrent-get` continua `result: "success"`.
3. `advance(ms)` aplica `timeline` em ordem: por exemplo em 1.000 ms `percentDone` 0.25, `rateDownload` 1024, `files[0].bytesCompleted` proporcional; em 4.000 ms status 6/seeding com `percentDone: 1`, `rateDownload: 0`; avançar além do último evento é idempotente.
4. `metadata.afterMs` (se usado no cenário) só libera arquivos depois de `advance` suficiente; não libera por chamada.
5. Falhas: `http-500` numa chamada específica; `result-error` retorna `result` configurado; `invalid-json` envia corpo não-JSON; `disconnect` fecha a conexão; `delay` atrasa a resposta e o `TransmissionRpc` estoura timeout quando o atraso é maior; a chamada seguinte sem falha volta a funcionar (fault consumida por `onCall`).
6. `hash-mismatch` / `reportedHash`: `torrent-get` pedido pelo hash informado devolve `hashString` divergente conforme cenário; estado interno mantém o hash real; `torrent-remove` pelo hash real remove só o torrent certo.
7. `remove-refused`: `torrent-remove` retorna erro e o torrent continua em `GET /__control/state` e em `torrent-get`; o estado não muda parcialmente.
8. `POST /__control/torrents/:hash` remove torrent externamente (`removed: true`) e ele some de `torrent-get`, sem aparecer em `removed` como remoção RPC; patch de status/percent/peers reflete no próximo `torrent-get`.

Run: `node --test scripts/fake-transmission-server.test.mjs scripts/fake-transmission-faults.test.mjs`
Expected: falhas nas capacidades ainda inexistentes.

- [ ] **Step 2: Implementar e manter os testes verdes**

Run: `node --test scripts/fake-transmission-*.test.mjs`
Expected: todos os arquivos de contrato do fake verdes.

- [ ] **Step 3: Commit**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  tests/fake-transmission/server.mjs scripts/fake-transmission-faults.test.mjs \
  scripts/fake-transmission-server.test.mjs
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "feat(tests): simulate torrent metadata, progress and RPC faults"
```

---

### Task 5: Integração HTTP real da API contra o fake

**Files:**
- Create: `apps/api/test/queue/fake-transmission.ts` (helper de spawn/controle; usa `child_process.spawn`, `node:fs`, `fetch`)
- Create: `apps/api/test/queue/fake-transmission.http.spec.ts`

**Interfaces:**
- Consumes: `tests/fake-transmission/server.mjs` via CLI, `TransmissionClient`, `createQueueTestApp` (`apps/api/test/queue/helpers.ts`), `TransmissionUnavailableError`, `TransmissionProtocolError`.
- Produces:
  - `startFakeTransmissionServer({ scenario, env? }): Promise<{ url, port, client, stop() }>` no helper TS: cria arquivo temporário de porta em `os.tmpdir()`, sobe `process.execPath tests/fake-transmission/server.mjs --scenario <name> --port 0 --port-file <tmp>`, espera readiness (arquivo + `GET /__control/state`), registra cleanup em `t.after`/`afterAll` e mata o processo com SIGTERM + timeout de segurança.
  - `client.rpc(method, args)`, `control(method, path, body)` para inspeção/asserções.

- [ ] **Step 1: Escrever os testes que falham**

`fake-transmission.http.spec.ts` deve provar o adapter real sobre TCP (não um stub de `TransmissionPort`):

1. `TransmissionClient` configurado com `TRANSMISSION_URL` do fake:
   - `listFiles(hash)` em `season-pack-12` retorna 12 vídeos + extras na ordem, `wanted` lido de `fileStats`, `size` de `length`, `bytesCompleted` presentes.
   - `listFiles` em metadata atrasada retorna lista vazia (não lança, não inventa arquivos); após chamadas suficientes/controle passa a retornar arquivos reais.
   - `removeTorrent(hash, true)` remove o torrent no fake e registra `deleteLocalData: true`; `removeTorrent(hash, false)` idem com `false`.
   - Torrent inexistente: `torrent-get` com `torrents: []` resulta no contrato atual de `listFiles`/`removeTorrent` sem afetar outro torrent presente.
   - Falha de RPC (`result-error`), HTTP 500 e timeout retornam os erros de contrato (`TransmissionProtocolError`/`TransmissionUnavailableError`) sem retornar lista vazia silenciosa.
   - Rotação de sessão 409 e auth Basic são absorvidas pelo `TransmissionRpc`/transporte; credencial errada falha.
2. API completa com `createQueueTestApp({ env: { TRANSMISSION_URL: fake.url } })` e `seedQueueItem` com `infoHash` do preset:
   - `GET /api/v1/queue/:id/files` retorna DTO indexado com `name/size/bytesCompleted/wanted` exatamente do fake.
   - `GET` com metadata atrasada (`files: []`) responde `409 { error: 'torrent_not_live' }`; depois de liberar metadata responde `200` com a lista.
   - `POST /api/v1/queue/:id/files` com índices válidos publica `download.files-selected` com payload e idempotency key esperados; índice fora da faixa responde `400` e não publica; outro torrent no fake permanece idêntico (comparar snapshot antes/depois via `/__control/state`).
   - `TransmissionClient` ligado a um segundo torrent `two-series-isolation` prova que operações no hash A não alteram status, labels, `wanted` nem arquivos do hash B.

- [ ] **Step 2: Rodar focado e corrigir até verde**

Run:
```bash
pnpm -s exec nx test api -- --run test/queue/fake-transmission.http.spec.ts
```
Expected: todos os testes do arquivo verdes.

- [ ] **Step 3: Commit**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  apps/api/test/queue/fake-transmission.ts apps/api/test/queue/fake-transmission.http.spec.ts
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "test(api): drive transmission HTTP adapter against fake server"
```

---

### Task 6: Matriz de cenários e invariantes de isolamento

**Files:**
- Create: `apps/api/test/queue/fake-transmission.safety.spec.ts`
- Modify (se necessário para reutilizar fixture): `apps/api/test/queue/fake-transmission.ts`

**Interfaces:**
- Consumes: helper da Task 5, `createQueueTestApp`, `seedQueueItem`, `GrabPublisher`, `TransmissionClient`, `selectedFileIndices`, `activeEpisodesForHash`, `recomputeWantedAfterTerminal`, `TorrentSwapService`/serviços reais do app, `fileNamesEpisode`.
- Produces: suíte de segurança que liga configuração de torrent → arquivos reais do fake → funções de domínio/API, sempre comparando snapshot global do fake antes/depois para provar que nada além do alvo mudou.

**Cobertura obrigatória (positiva e negativa por caso):**

1. **Leitura de configurações diversas via HTTP**: para `single-episode`, `season-pack-12`, `pack-missing-e08-duplicate-e18`, `duplicate-same-episode`, `versioned-duplicates`, `batch-unnamed-absolute`, `multi-season-pack`, `nested-paths-extras`, `zero-byte-and-oversized`, `shared-hash-two-seasons`, `already-complete-partial`, semear uma linha e ler `GET /queue/:id/files`; afirmar número de arquivos, nomes, tamanhos, `wanted` e que `selectedFileIndices(files, [{season, episodes}])` classifica corretamente presença/`missing` para o alvo pedido. Casos de pack incompleto/duplicado são **caracterização do baseline atual** (ex.: E08 em `missing`, dois matches de E18), não uma aprovação de política futura.
2. **Metadata e timeout**: `metadata-delayed` mantém `torrent_not_live` até liberar; `metadata-timeout` continua `torrent_not_live` após várias leituras e nunca devolve arquivo inventado; estado do fake confirma que nenhum outro torrent mudou.
3. **Torrent compartilhado entre episódios**: `shared-hash-two-episodes` com linhas ativas de E05 e E08 no mesmo hash/season. `activeEpisodesForHash` retorna `[5, 8]`; ao encerrar uma linha e chamar `recomputeWantedAfterTerminal`, o torrent **continua** no fake, o evento `download.files-selected` leva o episódio irmão e a seleção não apaga os arquivos do irmão. Ao encerrar a última linha, o torrent é removido com `deleteLocalData: false`; um torrent de outra série no mesmo fake permanece intacto. Verificar também que o hash não ganha linha na `blocklist` só por esse caminho.
4. **Mesmo hash, temporadas diferentes**: `shared-hash-two-seasons` com linhas S01E05 e S02E01; a união de wanted não achata temporadas (não seleciona arquivo da temporada errada) e o fechamento de uma temporada não remove o torrent enquanto a outra estiver ativa.
5. **Cancelamento de um torrent não derruba o vizinho**: dois torrents no fake (`two-series-isolation` ou `shared`), duas linhas ativas; `POST /api/v1/queue/:id/cancel` remove só o torrent da linha cancelada (conforme contrato atual de `deleteLocalData`), mantém o outro torrent com mesmos arquivos/status/wanted, mantém a outra linha ativa e registra a remoção só do alvo.
6. **Falha de saúde/swap não toca nos outros**: com dois torrents/linhas, injetar estado ruim só no hash A via `/__control/torrents/:hash` e fazer o watchdog/swap real agir (health port controlado no teste, `TransmissionClient` real apontando para o fake): hash A é removido/substituído conforme contrato existente, hash B e sua linha continuam idênticos; nenhum `blocklist` global é criado para A sem regra de import; a seleção de candidato do outro episódio continua funcionando.
7. **Busca/download de outro episódio continua**: com cenário de pack faltando/duplicado ativo na fila, criar outro release aceito para outro episódio/série e chamar `POST /api/v1/queue`; a linha é criada e o `download.queued` é publicado (idempotência e payload válidos); o fake recebe apenas o add explícito desse novo hash, e a linha antiga continua no estado em que estava (baseline, sem inventar fallback nesta frente).
8. **Identidade e remoção seletiva**: `hash-mismatch` e `remove-refused`: operar por hash não remove torrent vizinho; resposta de remoção recusada deixa estado intacto e não marca linha como sucesso; `torrent-get` por hash inexistente não altera o fake. Remover um torrent pelo controle (`removed: true`) reproduz o cliente devolvendo `torrents: []` e o reconcile/watchdog existente trata a linha como `torrent_missing` sem tocar nos outros.
9. **Fixture DBZ**: preset `pack-missing-e08-duplicate-e18` expõe exatamente 291 arquivos (290 episódios únicos, E08 ausente, E18 duplicado); assertar números por contagem real, não hardcode de aparência.
10. **Mesmo hash em dois indexers**: `same-hash-two-indexers` com duas linhas de releases diferentes apontando para o mesmo hash; o fake mantém **um** torrent, a união de episódios ativos cobre os dois, um segundo add é `torrent-duplicate` e cancelar uma linha não remove o torrent enquanto a irmã estiver ativa. Verificar que a escolha entre as duas releases não cria segundo torrent nem blocklist global.
11. **Saudável vs. morto/travado**: `healthy-and-stalled` com as duas linhas no fake; `torrent-health`/watchdog/swap identifica A como ruim e B como saudável, substitui/remove apenas A e preserva B (mesmo `percentDone`, arquivos, labels, `queuePosition`); o ranking de releases continua escolhendo o candidato saudável, sem penalizar pack.
12. **Retry, re-add e cancelamento**: após cancelar/remover o torrent de uma linha, `POST /api/v1/queue/:id/retry` (ou novo grab equivalente) republica `download.queued` pelo path durável, o fake aceita o add de novo sem duplicar e os outros torrents/linhas permanecem iguais; nenhuma exclusão/blocklist global sobra para o hash só por causa do cancelamento. Verificar também que uma linha `cancelled` não ressuscita o torrent quando o evento antigo é reentregue.
13. **Completo vs. parcial**: `already-complete-partial` expõe `percentDone`, `leftUntilDone`, status e `fileStats` coerentes tanto no `torrent-get` quanto no estado do controle; o torrent 100% não entra em swap/falha falsa e o parcial mantém bytes por arquivo.

- [ ] **Step 1: Escrever os testes que falham por ausência da suíte e rodar**

Run:
```bash
pnpm -s exec nx test api -- --run test/queue/fake-transmission.safety.spec.ts
```
Expected: inicialmente falha por arquivo inexistente; depois de escritos, os testes que dependem apenas do fake/contrato atual passam e qualquer divergência de implementação é corrigida no helper/fake, não com relaxamento de asserção.

- [ ] **Step 2: Rodar a suíte focada completa**

Run:
```bash
pnpm -s exec nx test api -- --run test/queue/fake-transmission.http.spec.ts test/queue/fake-transmission.safety.spec.ts
```
Expected: todos os testes dos dois arquivos verdes; nenhum warning de processo fake vazado/timeout.

- [ ] **Step 3: Commit**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  apps/api/test/queue/fake-transmission.ts apps/api/test/queue/fake-transmission.safety.spec.ts
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "test(api): cover torrent config matrix and isolation with fake server"
```

---

### Task 7: Smoke opt-in do executor real contra o fake

**Files:**
- Create: `tests/fake-transmission/executor-smoke.sh` (executável; `set -euo pipefail`)
- Modify: `tests/fake-transmission/README.md`

**Interfaces:**
- Consumes: `node`, `docker`, imagem `hub-executor:local`/`HUB_EXECUTOR_IMAGE`, scripts de `/home/ravi/projects/media-stack/executor/scripts` (montados em `/scripts:ro`), `TRANSMISSION_URL` do fake acessível via `--network host`.
- Produces: script opt-in que sobe o fake em porta efêmera, executa `transmission-add.sh` e `torrent-health.sh` reais em containers descartáveis contra o fake, valida estado via `/__control/state` e encerra tudo em trap. Não roda no gate; falha com mensagem clara se Docker/imagem/scripts faltarem. Nunca constrói imagem nem altera compose.

**Casos do smoke:**

1. **Pack normal (`season-pack-12`)**: evento `download.queued` com `narrow_to_episodes: true`, `episodes: [2, 4]`; `transmission-add.sh` sai 0; estado do fake: torrent iniciado (status 4), exatamente os dois arquivos E02/E04 wanted, os demais unwanted, label `ANIME_DOWNLOAD_LABEL` aplicada; nenhum outro torrent pré-existente mudou.
2. **Pack faltando E08 (`pack-missing-e08-duplicate-e18`)**: `episodes: [8]`; script sai 3 (contrato atual de `narrow-failed`), torrent permanece pausado (status 0), log contém `narrow-failed: no-file`; estado do fake não seleciona nenhum arquivo e não inicia o pack.
3. **Episódio duplicado (`duplicate-same-episode`)**: `episodes: [3]`; registrar o comportamento atual do executor (sai 0, ambos os arquivos de E03 wanted e log `ambiguous: 2 files name episode 3`) como baseline; não alterar o script do executor nesta frente.
4. **Metadata atrasada (`metadata-delayed` com `afterGets: 2`)**: com `TRANSMISSION_ADD_METADATA_TIMEOUT=10`, o executor começa o torrent para obter metadata, espera as respostas vazias e depois aplica a seleção (`episodes: [1]`), sai 0 e deixa só o arquivo pedido wanted.
5. **Metadata ausente (`metadata-timeout`)**: `TRANSMISSION_ADD_METADATA_TIMEOUT=1` (respeitando o mínimo aceito pelo script; se não houver, usar preset com delay e `timeout` configurado via env), sai 3, log contém `narrow-failed: metadata-unavailable`, torrent fica status 0 pausado.
6. **Já presente/duplicado (`add-duplicate`)**: evento cujo hash já existe no fake; executor não cria segundo torrent (contagem 1), aplica narrowing/label no existente, sai 0.
7. **`torrent-health.sh`** com `stalled-zero-peers`: um único evento `info_hashes` com o hash; sai 0, stdout é um JSON único com `event: "torrent.health.batch"`, `count: 1` e veredito `no_peers`; hash inexistente no mesmo lote vira `missing`; o fake não recebe nenhum método mutante nessa execução (comparar snapshot).

- [ ] **Step 1: Escrever `executor-smoke.sh` com asserts de estado (não apenas código de saída)**

Incluir helper de cleanup que mata o servidor fake e remove diretório temporário; verificar porta livre após encerrar; imprimir `EXECUTOR_SMOKE: PASS` só no fim. Usar `docker run --rm --network host --entrypoint bash -v "$HUB_SCRIPTS_DIR:/scripts:ro" -e EVENT_HUB_EVENT=... -e TRANSMISSION_URL=... "$IMAGE" /scripts/transmission-add.sh` capturando stdout/stderr em arquivos temporários. Para os asserts de estado, chamar `node tests/fake-transmission/client.mjs`? (o cliente deve expor CLI mínima `state|advance|reset` ou o script usa `curl` direto em `/__control/state` + `jq` se disponível; preferir `node -e`/cliente para não depender de `jq` no host).

Run (depois de implementado):
```bash
bash tests/fake-transmission/executor-smoke.sh
```
Expected: `EXECUTOR_SMOKE: PASS`, sem containers restantes (`docker ps --filter name=fake-transmission-smoke` vazio).

- [ ] **Step 2: Confirmar que o smoke é opt-in e não entra no gate**

Run: `grep -n "executor-smoke" scripts/gate.sh`
Expected: nenhuma ocorrência (o gate não depende de Docker).

- [ ] **Step 3: Rodar o smoke real e registrar a saída/limitação no TODO**

Se Docker/imagem não existirem no ambiente, reportar explicitamente como não executado; nunca declarar PASS sem execução real. Se existirem, colar os números observados no TODO.

- [ ] **Step 4: Commit**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  tests/fake-transmission/executor-smoke.sh tests/fake-transmission/README.md
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "test(fake-transmission): add opt-in real executor smoke"
```

---

### Task 8: Documentação viva

**Files:**
- Modify: `tests/fake-transmission/README.md` (versão completa)
- Modify: `docs/queue-e2e.md` (seção curta "Fake Transmission vs Transmission real")
- Modify: `README.md` (árvore de testes/comandos: apontar o fake e o smoke opt-in)
- Modify: `docs/quality-gates.md` (mencionar que `scripts/fake-transmission-*.test.mjs` entram no passo `contracts` automaticamente)
- Modify: `TODO.md` (status e medições reais)

**Conteúdo mínimo do README do fake:**

- O que é e o que não é: fala RPC Transmission + metadados/estado/swarm simulado; não move bytes, não fala tracker/BitTorrent, não substitui `scripts/e2e-queue.sh`.
- Como rodar à mão: `node tests/fake-transmission/server.mjs --scenario pack-missing-e08-duplicate-e18 --port 0 --port-file /tmp/fake-port.json`; exemplos `curl` do handshake 409 e de `torrent-get`/`torrent-add`; endpoints `/__control/state|advance|torrents/:hash|reset`.
- Schema do cenário com exemplo comentado e regras de validação/hash; lista de presets e o que cada um cobre; como adicionar cenário novo sem duplicar fixture.
- Como os testes usam: contrato no gate (`scripts/fake-transmission-*.test.mjs`), integração API via `TRANSMISSION_URL`, smoke opt-in do executor e o que permanece no E2E real.
- Garantias: loopback, porta efêmera, relógio virtual, determinismo, sem segredos, sem escrita no repo.

- [ ] **Step 1: Escrever os docs e conferir os comandos documentados**

Run:
```bash
node tests/fake-transmission/server.mjs --help
node --test scripts/fake-transmission-*.test.mjs
grep -n "fake-transmission" tests/fake-transmission/README.md docs/queue-e2e.md README.md docs/quality-gates.md
```
Expected: `--help` sai 0; testes verdes; referências presentes e sem promessa de substituir o Transmission real.

- [ ] **Step 2: Commit**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  tests/fake-transmission/README.md docs/queue-e2e.md README.md \
  docs/quality-gates.md TODO.md
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "docs: document fake transmission server and scenario matrix"
```

---

### Task 9: Verificação final, medições e commit local explícito

**Files:**
- Modify: `TODO.md` (medições e status finais)
- Possibly Modify: `quality-baseline.json` somente se `pnpm -s quality` acusar métrica nova justificada em arquivo medido; nunca relaxar limite existente.

- [ ] **Step 1: Rodar as suítes focadas e registrar os números reais**

```bash
node --test scripts/fake-transmission-*.test.mjs
pnpm -s exec nx test api -- --run test/queue/fake-transmission.http.spec.ts test/queue/fake-transmission.safety.spec.ts
```
Expected: todos os testes verdes; anotar arquivos/testes reais no TODO.

- [ ] **Step 2: Rodar o smoke opt-in e registrar executado ou indisponível**

```bash
bash tests/fake-transmission/executor-smoke.sh
```
Expected: `EXECUTOR_SMOKE: PASS` se Docker/imagem/scripts estiverem disponíveis; se não, registrar a razão exata e não alegar cobertura de executor.

- [ ] **Step 3: Rodar o gate completo e checks de diff**

```bash
node scripts/gate.sh
git diff --check
git status --short
```
Expected: `GATE: PASS`; `git diff --check` vazio; status mostra apenas arquivos esperados.

- [ ] **Step 4: Atualizar TODO com medições e marcar FT-1..FT-9**

Usar os números medidos (não estimativas). Registrar limitações reais (ex.: smoke não executado) e manter o gate verde.

- [ ] **Step 5: Commit final com caminhos explícitos**

```bash
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission add \
  TODO.md quality-baseline.json
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission commit \
  -m "test: verify fake transmission server harness in gate"
git -C /home/ravi/projects/.worktrees/AniDeck-fake-transmission status --short --branch
```
Se `quality-baseline.json` não mudou, omitir do `git add`. Sem push/merge/deploy.

---

## Critérios de aceite

- [ ] `tests/fake-transmission/server.mjs` sobe por CLI em porta efêmera, fala RPC Transmission com handshake 409, auth opcional, rotação de sessão, projeção de `fields`, `files`/`fileStats` paralelos, e simula add/set/start/stop/remove/fila/sessão.
- [ ] Presets cobrem a matriz de configurações (single, season pack, pack faltando/duplicado estilo DBZ, versões duplicadas, batch sem `SxxExx`, multi-temporada, caminhos aninhados/extras, zero-byte/oversize, metadata atrasada/ausente, add duplicado/erro, hash divergente, torrent compartilhado, completo/parcial, stalled, remove recusado, auth/rotação, isolamento entre séries).
- [ ] Relógio virtual e API de controle criam estados antes/durante/depois sem sleeps longos; timeline/progresso/metadata são determinísticos e idempotentes.
- [ ] Testes de contrato do fake rodam no passo `contracts` do gate via `scripts/fake-transmission-*.test.mjs`.
- [ ] Testes da API usam HTTP real (`createQueueTestApp` + `TRANSMISSION_URL`) e provam `listFiles`, metadata vazia, `GET/POST /queue/:id/files`, rotação 409, auth e falhas de protocolo/timeout.
- [ ] Invariantes de segurança provadas contra snapshot do fake: operar num hash não altera outro torrent, cancelar/swap/seleção de um episódio preserva torrent irmão ativo, temporadas não se misturam, hash compartilhado não é removido enquanto houver episódio ativo, e busca/download de outro episódio/série continuam publicando `download.queued`.
- [ ] Smoke opt-in do executor real cobre os caminhos de narrowing/metadata/health e não entra no gate; resultado reportado honestamente como executado ou indisponível.
- [ ] `node scripts/gate.sh` imprime `GATE: PASS`; `git diff --check` limpo; commits locais com caminhos explícitos; nenhuma alteração em código de produção, compose, deploy ou imagem; sem push/merge/deploy.
- [ ] Documentação explica o que o fake é (double de RPC/metadados) e o que não é (não substitui Transmission/tracker reais), com comandos reproduzíveis e matriz de cenários.

## Próximo plano (não implementado aqui)

A matriz criada aqui será usada pelo plano de correção de cobertura/fallback, cujos critérios de aceite ficam registrados para não virarem improviso:

- Validar a lista real de arquivos após os metadados, não apenas o título/parse do release.
- Episódio ausente ou ambíguo no pack: remover somente o torrent pausado quando seguro, tentar o próximo candidato ranqueado; excluir o hash apenas para aquele episódio/cadeia, nunca blocklist global nem remoção de torrent usado por episódio irmão.
- Sem candidato utilizável: linha termina em `failed` com motivo legível; nenhuma linha fica presa em `published`; `download.queued` continua durável via `queue_outbox` (spec 59), sem publicar fora do outbox nem limpar outbox pendente fora da transação.
- Preservar ranking/score atuais (verdict, bônus 32 para seeders >= 10, seeders, fetchedAt, id; zero-seeders fora) e provar por regressão que busca/download de outros episódios, séries e torrents continua funcionando, incluindo o caminho do executor real.
- **Achado da matriz (confirmar e corrigir no plano seguinte):** com `TransmissionClient` real sobre o
  fake, o watchdog troca um torrent `no_peers` por um candidato armazenado e saudável, mas o grab do
  candidato é recusado por `GrabService.rejectEpisodeAlreadyActive` — a própria linha antiga ainda está
  ativa no episódio, então `findActiveByEpisode` a encontra e o swap mantém o torrent (contrato
  keep-instead-of-fail T39/S56) em vez de substituir. A suíte
  `apps/api/test/queue/fake-transmission.safety.spec.ts` characterization pinna esse comportamento.
  O plano de fallback precisa decidir se o swap deve excluir a própria linha da checagem de
  `already_active` (ou transicioná-la antes do grab do substituto), mantendo a isolamento por
  torrent/série/episódio já provada aqui.
- **Assimetria temporada×hash a confirmar:** o cancel é hash-wide (um irmão de outra temporada mantém o
  torrent e re-seleciona), mas `recomputeWantedAfterTerminal` é season-scoped (terminal de uma
  temporada remove o torrent mesmo com a outra ativa no mesmo hash). A suíte characterization pinna os
  dois lados; o plano de fallback deve alinhar a política de remoção.
