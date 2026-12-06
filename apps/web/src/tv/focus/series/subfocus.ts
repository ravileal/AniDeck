/**
 * The sub-focus follows the control (T81), as a pure rule.
 *
 * A still carries up to two controls beside itself — one shared corner (`Baixar`/`Cancelar`) and the
 * trash — and the remote can enter either of them. The hard-won invariant of this repo is not "which
 * control is entered" but "what happens when the control that held the focus is no longer painted":
 * exactly one effect (`useRowSubfocus`'s `useLayoutEffect`) resolves the entry against the verbs the
 * row is **really painting this frame**, and a control that disappeared either hands the focus to
 * its own slot's replacement or gives it back to the row. Removing a control never leaves the
 * sub-focus orphaned, and no other code is allowed to re-decide it per transition.
 *
 * The two functions here are that rule's two halves: `subfocusVerbs` says what is on screen,
 * `followSubfocus` says where the focus goes. Both are pure so the resolver can be a single effect,
 * and so the transitions (`Baixar → Cancelar`, a removal, a row that left the season) are tests
 * instead of television sessions.
 */

/**
 * The controls a still can lend its sub-focus to. `play` is the row itself and, when the card
 * paints an explicit play corner (downloaded), also a corner verb. `info` is the failure's corner
 * (T85); `monitor` is the future episode's own toggle.
 */
export type EpisodeVerb = 'play' | 'download' | 'cancel' | 'delete' | 'info' | 'monitor';

/** The two corners of a still: the shared action box, and the trash behind it. */
export type EpisodeSlot = 'action' | 'trash';

/** Which corner a verb is drawn in. */
export const verbSlot = (verb: EpisodeVerb): EpisodeSlot =>
  verb === 'delete' ? 'trash' : 'action';

/**
 * The verbs a row is **really painting** (T81): fewer than `row.controls`, because a removal owns
 * both corners for its whole length (T74) and a row that left the season paints nothing.
 */
/** The verbs a row draws in its action corner, in the order the corner paints them. */
const CORNER_VERBS: readonly EpisodeVerb[] = ['play', 'download', 'cancel', 'info', 'monitor'];
/** The trash is a corner only when the action table grants `delete` — never because a file exists. */
const trashOf = (controls: readonly string[]): EpisodeVerb[] =>
  controls.includes('delete') ? ['delete'] : [];
export function subfocusVerbs(
  row: { controls: readonly string[]; hasFile: boolean } | null | undefined,
  removal: boolean,
): EpisodeVerb[] {
  if (row === null || row === undefined) return [];
  if (removal) return ['delete'];
  const painted = CORNER_VERBS.filter((verb) => {
    if (!row.controls.includes(verb)) return false;
    // A6: explicit play corner only for file-on-disk rows (play+delete), not in-flight downloads.
    if (verb === 'play') return row.controls.includes('delete');
    return true;
  });
  return [...painted, ...trashOf(row.controls)];
}

/**
 * Where the sub-focus goes when the control it was on is no longer painted (T81).
 *
 * One rule for every swap in the same slot, and not one rule per transition (which is what left the
 * `Baixar → Cancelar` case behind after T80):
 *
 * 1. **Still there** — the control was not swapped, and the sub-focus stays exactly as it was.
 * 2. **The shared corner** — `Baixar` and `Cancelar` take turns in the same box, so the focus follows
 *    whatever is in it: the press that comes next is that control's own press, and `Cancelar` asks
 *    before it cancels, so a viewer who pressed OK on the corner never gets a silent cancellation.
 * 3. **The trash's corner** — only `Baixar` may take the trash's place. A focus meant for a file must
 *    never land on a `Cancelar` that appeared for another reason: a pending download does not inherit
 *    a press meant for the lixeira.
 * 4. **The slot emptied** — nobody inherits anything, and the sub-focus goes back to the row, which
 *    is the one control that is always there (`play`).
 *
 * `offered` must be what the row paints, not what it declares — see {@link subfocusVerbs}. A slot is
 * not the neighbourhood: a verb never migrates to the other corner, whatever appeared there.
 */
export function followSubfocus(
  verb: EpisodeVerb,
  offered: readonly EpisodeVerb[],
): EpisodeVerb | null {
  if (offered.includes(verb)) return verb;
  if (verbSlot(verb) === 'trash') return offered.includes('download') ? 'download' : null;
  if (offered.includes('cancel')) return 'cancel';
  return offered.includes('download') ? 'download' : null;
}
