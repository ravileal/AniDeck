# Real captured RSS feeds (test fixtures)

Captured 2026-10-30 from this box with `User-Agent: anime-tracker/0.1`, one `curl` per feed,
`--max-time 15`. Truncated to the **first 12 `<item>` blocks** so the repo stays light; the item
count of the *untruncated* response is recorded below and asserted by `scripts/probe-indexers.sh`
(never by the unit tests — the tests assert 12 kept items, one per captured item).

| File | URL | HTTP | Items in real feed | Items kept |
|---|---|---|---|---|
| `nyaa-1_2-yagate-kimi-ni-naru.xml` | `https://nyaa.si/?page=rss&c=1_2&f=0&term=Yagate%20Kimi%20ni%20Naru` | 200 | 75 | 12 |
| `nyaa-1_3-yagate-kimi-ni-naru.xml` | `https://nyaa.si/?page=rss&c=1_3&f=0&term=Yagate%20Kimi%20ni%20Naru` | 200 | 75 | 12 |
| `tokyotosho-yagate-kimi-ni-naru.xml` | `https://www.tokyotosho.info/rss.php?filter=1&terms=Yagate%20Kimi%20ni%20Naru` | 200 | 73 | 12 |
| `nyaa-empty-search.xml` | `https://nyaa.si/?page=rss&c=1_2&f=0&term=zzqqxvjkw` | 200 | 0 | 0 |

Derived fixtures (not captures, documented for the edge cases the live feeds do not exercise):

| File | Derived from | Why |
|---|---|---|
| `nyaa-missing-fields.xml` | first 3 items of `nyaa-1_2-…`, with `<nyaa:seeders>` removed from item 2 and `<nyaa:leechers>` from item 3 | proves missing numbers stay `null` instead of becoming `0` |
| `nyaa-malformed-truncated.xml` | `nyaa-1_2-…` cut at byte 1791, mid-tag | proves a broken response throws `IndexerUnavailableError`, not `[]` |

## Measured facts re-confirmed while capturing

- Nyaa `c=1_2` and `c=1_3` each return 75 items for this title; **`c=1_2,1_3` returns HTTP 400** and
  `c=1_2&c=1_3` is accepted but ignores the second value (byte-identical body to `c=1_2`). Hence the
  adapter issues one request per category — see the docstring in `packages/indexers/src/nyaa.ts`.
- TokyoTosho's 73 items carry no infohash element; the CDATA description does contain a magnet whose
  `btih` is **base32** (`6MAYDJ7WO…`). The adapter decodes it to the 40-hex hash the pipeline stores,
  so dedupe matches the Nyaa row; `torrentUrl` stays `null`. Sizes come from the `Size: …` line of
  the description; `seeders`/`leechers` do not exist in the feed.
