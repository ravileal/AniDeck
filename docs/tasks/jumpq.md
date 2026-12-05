# T-jumpq — "Fila de download": tag, jump and remove-from-queue (spec)

Branch: `jumpq` (worktree `/home/ravi/projects/anime-tracker-wt/jumpq`). Base commit `0e298e3`.

Owner's words (verbatim, PT-BR):

1. "ao add um anime pra monitorar, devemos mostrar a TAG do eps que estão na fila de download com algo
   como 'Fila de download', até ele começar a baixar de fato."
2. "animes na fila de download devem ter ícones de download trocados por ícones de remover da fila e o
   ícone de player trocado por ícone de 'furar fila'. Se furar [deixar de] ocorrer, devemos voltar para
   os status normais de play e download. Furar fila faz o download daquele EP entrar como prioridade
   sobre os demais, ficando no início da fila."

## What "waiting in the queue" means (the contract every slice shares)

The tracker has **no serial download queue of its own**: every grab publishes `download.queued` and
`executor/scripts/transmission-add.sh` adds the torrent to Transmission at once. The queue the owner
sees is **Transmission's download queue**: with `download-queue-enabled` and `queue-size=N`, the client
starts at most N torrents and holds the rest in `TR_STATUS_DOWNLOAD_WAIT` (**status 3**), which is the
only thing that decides which torrent actually begins downloading.

So one predicate, used everywhere, and it is the client's own word:

```
waiting = the episode/row has an active download row (queued|published|downloading)
          AND the download client's sample says status === 3 (leftBytes > 0)
          AND the row was not jumped yet (jumpedAt === null)
```

- Never use `rateDownload` to decide "started": a paused torrent keeps an old rate (`status 0`).
- `status 4` = downloading; `status 5/6` = seeding. Both mean "no longer waiting", and the row returns
  to its normal play/download icons.
- A row the client does not hold yet (no sample) is *not* "Fila de download" in the queue screen badge;
  but for the episode tag the `queued`/`preparing` phase (no sample yet) also reads "Fila de download",
  because the user just pressed Baixar and nothing is transferring.

## Frozen wire contract (do not rename)

`QueueItemDTO` gains two fields (both always present):

```ts
/** Higher first in GET /queue. 0 = never jumped. */
queuePriority: number;
/** ISO-8601 UTC of the last jump; null when the row was never jumped. */
jumpedAt: string | null;
```

`EpisodeDTO.download` (the `EpisodeDownloadRefDTO` / `EpisodeDownloadDto` shapes) gains one field:

```ts
/** ISO-8601 UTC when the user jumped this download to the front; null otherwise. */
jumpedAt: string | null;
```

Endpoint:

```
POST /api/v1/queue/:id/jump   -> 200 QueueItemDto
```

Rules:

- only an in-flight row (`queued|published|downloading`) is jumpable; anything else 409
  `{error:'not_jumpable'}`; a paused row (`pausedAt != null`) is 409 `not_jumpable` too.
- no infohash -> 409 `{error:'info_hash_missing'}` (same vocabulary as pause/files).
- the client is called **before** the row is written: `TransmissionPort.moveToTop(infoHash)`; a client
  that cannot answer is 502 `{error:'transmission_unavailable'}` and nothing is written.
- idempotent: a row already carrying `jumpedAt` answers the current document and writes nothing (no
  second client call, no priority bump, no new torrent — the jump never adds a torrent at all).
- the write sets `queue_priority = (SELECT COALESCE(MAX(queue_priority),0) + 1 FROM queue_items)` and
  `jumped_at = now`, so a second different row jumped later still lands in front of the first.
- `GET /queue` order becomes `queue_priority DESC, created_at DESC, id DESC`; a never-jumped queue keeps
  exactly today's newest-first order.

Remove-from-queue is **the existing cancel** (`POST /api/v1/queue/:id/cancel`): it already transitions
the row to `cancelled` and removes the torrent from the client with `delete-local-data` when one exists,
and the `transmission-add` pre-add gate stops a retry from re-adding it. No new route.

## Mechanism (must be documented in the report)

`queue-move-top` on the client + the local `queue_priority` column. `queue-move-top` is what changes
which torrent Transmission *starts next*; `bandwidthPriority` only splits bandwidth among torrents that
are already running, so it is not used.

## Slices

- **A (api)**: migration, row/type/port/writes/order, DTO, jump route + lifecycle + transmission
  `moveToTop`, episode download DTO, contracts.md, migration counts, api unit tests.
- **B (web)**: `transfer.ts` kind `queued`, labels, episode cell/actions/columns + handlers, queue row
  actions/state/group + handlers, icons, web tests.
- **C**: disposable stack at `/tmp/jumpq` (real Transmission, real SQLite, real web) — measured order
  before/after the jump, labels and icons read from screenshots.
