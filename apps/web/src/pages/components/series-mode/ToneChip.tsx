import type { ReactElement } from 'react';
import type { SeriesModeTone } from './types';

/**
 * The two pieces every row of the library's dialogs is made of: the tone-coloured chip the verb's
 * icon sits in, and the two-line body that makes the verb unambiguous.
 */

/**
 * Tone → colour. The kit ships `--ui-accent`, `--ui-blue` and `--ui-red` but no info token, so
 * `info` borrows its blue instead of introducing an app-level palette entry the rest of the shell
 * does not use yet.
 */
const TONE_COLOR: Readonly<Record<SeriesModeTone, string>> = {
  accent: 'var(--ui-accent)',
  info: 'var(--ui-blue)',
  neutral: 'var(--ui-text-2)',
  danger: 'var(--ui-red)',
};

/** The tone-coloured chip the icon sits in — the colour is half of what names the action. */
export function ToneChip({
  tone,
  children,
}: {
  tone: SeriesModeTone;
  children: ReactElement;
}): ReactElement {
  const color = TONE_COLOR[tone];
  return (
    <span
      style={{
        display: 'inline-flex',
        flex: '0 0 auto',
        alignItems: 'center',
        justifyContent: 'center',
        width: 30,
        height: 30,
        borderRadius: 8,
        background: `color-mix(in srgb, ${color} 16%, transparent)`,
        color,
      }}
    >
      {children}
    </span>
  );
}

/** The two-line body of one row: the verb, then the sentence that makes it unambiguous. */
export function OptionText({
  label,
  description,
}: {
  label: string;
  description: string;
}): ReactElement {
  return (
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <span style={{ fontWeight: 600, color: 'var(--ui-text)' }}>{label}</span>
      <span style={{ fontSize: 12, color: 'var(--ui-text-2)' }}>{description}</span>
    </span>
  );
}
