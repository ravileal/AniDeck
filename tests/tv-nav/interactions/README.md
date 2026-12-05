# The rest of the remote: OK, Voltar and the rail

`tests/tv-nav/` measures the four arrows. This directory measures everything else a viewer does with
the remote: **OK** on every control the ring can own, **Voltar** (and what it gives back), the rail's
**search**, and whether the **rail** can be reached by arrows at all.

```
pnpm tv-nav                          # the arrows, then OK, Voltar, the search and the rail
pnpm tv-nav --grep "enter|voltar"    # this directory's suites, by name
TV_NAV_UPDATE=1 pnpm tv-nav          # re-record every graph and print what moved
```

All four suites run at 1920×1080 against the recorded API fixtures of `tests/visual/fixtures/`,
through the same stub (`tests/visual/api-stub.ts`) the arrow suite uses. The viewport is set with
`test.use` inside each spec, so the shared Playwright config is untouched.

## What runs

| spec | the question it answers |
|---|---|
| `enter.spec.ts` | does OK on each control do what *that* control promises? |
| `back.spec.ts` | does Voltar lead to the origin route **and** give back the item the viewer left, two and three levels deep? |
| `search.spec.ts` | does `s` open the field, does `↓` enter the answers, and where does the focus come back to after Voltar? |
| `rail.spec.ts` | is every rail item reachable from the opening focus by some sequence of arrows? |

Measured in this commit: **76 controls** accept OK (17 `/tv`, 29 `/tv/season`, 27 `/tv/series/2`,
3 `/tv/anilist/16498`), **8 rail items** are probed for reachability, and **29 journey steps** are
pressed through the two histories. 113 interactions in total, in about **100 s** of browser time
(the OK suite is one reload per control; the journeys are one document each).

## The key that means "voltar"

`tvActionFor` (`apps/web/src/tv/focus/keys.ts`) maps **`Escape`** and **`keyCode 461`** — webOS' own
back key, which arrives with no `key` at all — to `back`. `Backspace` is not in the map, and
`back-one-level.json` asserts that too: on the series screen it neither navigates nor moves the ring.
The `461` press is synthesized (`journey.ts#pressWebOsBack`), because Playwright's keyboard cannot
send a keyCode without a key; the handler reads `event.keyCode` and nothing else, so the synthetic
event exercises exactly the branch a television takes.

## The oracle

A press of OK has no geometry, so it is judged by **identity**: an effect table from the control's id
to the effect it promises (`expect.ts`), and a verdict that says "the effect of *that* control
happened".

| control | promise |
|---|---|
| `…series:<N>` | `/tv/series/<N>` |
| `tab:<t>` | the wall re-reads the cour `<t>` names, the tab paints active, the subtitle names it |
| `past:<S>:<Y>` | the wall re-reads that past cour, the chip paints active |
| `season:<id>` | `/tv/anilist/<id>` |
| `add:<id>` (in place) | `POST /api/v1/series`, and the tile says «Na biblioteca» |
| `rail:library` / `rail:season` | the library anchor scrolled to the scroller's own `scroll-padding-top` (or `/tv` where that section does not exist) / `/tv/season` |
| `back`, `remove-series` | `/tv` / `DELETE …` then `/tv` |
| `situation:<s>` | `PATCH /api/v1/series/<id>` |
| `<season>:<n>` | `/tv/play` when the episode is playable, the watch request when it can be fetched (a failed row retries the download), nothing while it has not aired |
| `corner:delete:<row>` / `corner:download:<row>` / `corner:info:<row>` | the row arms its confirmation / the watch request / the failure dialog, with no write |
| `action:back` / `action:none|all` | `/tv` / `POST /api/v1/series` then `/tv/series/<numeric id>` |

Each measurement is **one fresh document per control**: the arrow graph's approach path is replayed,
the ring is verified to stand on the control, the facts of the moment are read (which tab is active,
whether the episode is playable, whether it has aired), OK is pressed, and the outcome is read as
data — route, api write, active marks, armed corner, owned tile. Anything else (a route that is
plausible but wrong) fails.

