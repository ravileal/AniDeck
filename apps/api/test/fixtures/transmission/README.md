# Transmission fixtures (recorded)

Captured 2026-12-01 from the sandbox client (`anideck-sandbox-transmission`, RPC on
`127.0.0.1:8491`) with the exact request the api sends
(`{"method":"torrent-get","arguments":{"ids":[8],"fields":["id","name","files","fileStats"]}}`),
after the `409` handshake. Prettier re-indented the bodies; no field and no value was added,
renamed or dropped, and `torrent-get.json` is the whole answer — all 31 files of the pack.

| File | Request | Raw body | Why |
|---|---|---|---|
| `torrent-get.json` | `torrent-get` on the 31-file Bleach pack | 7.5 KB | the answer `GET /api/v1/queue/:id/files` reads: `files[].name`, `files[].length`, `files[].bytesCompleted` and the parallel `fileStats[].wanted` — one file wanted, thirty not |
| `torrent-get-missing.json` | `torrent-get` on an info-hash the client does not have | 37 B | `result: success` with `torrents: []` is an empty result, not an error |
| `torrent-get-error.json` | `torrent-get` with `fields` sent as a bare string | 47 B | a real non-`success` answer (`no fields specified`), so the error branch is not invented |

Transmission ignores fields it does not know — asking for `nonsense_field` still answers
`result: success` without it. That is why an upstream rename cannot be caught by looking at
`result`: the field simply stops arriving, and every `length` becomes `undefined`. The
`TransmissionClient` tests therefore replay these bodies and assert the guard that refuses an
answer whose `files` and `fileStats` disagree in length, or whose files carry no `length`.
