/**
 * `value ?? fallback`, as a call.
 *
 * A row literal reads best with the default inline (`row.banner_image ?? null`), but every `??` is
 * a branch as far as the complexity meter is concerned: a table with twenty nullable columns then
 * reports the complexity of a decision tree for code that decides nothing. Naming the default keeps
 * the literal linear and the intent visible.
 */
export const withDefault = <T>(value: T | null | undefined, fallback: T): T => value ?? fallback;