Two judgement rules are narrower than the table, and both are declared in the file instead of
hidden:

- pressing a selector that is **already active** re-selects it and issues no request; the tab's paint
  is still judged, the situation chips' paint is not — they paint from the PATCH answer, and the
  recorded fixtures carry none, so judging them would measure the stub;
- an episode that **has not aired** is `none` on purpose: there is nothing to play and nothing to
  fetch. It is recorded as `none` so that a later change is a diff, not a surprise.

## The files

| file | role |
|---|---|
| `enter.spec.ts` | OK on every control, four screens |
| `back.spec.ts` | the four Voltar journeys |
| `search.spec.ts` | the rail's search, from `s` to the two Voltars |
| `rail.spec.ts` | the reachability assertion |
| `measure.ts` | enumerates the controls from the arrow graph, measures OK, walks the rail |
| `expect.ts` | the effect table and the verdict |
| `observe.ts` | the browser side: what one press did |
| `journey.ts` | the step runner the two histories share |
| `harness.ts` | opening a screen with no focus memory, replaying an approach path |
| `graph.ts` | the versioned files and their ratchet |
| `graph/enter-<screen>.json` | one record per control: expected effect, measured effect, verdict |
| `graph/rail-<screen>.json` | painted or absent, and the sequence that reaches each item |
| `graph/back*.json`, `graph/search*.json` | one step per line: action, route, focus, paint, verdict |

`TV_NAV_UPDATE=1` re-records and prints the diff; anything else fails with the lines that moved. The
diff is generic — it walks whatever the file holds — so a field cannot fall out of the contract
because nobody remembered to compare it.

One reason the OK suite clears `sessionStorage` before each measurement, and the Voltar journeys do
not: OK on a shelf card is what *writes* the focus memory (`anime-tracker:tv-focus:shelf`), so a
second measurement would open on the card the previous one left and replay its approach path from the
wrong stop. In the journeys the memory is the thing under test, so it stays.

## Today's debt

**11 recorded violations**, which are **7 distinct defects** (a reachability failure is recorded by
both the OK suite and the rail suite, on purpose: one says "there is no press that reaches it", the
other says "there is no arrow that reaches it"). They are the measured state of this commit: the
owner decides the fix, and the ratchet fails if any of them changes without a re-record.

| # | where | action | what happened | what should happen |
|---|---|---|---|---|
| 1 | `/tv/season` | OK on the rail's «Biblioteca» | opened the preview of the first poster (`/tv/anilist/195539`) | go back to the shelf: the screen's ring does not ignore a press made inside the rail, unlike the shelf's own `shelfPressOf` guard |
| 2 | `/tv/season` | arrows towards «Lançamentos» | no sequence reaches it, though it is painted and is the route's own item | the rail is reachable item by item — it is the only way around the app |
| 3 | `/tv/series/:id` | every arrow | the rail is **not painted** at all: the detail screen is mounted outside `TvShellPage` | the rail (and its search, and ← towards it) exists on the detail screens |
| 4 | `/tv/anilist/:id` | every arrow | same: no rail on the preview route | same |
| 5 | `/tv/anilist/:id` | OK on «Apenas adicionar» / «Baixar tudo» | `POST /api/v1/series`, then `/tv/series/undefined` | open the series the answer names; a malformed answer must not become a route |
| 6 | `/tv/anilist/:id` | Voltar from a preview opened through the search | `/tv`, focus on the shelf's default card: the result and the query are gone | give the result (and the query) back |
| 7 | `/tv` | second Voltar on an empty search field | the rail closes and the browser's focus stays on `<body>`, while the ring keeps painting the shelf card | the ring's own card takes the focus back, so the next arrow and a screen reader agree with what is painted |

Declared, not counted as debt: Voltar from the results puts the caret back in the search field (the
screen's own «limpar tudo») while the ring returns to the card the viewer had parked on — two focus
indications for the same screen, recorded as such in `search-back.json`.
