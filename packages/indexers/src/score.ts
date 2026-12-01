/**
 * Release scorer: `ParsedRelease` + `RawRelease` + `SeriesScoreProfile` → `ScoredRelease`.
 *
 * Weights (plan §6):
 *
 * | Signal                                    | Weight |
 * |-------------------------------------------|--------|
 * | subs `ptbr` / `multi` / `raw` / `eng` / `unknown` | +30 / +26 / -100 / +6 / 0 |
 * | resolution 2160p / 1080p / 720p / 480p    | +12 / +10 / +5 / -5 |
 * | codec av1 / h265 / h264                   | +6 / +6 / +3 |
 * | source BD / WEB / TV / DVD                | +8 / +5 / +2 / 0 |
 * | seeders `>= 50` / `>= 10` / `>= 1`        | +22 / +12 / +4 |
 * | trusted release (`raw.trusted`)           | +5 |
 * | category English-translated + subs `eng`  | +2 |
 * | category Non-English + subs `ptbr`        | +3 |
 * | best title-alias match                    | +round(score × 10) |
 * | preferred group / preferred term (each)   | +20 / +8 |
 * | size inside the profile ceiling           | +5 |
 * | size above the profile ceiling            | -20 |
 *
 * The `subs` row is the only place the language preference costs points: `ptbr` +30, `multi` +26,
 * `raw` -100, `eng` +6, `unknown` 0. That ranking is the whole of `preferPtbr` — it never gates the
 * verdict (T13.2), so an English-only release is `accepted` and grabbable, just sorted below a
 * PT-BR one.
 *
 * There is **one** gate and it is the total (T13.8): a release is `accepted` only when its score is
 * **above zero**, and only `accepted` releases are downloaded. A value nobody wants is therefore a
 * very negative weight instead of a flag — `subs/raw` ships at -100, which beats the four criteria's
 * best case (+30 subtitles +22 seeders +12 resolution +6 codec +8 source = **+78**), so with the
 * shipped profile a release with no subtitle track stays `unsure`. It does **not** beat the fixed
 * signals (trusted +5, category +3, preferred group +20, preferred term +8, size +5, title match
 * +10, episode +8, season +3 = **+62** on top): a profile that switches all of them on can lift a
 * `raw` release to at most +40 and accept it. The floor of the weight scale is -100, so the number
 * cannot go lower without widening the scale (recorded in T13.8). Nothing reads a value for a
 * verdict, so a wrongly priced row is visible in the number the screen already shows.
 *
 * With a `ReleaseContext` the scorer also honours the season/episode the user asked for (T9.6):
 *
 * | Signal (only with the matching `context` field defined)      | Weight |
 * |--------------------------------------------------------------|--------|
 * | `parsed.episodes` includes `context.episode`                 | +8     |
 * | `parsed.season === context.season` (both defined)            | +3     |
 * | `parsed.season` defined and different from `context.season`  | -10    |
 *
 * Without a context every number and verdict is the pre-T9.6 one.
 *
 * The `-10` is ranking only. One tracked series is **one season** (T9.15), so a caller that knows
 * the season must call {@link scoreWithContext}, not `scoreRelease`: that wrapper is where a
 * release naming another cour is rejected outright. The feed and the rules preview both go through
 * it, so the screen can never predict a grab the refresh would refuse.
 *
 * Rules, in this order:
 *
 * 1. a `rejected` title substring always wins (`verdict='rejected'`, `rejectedReason` set);
 * 2. a missing `required` substring rejects too (`missing_required:<term>`);
 * 3. a release that names other episodes and is not a pack/batch rejects with
 *    `rejectedReason='episode_mismatch'` when `context.episode` is set;
 * 4. when `profile.aliases` is non-empty and no alias matches the title, the release cannot be this
 *    series: `verdict='rejected'`, `rejectedReason='title_mismatch'`;
 * 5. a release with no episode number at all (movie, unnumbered dump) is `unsure` with
 *    `rejectedReason='episode_missing'` when `context.episode` is set — unsure, not rejected: it
 *    may still be the right file, it just needs a human (T9.8);
 * 6. otherwise `accepted` when the additive score is **above zero**, `unsure` when it is zero or
 *    negative (T13.8). This is the only score-driven verdict: the language preference is never a
 *    gate (T13.2). A release with no PT-BR track already pays for it in the `subs` row (+6 for
 *    `eng`, +26 for `multi`, 0 for `unknown`), so it stays `accepted` whenever the total is positive
 *    and the automatic selection can grab an English-only series. Every non-PT-BR release still
 *    carries the `no_ptbr_signal` reason so the UI can explain the ordering — it is sorted below the
 *    PT-BR releases by score, never hidden and never blocked.
 *
 * `scoreWithContext` adds rule 7 on top of the list above: a release naming a positive season other
 * than `context.season` is `rejected` with `rejectedReason='season_mismatch'`, whatever its score
 * (T9.15) — unless it proves it continues the tracked season (T18.3). A release does that when it
 * lists a run of at least two episodes, every one inside `1..context.episodesTotal`, and the run
 * starts above 1: the uploader counted across the seasons it invented instead of restarting at 1.
 * Such a row keeps the verdict and the score `scoreRelease` gave it (the −10 for naming another
 * cour stays), and its `season_mismatch` reason is replaced in place by `season:absolute`. Without
 * `context.episodesTotal` there is no evidence and the label-only gate applies unchanged.
 * It is a wrapper, not a weight, so `scoreRelease` on its own stays additive.
 *
 * The verdict rules 3 and 5 push their own code as the first entry of `reasons`; they never change
 * a weight, so every score stays the T9.6 one. Rules 3/5 are inert without `context.episode`,
 * which keeps every series-level (or pre-T9.6) caller byte-identical. A pack/batch is a candidate
 * like any other: it is priced by the same table and never demoted by a separate rule, so a
 * multi-sub pack with a better price outranks a single-episode release in English. T9.19 retired
 * the `episode_pack` rejection T9.8 introduced; the `-6` ranking penalty that replaced it is gone
 * too, because a pack that covers the episode is exactly as good a source for it.
 *
 * `reasons` starts with `subs:`, then the context signals (`episode:…` / `season:…`), then the rest
 * — and every other criterion of `values.sets` pushes `<setId>:<value>` in set order
 * (`resolution:1080p`, `codec:h265`, `source:BD`, `audio:jpn`), exactly where the four historical
 * fields used to push theirs. A title that matched nothing in a set gets no reason for it.
 *
 * An empty `aliases` list means "no title gate", so every pre-T9.2 profile keeps its verdicts.
 *
 * Pure and deterministic: no clock, no randomness, no IO. `reasons` is a stable, ordered list.
 *
 * The mechanics live next to this file: `score/base.ts` (the continuity-free core: the additive
 * table's entry point), `score/tally.ts` (the table itself and the gates), `score/weights.ts`
 * (point lookups), `score/signals.ts` (title/category matching) and `score/context.ts` (season gate
 * + continuity), over the shared shapes in `score/types.ts`. This module is the composition: the
 * core plus the continuity wrapper, re-exported as one surface. Every edge points down —
 * `types.ts` imports nothing, `base.ts` imports `tally.ts` but not the other way round, and
 * `context.ts` imports `base.ts` without `base.ts` importing it back.
 */

import type { ReleaseVerdict, ScoredRelease } from './score/types.js';

export type { ReleaseContext, ReleaseVerdict, ScoredRelease } from './score/types.js';
export { scoreRelease } from './score/base.js';
export { continuesSeason, isForeignSeason, scoreWithContext } from './score/context.js';
export { halveWeightFor, weightFor } from './score/weights.js';

/** Sort helper for the releases endpoint: accepted → unsure → rejected, score desc. */
export function compareScoredReleases(left: ScoredRelease, right: ScoredRelease): number {
  const rank: Record<ReleaseVerdict, number> = { accepted: 0, unsure: 1, rejected: 2 };
  const byVerdict = rank[left.verdict] - rank[right.verdict];
  if (byVerdict !== 0) return byVerdict;
  return right.score - left.score;
}
