# T43 — Pausar e retomar o download, e apagar o payload que sobrou

Branch: `feat/download-controls`.

Queixa: "ao iniciar o download de um EP, deveria ser possível pausar e/ou cancelar o download via
interface". Cancelar já existe e é destrutivo; pausar **não existe em lugar nenhum** da stack.

## Medido

- **Cancelar existe e apaga.** `POST /api/v1/queue/:id/cancel` (`queue.controller.ts:62` →
  `queue.service.ts:260`): só de `queued|published|downloading` (senão 409 `not_cancellable`), escreve
  `cancelled` + `lastError='cancelled_by_user'`, chama `transmission.removeTorrent(infoHash, true)` e
  `markDownloadRemoved` (`:266-275`); falha do cliente é engolida (`:276-279`) e a biblioteca não é
  tocada. Ou seja: hoje a única saída de uma linha em voo é **apagar o payload**.
- **Não há pause/resume.** As rotas da fila são `POST /` (grab), `POST :id/retry`, `POST :id/cancel`,
  `POST refresh`, `GET :id/files`, `POST :id/files`, `DELETE :id/file`
  (`queue.controller.ts`, `grab.controller.ts:18`, `queue.files.controller.ts:21`). O único
  "pause/resume" da api é o clock da atividade `torrent-watchdog-tick` no hub
  (`common/hub-activity.client.ts:29`), que pausa a **vigilância**, não o torrent.
- **A porta do cliente não sabe parar.** `TransmissionPort` (`transmission.port.ts:26-36`) só tem
  `listFiles|selectFiles|removeTorrent`; `TransmissionClient.rpc` (`transmission.client.ts:115`) nunca
  envia `torrent-stop`/`torrent-start`. RPC em `config.ts:26`.
- **Quem tem botão:** fila web sim (`QueuePage.tsx:173`, `:209`, `:368`; `QueueRow.tsx:274-286`, gated
  por `canCancel` em `api/queue.ts:98`, cliente em `api/client.ts:424`); série desktop sim, só no estado
  `downloading` (`SeriesPage.tsx:452-468`, handler `:765-772`); **`apps/web/src/tv` não** (a ação de
  cancelar na TV é da lane T40).
- **`DELETE /api/v1/queue/:id/file` não tem caller.** A rota existe (`queue.controller.ts:85-90`) e
  remove o torrent com `delete-local-data` + `download_removed_at`, recusando linha ativa (409
  `not_terminal`) e import hardlink (409 `hardlinked_import`) — mas o cliente web para em
  `cancelQueueItem` (`api/client.ts:424-426`), então o usuário não tem como limpar o payload de uma
  linha terminal.

## Regra

1. **Pausar é uma operação do cliente, não um cancelamento.** Novas rotas `POST /api/v1/queue/:id/pause`
   e `POST /api/v1/queue/:id/resume`; pausar envia `torrent-stop`, retomar envia `torrent-start`, e a
   linha ganha um marcador `paused_at` (não um estado novo — `downloading` continua sem produtor, como
   `docs/contracts.md` já registra). Pausar só é legal numa linha em voo (`queued|published|downloading`)
   e retomar só numa pausada; o resto é 409 com motivo distinto (`not_pausable`/`not_paused`).
2. **A pausa é respeitada por quem julga a linha.** O watchdog (T39) não acusa nem troca uma linha
   `paused_at` preenchido: torrent parado de propósito não é torrent morto. Sem isso a pausa vira swap
   em dois minutos.
3. **Pausar não mente sobre o que existe.** A linha pausada continua `published`/`downloading` com
   `pausedAt` no DTO, e a UI mostra "Pausado" com o botão Retomar.
4. **Apagar o payload fica alcançável.** `DELETE /api/v1/queue/:id/file` ganha método no cliente web e
   aparecem as ações na linha terminal: "Apagar arquivos" (só quando não é hardlink e a linha é
   terminal) e, quando a linha está em voo, "Pausar/Retomar" e "Cancelar".
5. **Sem pausa no cliente do player.** Quando o download está no cliente do player (`PlayerPort`,
   `player.port.ts:100`), a pausa responde 409 `player_side_download` em vez de fingir que pausou — e
   a UI esconde o botão nesse caso.

