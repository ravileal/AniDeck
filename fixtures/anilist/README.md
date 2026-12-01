# AniList fixtures (real captures)

Captured 2026-10-30 from this box by POSTing to `https://graphql.anilist.co` with the exact GraphQL
documents in `apps/api/src/metadata/documents.ts` (`User-Agent: anime-tracker/0.1`), then trimming
the search pages. The unit tests read these files through a fake `fetch`; **the test suite never
opens a socket**. `scripts/probe-anilist.sh` is the only thing that talks to the live API.

| File | Request | HTTP | Raw body | Kept |
|---|---|---|---|---|
| `search-yagate-kimi-ni-naru.json` | `SearchAnime(search: "Yagate Kimi ni Naru", perPage: 10)` | 200 | 557 B | the single result + `pageInfo` |
| `media-101573.json` | `AnimeById(id: 101573)` | 200 | 474 B | whole response, untrimmed |
| `search-mushoku-tensei.json` | `SearchAnime(search: "Mushoku Tensei", perPage: 10)` | 200 | 5847 B | first 5 of 7 results + `pageInfo` |

Trimming only ever removes `data.Page.media` entries beyond the first five; every field AniList
sent inside a kept node and the whole `pageInfo` are preserved, so the fixtures are still valid
AniList responses. `media-101573.json` is byte-for-byte the API's body.

Observed in the capture (relevant to T2.1): `x-ratelimit-limit: 30` and `x-ratelimit-remaining`
counting down 29 → 28 → 27 across the three calls; no `Retry-After` was returned. The client's
`x-ratelimit-remaining`/`x-ratelimit-reset` handling is therefore covered by tests that synthesise
the headers, not by this capture.

## Shape captures (T1.7)

Captured 2026-12-01 with the current selection set, because the three files above predate fields the
documents now request (`bannerImage`, `studios`, `airingSchedule`, `relations`). They exist only for
`apps/api/test/metadata/contract-manifest.spec.ts`: the test proves every path the document selects
is present, so these files must stay complete responses to `documents.ts` — trimming only removes
`data.Page.media` entries past the first five, `data.Media` stays whole.

| File | Request | Kept |
|---|---|---|
| `shape-search-yagate.json` | `SearchAnime(search: "Yagate Kimi ni Naru", perPage: 10)` | the single result + `pageInfo` |
| `shape-media-101573.json` | `AnimeById(id: 101573)` | whole `data.Media` |
| `shape-season-fall-2026.json` | `SeasonalAnime(season: FALL, seasonYear: 2026, perPage: 50, page: 1)` | first 5 of 50 results + `pageInfo` |

## Derived fixtures (not captures)

Documented because the live API cannot return all of these on demand, and a future reader must not
mistake them for recorded traffic:

| File | Derived from | Why |
|---|---|---|
| `search-empty.json` | hand-written, matching AniList's `data.Page` shape | proves a genuine empty result is `[]`, not an error |
| `media-not-found.json` | `media-101573.json` with `data.Media` set to `null` | AniList's "unknown id" answer, which must map to `null` |
| `graphql-error.json` | a real AniList 400 body pattern (`errors[].message`/`status`/`locations`) | proves GraphQL validation errors surface as `AniListRequestError` |
| `media-missing-fields.json` | `media-101573.json` with every optional leaf nulled and `id` changed | proves the mapper keeps `null`s instead of inventing values; the `id` is synthetic (`990001`) so it cannot collide with a real series |
| `media-relations.json` | `media-101573.json` plus a hand-written `relations` block (one `SEQUEL`, one `PREQUEL`) | the recorded captures predate the T9.3 relations field; this is the only response that proves the edge mapper (the sequel id is synthetic, the prequel id is not verified against AniList) |
| `media-airing-schedule.json` | `media-101573.json` with a hand-written `airingSchedule` block (two usable nodes, one node with `airingAt: null`) | the recorded captures predate the T9.17 schedule field; proves the episode→date mapper drops unusable nodes instead of inventing a date |
