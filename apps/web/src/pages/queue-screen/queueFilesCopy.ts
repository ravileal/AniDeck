/**
 * The copy the pack-file picker toasts after a selection is published.
 *
 * One file is `1 arquivo marcado`; any other count is plural. It lives here, not inline in the hook,
 * because the count is the only variable and the sentence must not drift between singular and plural
 * (the bug this file exists to end: "1 arquivos marcados").
 */
export const markedFilesLabel = (count: number): string =>
  count === 1 ? '1 arquivo marcado' : `${count} arquivos marcados`;
