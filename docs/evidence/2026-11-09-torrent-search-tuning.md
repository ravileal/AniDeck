# Torrent search tuning — finding PT-BR (or at least English) for any anime

Study opened 9 Nov 2026. Question: which combination of search settings makes the tracker find a
downloadable release with **PT-BR subtitles**, or at least **English**, for anime that are airing,
long finished, or simply not popular.

This document is the running record: method first, then the measured baseline, then one section per
hypothesis as each finishes. Numbers only come from `harness.mjs`; nothing here is an estimate.

## Method

- **Fixed sample of 15 series from AniList**, three strata, so a change can be compared across runs
  instead of against a moving target:

| stratum | what it is |
|---|---|
| `airing` | 3 shows currently releasing, popularity > 100k — the easy control |
| `obscure_recent` | 6 finished TV anime, 2010–2022, **popularity 3 000–30 000** |
| `obscure_old` | 6 finished TV anime, 1990–2007, **popularity 1 500–20 000** |

| series | year | eps | popularity (AniList) | English title |
|---|---|---|---|---|
| ONE PIECE | 1999 | — | 768 018 | ONE PIECE |
| Kusuriya no Hitorigoto 3rd Season | 2026 | 12 | 111 488 | The Apothecary Diaries Season 3 |
| Black Clover 2nd Season | 2026 | — | 107 406 | Black Clover Season 2 |
| Cardfight!! Vanguard: overDress Season 2 | 2021 | 13 | 3 005 | Cardfight!! Vanguard overDress Season 2 |
| Yu☆Gi☆Oh! GO RUSH!! | 2022 | 151 | 3 020 | Yu-Gi-Oh! GO RUSH!! |
| Kaitou Tenshi Twin Angel: Kyun Kyun☆Tokimeki Paradise!! | 2011 | 12 | 3 073 | Twin Angel: Twinkle Paradise |
| BAKUMATSU Crisis | 2019 | 12 | 3 131 | BAKUMATSU Crisis |
| MUTEKING THE Dancing HERO | 2021 | 12 | 3 151 | MUTEKING THE Dancing HERO |
| Pretty Rhythm: Dear My Future | 2012 | 51 | 3 156 | — |
| Koutetsu Sangokushi | 2007 | 25 | 1 512 | — |
| Ginyuu Mokushiroku Meine Liebe Wieder | 2006 | 13 | 1 516 | — |
| Bouken Ou Beet Excellion | 2005 | 25 | 1 519 | Beet the Vandel Buster Excellion |
| Sasami☆Mahou Shoujo Club Season 2 | 2006 | 13 | 1 526 | Sasami Magical Girls Club 2 |
| Transformers: Car Robots | 2000 | 39 | 1 533 | Transformers: Robots in Disguise |
| Haja Kyosei G Dangaiou | 2001 | 13 | 1 534 | Great Dangaioh |

- **One measurement tool**, `/tmp/tsearch/harness.mjs`. It takes a config (indexers, categories,
  alias strategy, query terms, title gate on/off), queries the real feeds through the package's own
  adapters, and answers per series: how many title-matched releases carry a **PT-BR** claim, how many
  carry **English**, how many carry **nothing**. Every HTTP response is cached on disk
  (`/tmp/tsearch/cache`), so extra configurations over the same queries cost no extra fetches.
- **Success metric**: `ptbrSeries` (series with at least one PT-BR release) — that is the goal.
  `engOnlySeries` is the fallback, `nothingSeries` is the failure. Request count is the price.

## Baseline (measured 9 Nov 2026)

Config: `english+romaji` aliases (cap 4), terms `plain + S0X + Multi`, categories `1_3 + 1_2`,
indexers `nyaa + tokyotosho`, title gate on.

| stratum | series | with PT-BR | English only | nothing |
|---|---|---|---|---|
| airing | 3 | **3** | 0 | 0 |
| obscure_recent | 6 | **1** | 3 | 2 |
| obscure_old | 6 | **2** | 0 | 5 |
| **total** | **15** | **6** | **3** | **7** |

216 requests, **44 failures**. Per series:

