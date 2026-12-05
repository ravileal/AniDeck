# TODO — row-geometry

Re-record of the `/series/2` visual baseline with a structural guard, branch `row-geometry`.

| # | Step | Status | Proof |
| --- | --- | --- | --- |
| 1 | Measure the episode row at 1280/1440/1920 in the local build (tr, ring, buttons, cells) | done | `MEASURE` log: 65 px one-line rows, 67.5 px two-line rows, ring 42×42, 6 buttons, 5 cells all 65 |
| 2 | Re-record only the `/series/2` baseline keys, list the changed values | done | `VISUAL_UPDATE=1` printed 4 keys per viewport; `git diff tests/visual/baseline.json` touches only `/series/2@*` |
| 3 | Add `tests/visual/row-geometry.spec.ts`: height band 60–76, ring exactly 42, five cells as tall as the row, nothing of the status cell outside the row | done | spec green in three viewports (`6 passed`) |
| 4 | Prove sensitivity: ring at 60 px and extra row padding go red; re-recording the baseline does not rescue them | done | ring 60 → rows 83 px, `6 failed`; padding 18 px → 79 px, `6 failed`; re-record at 79 px keeps the structural spec red |
| 5 | `VISUAL=1` for the `/series/2` specs, then `node scripts/gate.sh` | done | `12 passed` for `series`, `series-scoring` and `row-geometry`; `node scripts/gate.sh` → `GATE: PASS` (8/10 steps green, visual skipped without `VISUAL=1`) |
| 6 | `VISUAL=1 node scripts/gate.sh` end to end | blocked | the `/series/2` suites pass; the step then fails in `tv-nav`, which is red on `main` itself: the same 2 failures at `e13f542` (port 5322) and at `694c14c` (93 graph changes). `ArrowRight` on the failed stills `4:6`–`4:8` paints `data-subfocus="true"` but leaves DOM focus on the card, so the recorded `inPlace: corner:download` is not seen. Not a desktop-table regression and not re-recordable from this branch. |
