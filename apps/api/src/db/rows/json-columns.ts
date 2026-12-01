/**
 * A JSON column decoded as an object, or `null`.
 *
 * `null` is the answer for an empty, malformed or non-object column — never `{}` by accident, so a
 * caller can tell "no snapshot stored" from "an empty snapshot was stored".
 */
export const parseNullableObject = (raw: unknown): Record<string, unknown> | null => {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};