| series | fetched | matched | PT-BR | English |
|---|---|---|---|---|
| ONE PIECE | 637 | 404 | 206 | 94 |
| Kusuriya no Hitorigoto 3rd Season | 189 | 93 | 70 | 29 |
| Black Clover 2nd Season | 120 | 72 | 50 | 12 |
| Cardfight!! Vanguard: overDress Season 2 | 14 | **0** | 0 | 0 |
| Yu☆Gi☆Oh! GO RUSH!! | 86 | 62 | 17 | 22 |
| Kaitou Tenshi Twin Angel … | 54 | 53 | 0 | 11 |
| BAKUMATSU Crisis | 96 | 77 | 0 | 28 |
| MUTEKING THE Dancing HERO | 113 | 113 | 0 | 40 |
| Pretty Rhythm: Dear My Future | 124 | 111 | 0 | 0 |
| Koutetsu Sangokushi | 38 | 37 | 0 | 0 |
| Ginyuu Mokushiroku Meine Liebe Wieder | **0** | 0 | 0 | 0 |
| Bouken Ou Beet Excellion | 3 | 3 | 0 | 0 |
| Sasami☆Mahou Shoujo Club Season 2 | 2 | 1 | 1 | 0 |
| Transformers: Car Robots | 14 | 9 | 0 | 0 |
| Haja Kyosei G Dangaiou | 5 | 4 | 1 | 1 |

What the baseline already says, before any hypothesis: the search finds *something* for 13 of 15
series; what it fails at is (a) series whose feed answers **zero rows** (`Ginyuu Mokushiroku …`),
(b) rows the title gate throws away (`Cardfight!! Vanguard: overDress Season 2`: 14 fetched, 0
matched), and (c) the old stratum, where 37 matched releases still name no language at all.

## H1 — extra query terms (`PT-BR`, `Legendado`, `Dublado`, `Multi-Sub`, `Batch`, `BD`, `01`)

**Refuted.** No extra term adds a single series. Every variant lands on the same `6 / 3 / 7`:

| config | requests | PT-BR | EN only | nothing |
|---|---|---|---|---|
| baseline `plain+season+multi` | 216 | 6 | 3 | 7 |
| `+ptbr` / `+legendado` / `+dublado` / `+multisub` / `+batch` / `+bd` / `+ep01` | 288 each | 6 | 3 | 7 |
| the "champion" combo `+ptbr+multisub+legendado` | 432 | 6 | 3 | 7 |
| ten terms at once | 720 | 6 | 3 | 7 |
| **`plain` alone** | **72** | **6** | **3** | **7** |
| `plain+multi` | 144 | 6 | 3 | 7 |
| PT terms only (no `plain`) | 504 | 4 | 3 | 9 |

Mechanism: a term built by appending a word returns **zero rows on Nyaa for every one of the twelve
obscure series**; the shows that do have a PT-BR release are found by the bare title. The vocabulary
`PT-BR`/`Legendado` does not exist in Nyaa release titles — measured, not assumed.

**Best configuration: `terms = [plain]`** — identical coverage with 72 requests instead of 216 (−67 %)
and 7 failures instead of 44.

## H2 — aliases and the title gate

**This section invalidates the baseline itself: the six "PT-BR" were false positives.** The harness
regex counts `MULTi` (French), `MultiSub`, `English Dub` and `Dual Audio` as Portuguese. With a strict
filter (`pt-br|português|portuguese|legendado|dublado`) the sample reads **0 of 15 series, with the
gate on or off**. The ceiling of six was the regex, not the offer.

| alias variant | PT-BR | EN only | nothing | matched | requests | gate dropped |
|---|---|---|---|---|---|---|
| `english+romaji` (baseline) | 6 | 3 | 7 | 1039 / 1495 | 216 | 456 (31 %) |
| `english+romaji`, gate off | 6 | 5 | 5 | 1495 | 216 | 0 |
| `romaji` | 4 | 3 | 8 | 917 / 1284 | 135 | 367 |
| `english` | 6 | 2 | 8 | 721 / 1237 | 108 | 516 (42 %) |
| `romaji+english+native` | 6 | 3 | 7 | 1039 / 1496 | 333 | 457 |
| `all` (cap 8) | 6 | 3 | 7 | 1186 / 1684 | 468 | 498 |
| `english+romaji+syn` (cap 8) | 6 | 3 | 7 | 1186 / 1683 | 351 | 497 |

- **The gate is not the bottleneck**: it drops ~30 % of titles and only moves two series out of the
  empty class (`Cardfight overDress S2`, `Koutetsu Sangokushi`); the other five stay empty with it off.
