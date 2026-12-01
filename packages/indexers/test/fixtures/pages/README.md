# Real captured release pages (test fixtures)

Captured 2026-12-01 from this box with `User-Agent: anime-tracker/0.1`, one `curl` per page,
`--max-time 20`. Each file is the real response with only the page chrome trimmed — `<head>` (kept as
a title), navigation, ads and side panels — so the blocks `src/description.ts` walks stay byte for
byte what the site answered: the release-note container, the file `<li>` list, and (TokyoTosho) the
`detailsleft`/`detailsright` table rows.

| File | URL | HTTP | Bytes kept | Trimmed |
|---|---|---|---|---|
| `nyaa-view-1998395.html` | `https://nyaa.si/view/1998395` | 200 | 9.6 kB | `<head>` chrome, nav, ads, side panels |
| `tokyotosho-details-1752243.html` | `https://www.tokyotosho.info/details.php?id=1752243` | 200 | 6.5 kB | `<head>` chrome, header, ads, footer |

The Nyaa page is the `[SavI0r]` pack the `fixtures/rss/` capture lists first (`/view/1998395`), so a
test can name one release in both a feed and a page. The TokyoTosho page is the Erai-raws
`Slime Taoshite 300-nen` pack whose `Comment:` cell the extractor was written against.

## Why these files are prettier-ignored

Prettier's HTML printer reflows text nodes, and the release note is one long markdown paragraph: it
would turn `##Series` into `## Series` and rewrite spacing the page never had. A capture that has
been reformatted is no longer a capture, so the directory is listed in `.prettierignore` and the
files are committed verbatim.

## Measured facts pinned by the tests

- The Nyaa page lists **13** files (`S01E01`–`S01E13`, `[BD][1080p][AV1][OPUS][Dual Audio].mkv`),
  each with a parenthesised size such as `(212.0 MiB)`; the folder rows above them carry
  `fa-folder`, not `fa-file`, and must not become file entries.
- Its release note states `Portuguese (Brazil)` in the subtitle row, which the token vocabulary
  reads as `ptbr`; it carries no outbound reference row (`references` is `[]`).
- The TokyoTosho `Website:` row points at Erai-raws' own anime-list page today (it pointed at a
  `nyaa.si/view/…` page when the extractor was written), so the reference assertion pins that URL.
  The `Comment:` cell still carries `[POR-BR]` and no `href`, so `text` never picks up the pointer.
- Both notes sit just under `MAX_DESCRIPTION_CHARS` (3999 and 179 characters), so neither exercise
  the two-sided window; that rule keeps its own derived test in `test/description.spec.ts`.
