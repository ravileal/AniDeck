import type { CSSProperties } from 'react';

/**
 * The row's layout styles, in one place so the pieces of the row (identity chips, actions, details)
 * cannot drift apart. Values are the ones the monolith shipped, unchanged.
 */

export const metaStyle: CSSProperties = { color: 'var(--ui-text-3)', fontSize: 12 };

export const titleLinkStyle: CSSProperties = { fontWeight: 600 };

export const lineStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 10,
};

export const releaseTitleStyle: CSSProperties = {
  ...metaStyle,
  flex: '1 1 240px',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

/** Same slot as the plain title, but a flex box so the link glyph keeps its own width. */
export const releaseLinkStyle: CSSProperties = {
  ...metaStyle,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flex: '1 1 240px',
  minWidth: 0,
};

export const releaseTitleTextStyle: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

export const fileLineStyle: CSSProperties = {
  ...metaStyle,
  display: 'flex',
  alignItems: 'baseline',
  gap: 8,
};

export const fileNameStyle: CSSProperties = {
  fontFamily: 'monospace',
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

export const hashStyle: CSSProperties = {
  ...metaStyle,
  fontFamily: 'monospace',
};

export const errorStyle: CSSProperties = {
  color: 'var(--ui-red)',
  fontSize: 12,
  overflowWrap: 'anywhere',
};

export const actionGroupStyle: CSSProperties = { display: 'flex', gap: 6, marginLeft: 'auto' };

export const columnStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8 };

export const progressBoxStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

export const filesBoxStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 2 };
