/**
 * The line between a television screen and a dialog open on top of it.
 *
 * The series screen's two capture listeners (the ring's keys and the row's corners) own every press
 * that arrives while the screen is up. A dialog changes that without either side knowing about the
 * other: the press belongs to the dialog, so the screen must **not** handle it and must not swallow
 * it either — the dialog's own handler is what turns it into a focus move.
 *
 * The rule is expressed once, here, and both listeners ask it: an event whose target sits inside a
 * `[data-tv-dialog]` is not the screen's.
 */
export const TV_DIALOG_ATTRIBUTE = 'data-tv-dialog';

export const isInsideTvDialog = (event: Event): boolean => {
  const target = event.target;
  if (!(target instanceof Element)) return false;
  return target.closest(`[${TV_DIALOG_ATTRIBUTE}]`) !== null;
};

/**
 * A key listener that stands down for presses starting inside a dialog: the shape both of the
 * screen's listeners are attached with (`unlessDialog(handleKeyDown)`).
 */
export const unlessDialog =
  <T extends Event>(run: (event: T) => void) =>
  (event: T): void => {
    if (!isInsideTvDialog(event)) run(event);
  };
