# TODO — merge `row-component-suite`

- [x] Reproduce the two reported specs in `apps/web`; record which assertions fail.
  Proof: `rowFormat.test.tsx` 6/6 green ×10 isolated runs and inside the full suite;
  `SeriesPage.transitions.test.tsx` failed at line 413 (`expected false to be true`).
- [x] Trace the `Ação`-cell lock: `episodeActions.ts` computes `locked`, `EpisodeActionsCell` uses it.
  Proof: the jump button was disabled, the lead control's "Remover da fila" was not.
- [x] Fix the lead view to carry the row's own `busy` and the control to lock on it.
  Proof: `SeriesPage.transitions.test.tsx` 6/6 green.
- [x] Run the whole web suite, then `node scripts/gate.sh` until `GATE: PASS`.
  Proof: gate line and test count pasted in the session report.
- [x] One commit with the staged merge plus the fix.
  Proof: single `feat(web): cover the episode row across variants, a11y and errors`.