## Owner paths

- `apps/api/src/queue/transmission.port.ts`, `transmission.client.ts` — `stopTorrent`/`startTorrent`
- `apps/api/src/queue/queue.controller.ts`, `queue.service.ts` — `pause`/`resume`
- `apps/api/src/db/migrations/20261116000003_queue_paused_at.ts` (novo) + `migrations/index.ts`
  (+ contagens hardcoded de `apps/api/test/db/migrations.spec.ts` e `lifecycle.spec.ts`)
- `apps/api/src/db/repositories/queue.repository.ts`, `apps/api/src/queue/dto/queue-item.dto.ts` —
  `pausedAt`
- `apps/api/src/queue/torrent-watchdog.service.ts` — não julgar linha pausada (caso de teste novo)
- `apps/api/src/queue/*.spec.ts`
- `apps/web/src/api/client.ts`, `apps/web/src/api/queue.ts` — `pauseQueueItem`/`resumeQueueItem`/`deleteQueueFiles`
- `apps/web/src/pages/components/QueueRow.tsx`, `apps/web/src/pages/QueuePage.tsx` — ações novas
- `apps/web/src/api/types.ts` — `pausedAt` na linha
- `docs/contracts.md` — as duas rotas novas + `DELETE :id/file` com caller
- este arquivo

Não tocar em `apps/web/src/tv/**` (T40) nem em `apps/web/src/pages/SeriesPage.tsx` (outra lane).

## Measured acceptance

- `GATE: PASS` cache-less com contagens por projeto.
- Prova viva no sandbox: grab real de um episódio pequeno → `POST :id/pause` responde 200 e o
  `torrent-get` do cliente mostra status parado; `resume` volta a baixar; repetir `pause` numa linha
  já pausada dá 409; `pause` numa linha `imported` dá 409. Citar os dois lados (api + cliente).
- Watchdog: uma linha pausada por mais de `strikes × 60 s` continua `published` com `strikes=0`
  (é o caso que hoje viraria swap).
- `DELETE :id/file` numa linha terminal chamado pelo cliente web: citar o par (antes com payload,
  depois sem) e o 409 `hardlinked_import` quando `IMPORT_MODE=hardlink`.

## Prova viva (sandbox, 2026-11-16)

Uma api local do branch (`API_PORT=8482`, DB própria em `infra/sandbox/data/t43/`) contra o
Transmission/hub do sandbox, série "Yagate Kimi ni Naru" e o release real `[Asenshi] … - 01`
(252 MB): `POST /api/v1/queue` respondeu 202 com `state=published`, infohash
`21edc0db…1f32` presente no `torrent-get`.

- **Pausar/retomar, os dois lados.** `POST :id/pause` → **200**, `state=published`,
  `pausedAt=2026-11-16T04:16:25.653Z`; `torrent-get` do cliente → `State: Stopped`. `POST :id/resume`
  → **200**, `pausedAt=null`; `torrent-get` → `State: Downloading`. Repetir `pause` na linha já
  pausada → **409 `not_pausable`**; `pause` numa linha `imported` → **409 `not_pausable`**.
- **Watchdog.** A mesma linha pausada por 172 s (> `2 × 60 s`) recebeu um tick manual
  (`inFlight:0, probed:0, swaps:0`) e continuou `published` com `strikes=0` e sem novo
  `health_checked_at`. O contraste vem do mesmo hash sem pausa (linha de fixture, 4 min de idade):
  o mesmo tick a julgou `stopped` e gravou `strikes=1` — é exatamente o swap que a pausa evitaria.
- **Apagar payload (`IMPORT_MODE=copy`).** Fixture de 5.423 bytes em `/downloads/t43-fixture`,
  torrent a 100%; `DELETE :id/file` → **204**, diretório de 1 arquivo → **0 arquivo**, torrent
  ausente do `torrent-get`, `downloadRemovedAt=2026-11-16T04:17:35.268Z`. Com uma segunda api em
  `IMPORT_MODE=hardlink` o mesmo DELETE → **409 `hardlinked_import`**.
- A chamada é a do cliente web: `api.deleteQueueFiles` (`apps/web/src/api/client.ts`), usada pela
  ação "Apagar arquivos" da `QueueRow`.