- **`native` is pure cost**: +117 requests, one extra title, zero series.
- **Synonyms only pay when filtered by near-variant**: the raw list takes `Ginyuu Mokushiroku Meine
  Liebe Wieder` from 0 to 17 titles (alias `Meine Liebe Wieder`), at 2.2× the requests and zero PT-BR.
- **The real defect is `normalizeTitle`, which deletes every `(...)`/`[...]` block** — and that is
  where obscure uploads put the alternative name. `[AniMecha] Great Dangaioh … [Haja Kyosei G
  Dangaiou]` normalises to `great dangaioh`, so the alias is erased before the score; the same shape
  loses `Sasami Magical Girls Club (Sasami: Mahou Shoujo Club)` and `[T-N]Transformers_Car_Robots_02`
  against the English alias. Four of the six empty old series are this, not a catalogue hole.
- Side finding: `parseRelease` marks the `(CR)` tag as `eng`, which is why a French VOSTFR batch reads
  as English.

## H3 — indexer and category coverage

**TokyoTosho accounts for 100 % of the 44 failures and adds zero series.**

| variant | requests | failures | PT-BR | EN only | nothing |
|---|---|---|---|---|---|
| Nyaa only (`1_3 + 1_2`) | 144 | **0** | 6 | 3 | 6 |
| TokyoTosho only | 72 | **44** | 3 | 3 | 9 |
| both (baseline) | 216 | 44 | 6 | 3 | 6 |
| Nyaa `0_0` (everything) | 72 | 0 | 6 | 3 | 6 |
| Nyaa `1_3+1_2+1_1` (adds raw) | 216 | 0 | 6 | 3 | 6 |
| seeders browse, six old series | 90 | 82 | 2 | 0 | 4 |

- TokyoTosho is **alive**, not dead: 72/72 HTTP 200, and an empty result is a 17-byte body
  (`</channel></rss`) that the parser reads as a corrupt feed — those are exactly the 44 failures.
  It adds 41 releases on the old series, all from English-sub groups the title does not declare, and
  **not one `ptbr`**. Cost: 72 requests for zero series. Disable it.
- **Categories: `1_3 + 1_2` is already optimal.** `c=0` is not a valid code (HTTP 400; "everything" is
  `0_0` or `1_0`), and the merged feed dilutes the 75-row window (ONE PIECE: 60 → 35 PT-BR matches).
  Adding raw costs +72 requests and changes no series.
- **Seeders browse buys nothing for the old ones**: their catalogue fits inside the RSS window, 82 of
  90 pages come back without the torrent table, and the only three rows it reveals
  (`Transformers: Car Robots`) are rejected by the gate. It pays above 75 lines — i.e. for popular
  shows, not for the obscure.

## H4 — the release page as the missing signal

38 release pages read across nine series (40 requests, 9.4 % of the matched releases, including 15
pages from the non-English category):

| series | matched | pages read | PT-BR | English | nothing |
|---|---|---|---|---|---|
| MUTEKING THE Dancing HERO | 113 | 7 | 0 | 1 | 6 |
| Pretty Rhythm: Dear My Future | 111 | 6 | 0 | 0 | 5 |
| BAKUMATSU Crisis | 77 | 6 | 0 | 1 | 5 |
| Kaitou Tenshi Twin Angel | 53 | 6 | 0 | 1 | 2 |
| Koutetsu Sangokushi | 37 | 5 | 0 | 0 | 5 |
| Transformers: Car Robots | 9 | 5 | 0 | 0 | 5 |
| Bouken Ou Beet Excellion | 3 | 3 | 0 | 0 | 3 |
| **total** | **403** | **38** | **0** | **3** | **31** |

**Zero of the 38 pages declares PT-BR once.** 12 pages carry no description at all, 4 declare a single
foreign language (Russian, Spanish, Italian), and the remaining 26 have a real release note and still
no Portuguese. The page rescues English in three series. The page is not where PT-BR hides for these
shows — it does not exist on the indexer.

## H5 — shape of the query

The term shape changes how many rows come back, not whether a release exists: every reasonable variant
closes on `3 / 3 / 6` for the twelve obscure series.

