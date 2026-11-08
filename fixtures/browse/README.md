# Real captured browse pages (test fixtures)

Captured 2026-11-08 from this box with `User-Agent: anime-tracker/0.1`, one `curl` per page,
`--max-time 15`. Truncated to the **first three `<tr>` rows** of the `torrent-list` table so the repo
stays light; the row count of the *untruncated* response is recorded below (never asserted by the
unit tests — the tests assert three kept rows). The table scaffolding (attribute order, `<thead>`,
row markup) is the capture's own; only the row list is cut, the document wrapper is minimal and the
file is run through prettier so `format:check` accepts it.

| File | URL | HTTP | Rows in real page | Rows kept |
|---|---|---|---|---|
| `nyaa-1_2-nana-seeders-p1.html` | `https://nyaa.si/?f=0&c=1_2&q=NANA&s=seeders&o=desc` | 200 | 75 | 3 |

## Measured facts re-confirmed while capturing

- The page answered `Displaying results 1-75 out of 1000 results.` — the browse catalog is paged
  (75 rows per page) and ordered by seeders, unlike the RSS endpoint which ignores `s`, `o` and `p`.
- Row 1 is the 142-seeder `[EMBER] Nana (2006) (Season 1) … (Batch)` (`/view/1496204`) the RSS
  newest-75 window never returns; it is the reason the adapter reads this page (T34.3).
- Row order is the page's own seeder order: 142, 104, 85 for the three kept rows. The capture also
  keeps the noise rows that name other shows (`Nanatsu no Taizai`, `Dai Nana Ouji`), because the
  reader must not filter titles — that stays the title gate's job.

Derived rows (missing title, trusted `tr class="success"`, empty table, no `torrent-list` table) live
inline in `packages/indexers/test/nyaa-browse.spec.ts`; they are not captures.
