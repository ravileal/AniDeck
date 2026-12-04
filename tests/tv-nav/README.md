# The TV arrow-key contract

The mode is driven by a remote: ←, ↑, →, ↓, Enter, Voltar. The Vitest suites press
`ArrowRight` in jsdom and prove which handler ran; jsdom has no layout, so they cannot prove
*where the focus landed*. This suite does: it opens each TV screen in Chromium at 1920×1080,
against the recorded API fixtures in `tests/visual/fixtures/`, and presses every arrow from every
control the ring registers.

```
pnpm tv-nav                    # all four screens
pnpm tv-nav --grep tv-series   # one screen
TV_NAV_UPDATE=1 pnpm tv-nav    # re-record the graphs and print the diff
VISUAL=1 pnpm run gate         # gate with visual + tv-nav in the same opt-in step
```

## What runs

- Screens: `/tv`, `/tv/season`, `/tv/series/2`, `/tv/anilist/16498`, and `/tv/play` with the player
  mounted (`play/`, its own graph: `graph/tv-play-player.json`).
- Controls: `[data-tv-card]` plus the rail's `[data-section-id]` — the attributes the focus engine
  itself registers. `tabIndex={-1}` is on purpose on every stop, so `[tabindex]` would find none.
- The rail is measured only where an arrow reaches it (`/tv` and `/tv/season`, the two screens that
  hand `←` at the left edge over to it). On the series and preview screens the rail is painted but
  has no arrow path; that is reported, not silently skipped.
- One fresh document per (control, key). The engine remembers depth and last item, so a walk would
  pin history; each measurement reloads, replays the control's canonical approach path, verifies
  the ring is on it, presses, and captures the boxes of the moment.

## The spatial rule

Inside a region (a line of cards, a column of episodes) the rule is strict: the destination starts
beyond the current box in the key's direction (8 px of tolerance for the focus scale), overlaps it
on the perpendicular axis, and is the closest along the walked axis.

Between regions the target region must lie in the key's half-plane and the landing must be the
member closest to the band the ring left. Two allowances, both declared:

- the **rail** is a destination sidebar: a crossing only has to land inside it, and only from the
  regions that hand over to it;
- **remembered depth** (`useRingState.lastIndex`): when the viewer crosses back into a region they
  were already in during the approach, landing on the stop they left is accepted as well as the
  spatial winner.

An in-place affordance (`Adicionar` inside a season tile, the `Baixar`/`Excluir` corner of an
episode) does not move the ring and is stored as `inPlace`, not judged as a direction.

## The rest of the remote

The four arrows are half of the contract. `interactions/` covers the other half — OK on every
control, Voltar (both the webOS `461` and `Escape`, with the focus memory restored at every depth),
the rail's search, and a reachability assertion for the rail itself. It runs in this same suite,
against the same fixtures, and has its own versioned graphs under `interactions/graph/`.
See `interactions/README.md` for the oracle and for the seven defects the screens carry today.

## The files

| file | role |
|---|---|
| `tv-nav.spec.ts` | the four screen tests |
| `tv-series-layout.spec.ts` | the series screen's season band: full height, rows centred, nothing cut |
| `harness.ts` | browser side: open, discover, walk, capture scenes |
| `graph.ts` | boxes, regions, the oracle, the versioned-graph diff |
| `assert.ts` | the ratchet: new violation fails, recorded violation that heals also fails |
| `screens.ts` | the four screens, their regions and rail hand-overs |
| `graph/<screen>.json` | the contract: controls, boxes, approach paths, edges, terminals, known debt |
| `play/tv-play-nav.spec.ts` | `/tv/play`: opening state, arrows, `Enter` on play/pause, the `Voltar` route, and the corner that has no button |
| `play/screen.ts` | the player's stops (library ids), the walk, reusing the oracle and the ratchet |
| `play/layers.ts` | the top corner as *paint*: no node, no button in the HUD band, `elementFromPoint` and a screenshot of the band |
| `play/stream.ts` | the local `/playback` answer and the HLS route interception |
| `play/hls/` | the 6 s, 128×72 clip (47 KB) the player really decodes |

## `/tv/play`: a stream of our own

The route mounts the bundled library on an HLS URL built from the answer's `playerBaseUrl`.
The suite points that base at the dev server and serves the manifest and three mpegts segments from
`play/hls/` through `page.route`, so the `<video>` decodes a real stream without touching the
network or the player at `192.168.1.12:8498`. The route state is installed as the entry's
`history.state` before the app boots — exactly what the series screen hands it — and the playback
is paused after the first frame, because the player hides and blurs its ring after 5 s of playback.
The stops are the library's own, all of them: `#pl-seek` and `.pl-controls button`. The route paints
no way-out button — on a TV, leaving is the remote's Voltar, translated into the library's `onClose`
and handled as a route — so the bar is the top of the ring and `↑` clamps there instead of falling
through to the library's `tvUp`. `#pl-big-play` is painted but no key is routed to it, so it is not
a stop. The route opens with the ring on `#pl-play` (`useTvRing`), holds the OSD while a stop is
focused, and owns the seek row's `↓` and the row's clamped ends — the spec measures the opening,
every arrow, a complete walk of the six stops, and that the ring survives past the library's
five-second idle.

Re-record that graph with:

```
TV_NAV_UPDATE=1 pnpm tv-nav --grep tv-play-player
```

### A stop is a pixel, not a node

The graph proves where the ring goes. It cannot prove the stop can be *seen*, and on this screen
that was the whole bug: the old `#tv-play-exit` had a box, took the focus and answered `Enter` while
the player's stage (`position: fixed; z-index: 40`) painted over it, so its ring was computed as
`3px solid rgb(0, 201, 167)` and not one of those pixels reached the screen. The layer fix is still
here — `.tv-play-host` is `isolation: isolate`, so the library's `z-index` resolves inside the host
and anything the route paints above it (today, only the notice) is not outbid by the player.

The button itself was removed, because on a TV the remote's Voltar is the exit and a redundant
corner stop is one more place for the ring to get lost. The lesson survives as the rule for its
absence: hiding a control is not removing a stop. `play/layers.ts` measures the corner the way the
compositor does — no element carries `#tv-play-exit`, no painted `<button>` reaches into the HUD's
band, `elementFromPoint` at the old pill's centre returns the player's own chrome rather than a
control, and a real screenshot of the band (`test-results/tv-exit/hud-no-exit.png`) is the evidence
a human opens. `offsetParent` is useless here: every stop on this screen is fixed-position, so
`null` proves nothing.

A failure reads like the sentence the owner uses:

```
/tv/season · de "Biblioteca" → baixo esperava "Lançamentos" e foi para "Tensei Shitara Ken Deshita…"
  atual [18, 154, 227, 52]
  esperado [10, 143, 67, 52]
  destino [136, 623, 269, 481]
```

## Today's debt

`knownViolations` and `knownProblems` in each graph file are the measured state of this commit:
the owner decides what to fix, and the baseline fails if any of it changes without a re-record.
The categories are `escape` (the key left a control that had no neighbour), `dead-end` (a press
died on the way), `wrong-member` / `wrong-region` (landed on the wrong control of the right/another
region), `rail-member` (the rail crossing did not land in the rail), plus `viewport`, `unreachable`
and `loop` for the invariants.