| variant (example, Cardfight) | PT-BR | EN only | nothing | matched | queries at the 75 cap |
|---|---|---|---|---|---|
| `full` (baseline) | 3 | 3 | 6 | 287 | 2 |
| `punct` (`Cardfight Vanguard overDress Season 2`) | 3 | 3 | 6 | **322** | 3 |
| `core` (no season, no `!!`/`:`) | 3 | 3 | 6 | **322** | 5 |
| `tok3` / `tail2` | 3 | 3 | 6 | 303 / 308 | 6 / 5 |
| `head` / `tok2` (shorter) | 3 | 3 | 6 | 261 / 264 | 5 / 7 |
| `+ Batch` (only when the plain term is empty) | 0 | 1 | 11 | 15 | **0** |
| `+ Multi` | 0 | 2 | 10 | 67 | **0** |
| with year / with `S0N` / `+ PT-BR` / `+ Legendado` | 1 / 0 / 0 / 0 | 0 | 11+ | 3 / 2 / 0 / 0 | 0 |

- `core`/`punct` maximise approved lines (**+12 %**) but saturate the 75-row window in 5 of 24 queries,
  always on short ambiguous titles, where the extra rows are later seasons pushing the wanted one out.
- The modifiers that never saturate are the release-shape ones: `+Multi` (67 lines, 0.77 precision)
  and `+Batch` (15 lines), which recover the 2021 Cardfight batch and the GO RUSH batch.
- `year`, `S0N`, `PT-BR` and `Legendado` are worthless: 3, 2, 0 and 0 lines.
- **The rule the four focus cases prove: the term you query must also be an alias the gate accepts.**
  `tail2` and `Batch` find the right rows and the gate throws them away in three of the four cases —
  `Gin`yuu` (the backtick makes Nyaa tokenise `gin` + `yuu`), `Beet Vandel Buster Excellion`
  (`Excelion`/`Excellion` and English word order), `Cardfight!! Vanguard overDress` (the real alias is
  the one without `Season 2`). Only `Koutetsu Sangokushi` is a genuine catalogue hole.

## Verdict

**The search configuration was never the bottleneck — the alias normalisation was, and the metric
was lying.** The measured combination:

| knob | today | adopt | why |
|---|---|---|---|
| indexers | Nyaa + TokyoTosho | **Nyaa only** | TokyoTosho adds zero series, 44 failures, 72 requests |
| categories | `1_3 + 1_2` | **keep** | already optimal; `0` is invalid, raw adds nothing |
| terms | `plain + S0X + Multi` | **`plain`** (+`Batch`/`Multi`/`01` only as a second pass when the plain term approves zero) | same coverage, 216 → 72 requests |
| aliases | `english+romaji`, cap 4 | **keep**, plus the normalisation fixes | `native` and the raw synonym list are pure cost |
| title gate | on | **keep on** | drops 30 % of noise, moves two series |
| seeders browse | always for undecided | **only when the series' catalogue exceeds the 75-row window** | zero gain on the old ones |
| release page | always for the leader | **keep** (T35.3) — it does not buy PT-BR, but it prices English correctly | 0 of 38 pages named PT-BR |

**The fixes that actually move the needle, in order of measured value:**

1. **Do not let `normalizeTitle` swallow bracketed/parenthesised names** — that is what erases
   `[Haja Kyosei G Dangaiou]`, `(Sasami: Mahou Shoujo Club)` and the `[T-N]Transformers_Car_Robots`
   alias; it accounts for four of the six empty old series.
2. **Alias hygiene**: drop the backtick/apostrophe instead of splitting the word (`Gin`yuu` →
   `ginyuu`), drop `Season N`/year from the alias, accept `Excelion`/`Excellion` and English word
   order (`Beet Vandel Buster`).
3. **Second pass only when the first returns nothing**: `+Batch`, `+Multi`, `+01` — two requests that
   recover a whole cour pack.
4. **Fix the language detection before trusting any PT-BR number**: `MULTi` (French), `MultiSub`,
   `Dual Audio` and the `(CR)` tag are not Portuguese. With a strict filter the sample's PT-BR
   coverage of obscure titles is **0/15, not 6/15**.

Honest limit, measured: for anime that are old and unpopular, **PT-BR does not exist on these
indexers** — 0 of 38 release pages, including the non-English category. English does exist, and it is
reachable through the alias fixes above; PT-BR in that segment is a Bazarr/external-subtitle problem,
not a search-configuration one.

