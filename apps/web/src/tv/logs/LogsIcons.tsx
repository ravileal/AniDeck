import type { ReactElement, SVGProps } from 'react';

/** Stroke glyphs shared by the logs screen and its `/logs`-only top-bar controls. */

const GLYPH = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: 'false',
} as const satisfies SVGProps<SVGSVGElement>;

export function ArrowLeftIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <path d="M19 12H5" />
      <path d="M11 6l-6 6 6 6" />
    </svg>
  );
}

export function GearIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V2.8h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z" />
    </svg>
  );
}

export function DocIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <path d="M7 3.5h7l4 4V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" />
      <path d="M14 3.5V8h4M9 12h6M9 15.5h6" />
    </svg>
  );
}

export function CopyIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <rect x="8" y="8" width="11" height="11" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </svg>
  );
}

export function DownloadIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <path d="M12 4v10" />
      <path d="M8 10.5l4 4 4-4" />
      <path d="M5 19h14" />
    </svg>
  );
}

export function TrashIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <path d="M4.5 7h15" />
      <path d="M9.5 7V4.5h5V7" />
      <path d="M6.8 7l.8 12.5h8.8L17.2 7" />
      <path d="M10.2 10.5v5.5M13.8 10.5v5.5" />
    </svg>
  );
}

export function SearchIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="M15 15l4.5 4.5" />
    </svg>
  );
}

export function ChevronDownIcon(): ReactElement {
  return (
    <svg {...GLYPH}>
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}
