# The TV animation contract

Six animations are declared in the television stylesheets. A `@keyframes` block proves a name is
spelled, not that the browser runs it: the rule can miss the node, the one-shot can already be
`finished` before a frame is painted, and `prefers-reduced-motion` can slow an infinite spinner down
instead of stopping it. This suite measures the animation the style engine actually built, on the
**production build** served by `vite preview` — not on the dev server's transformed sources.

```
pnpm tv-anim                     # build apps/web, preview it, measure the six states
pnpm tv-anim --grep spinner      # one state
TV_ANIM_PORT=5337 pnpm tv-anim   # a different free port
VISUAL=1 pnpm run gate           # gate with visual + tv-nav + tv-anim in the same opt-in step
```

## What is measured

For every state the spec reads the computed `animation-name`, `-duration`, `-iteration-count`,
`-fill-mode` and `-direction`; takes the animation object the element owns and its `playState`;
and samples that object's keyframes at chosen `currentTime`s (enter/leave are 260 ms/220 ms and may
already be finished, with `both` keeping the fill). Infinite animations are also watched live: the
clock must advance while `playState` is `running`. Every value is printed as the test's own
evidence.

Each state is reached through the screen's own UI, with the api answer held open by a route so the
transient state stays on screen. Nothing is injected into the DOM.

## The states

| animation | element | how the state is produced |
|---|---|---|
| `tv-splash-in` | `.tv-splash` | open `/tv` with the shelf unanswered |
| `tv-splash-pulse` | `.tv-splash-mark` | same splash |
| `tv-season-pulse` | `.tv-season-loading` | page 1 painted with `has-next`, page 2 held in flight |
| `tv-card-leave` | `.tv-series[data-removing='true']` | press «Remover da biblioteca», hold the DELETE |
| `tv-series-delete-spin` | `.tv-series-delete-ring` | two presses on the trash, hold the file DELETE |
| `tv-series-spin` | `.tv-series-spinner` | press `Baixar`, hold the `watch` submission |

## Reduced motion

The same six states run again in a context with `prefers-reduced-motion: reduce`. Each one must
compute `animation-name: none`, own no animation objects, and still have a non-empty, visible box
with opacity > 0 — the motion stops, the element does not disappear. `tv-series-spin` used to slow
to 2.4 s here; the `none` rule is the fix this suite pins.

## The files

| file | role |
|---|---|
| `animations.spec.ts` | the six states, normal motion and reduced motion |
| `../playwright.tv-anim.config.ts` | builds the app, previews it on `TV_ANIM_PORT`, one 1920×1080 project |
