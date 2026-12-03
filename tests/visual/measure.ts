import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

/**
 * The meter: what a screen's geometry *is*, in numbers a diff can be read from.
 *
 * It replaces pixel diffing on purpose. A pixel diff says "37 pixels changed in the middle of the
 * page"; it cannot say "the grid went from six columns to five", and it fails on a font hint or a
 * half-pixel scrollbar. The numbers here are the ones the product actually promises — how many
 * columns the grid resolved, how wide the gap is, where each landmark box sits, the smallest
 * rendered type, whether the page scrolls sideways, and every painted colour that is not one of the
 * theme's own tokens.
 *
 * Everything is measured inside the page (`page.evaluate`), because only the browser knows the
 * answer; the token list is read here, at module load, from `apps/web/src/theme.css` — the file the
 * app ships — so a colour added to the palette is a token by definition, and a colour hard-coded in
 * a component stays visible as debt until it is replaced.
 */

/** A box in CSS pixels, rounded to the nearest pixel (`x/y` from the viewport's top-left). */
export interface VisualBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridMeasurement {
  /** Tracks the browser resolved for `grid-template-columns`. */
  columns: number;
  /** `column-gap` in pixels. */
  gap: number;
  /** The grid's own content width. */
  width: number;
  box: VisualBox;
}

export interface Measurement {
  grid: GridMeasurement | null;
  boxes: Record<string, VisualBox>;
  /** Smallest `font-size` among visible text-bearing nodes. */
  minFont: number;
  /** Text nodes painted below 12 px: how many, and at which sizes. */
  below12: { count: number; sizes: Record<string, number> };
  /** `scrollWidth - clientWidth`: anything above zero is a horizontal scrollbar. */
  overflowX: number;
  /** Painted colours that are not theme tokens, e.g. `color #22c55e ×6 (span)`. */
  offToken: string[];
}

/** What a screen asks to be measured: its main grid (if it has one) and its landmark selectors. */
export interface ScreenSpec {
  /** `null` for a screen with no CSS grid as its primary layout (the series table, the queue list). */
  grid: string | null;
  /** name → selector. A missing selector fails the measurement instead of pinning a hole. */
  boxes: Record<string, string>;
}

const THEME_CSS = path.join(__dirname, '../../apps/web/src/theme.css');

/** `#abc` → `#aabbcc`; `#aabbccdd` → `#aabbcc`; anything else → `null`. */
function normaliseHex(value: string): string | null {
  const match = /^#([0-9a-f]{3,8})$/i.exec(value.trim());
  if (match === null) return null;
  const digits = match[1]?.toLowerCase() ?? '';
  if (digits.length === 3 || digits.length === 4) {
    return `#${[...digits.slice(0, 3)].map((d) => d + d).join('')}`;
  }
  if (digits.length === 6 || digits.length === 8) return `#${digits.slice(0, 6)}`;
  return null;
}

/**
 * Every colour the theme declares, as `#rrggbb`.
 *
 * The file is parsed, never copied: a hand-written list is a second source of truth that drifts the
 * first time somebody changes a token. Custom properties that alias another one (`--ui-bg:
 * var(--bg)`) resolve to the aliased value, and an alpha suffix is dropped — `#aabbccdd` and
 * `rgba(170, 187, 204, 0.5)` are the same colour for this comparison.
 */
export function readThemeColours(css: string = fs.readFileSync(THEME_CSS, 'utf8')): string[] {
  const declarations = new Map<string, string>();
  for (const match of css.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    const name = match[1];
    const value = match[2]?.trim();
    if (name !== undefined && value !== undefined) declarations.set(name, value);
  }

  const colours = new Set<string>();
  for (const value of declarations.values()) {
    const direct = normaliseHex(value);
    if (direct !== null) colours.add(direct);

    const alias = /^var\(\s*--([a-z0-9-]+)\s*\)$/i.exec(value);
    const target = alias?.[1] === undefined ? undefined : declarations.get(alias[1]);
    const resolved = target === undefined ? null : normaliseHex(target);
    if (resolved !== null) colours.add(resolved);
  }
  return [...colours].sort();
}

export const THEME_COLOURS = readThemeColours();

/**
 * Measures one page against one spec and returns a plain-JSON measurement.
 *
 * The function body runs in the browser: it has no access to anything outside its argument.
 */
export async function measure(page: Page, spec: ScreenSpec): Promise<Measurement> {
  return page.evaluate(
    ({ screen, tokens }) => {
      const tokenSet = new Set(tokens);
      const round = (value: number): number => Math.round(value);
      const hex2 = (value: number): string =>
        Math.max(0, Math.min(255, Math.round(value)))
          .toString(16)
          .padStart(2, '0');

      const visible = (element: Element): boolean => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          style.opacity !== '0'
        );
      };

      const boxOf = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return {
          x: round(rect.x),
          y: round(rect.y),
          w: round(rect.width),
          h: round(rect.height),
        };
      };

      /** `rgb()`, `rgba()` and `color(srgb …)` → `#rrggbb`; anything else → `null`. */
      const toHex = (value: string): string | null => {
        const rgb = /^rgba?\(([^)]+)\)$/.exec(value);
        if (rgb !== null) {
          const parts = (rgb[1] ?? '').split(/[\s,/]+/).filter((part) => part !== '');
          const [r, g, b, a] = parts.map(Number);
          if (r === undefined || g === undefined || b === undefined) return null;
          if (a !== undefined && a === 0) return null;
          return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
        }
        const srgb = /^color\(srgb\s+([^)]+)\)$/.exec(value);
        if (srgb !== null) {
          const parts = (srgb[1] ?? '').split(/[\s/]+/).filter((part) => part !== '');
          const [r, g, b, a] = parts.map(Number);
          if (r === undefined || g === undefined || b === undefined) return null;
          if (a !== undefined && a === 0) return null;
          return `#${hex2(r * 255)}${hex2(g * 255)}${hex2(b * 255)}`;
        }
        return null;
      };

      const textNodes = (): Element[] => {
        const found: Element[] = [];
        for (const element of document.querySelectorAll('main *')) {
          if (!visible(element)) continue;
          const hasText = [...element.childNodes].some(
            (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '',
          );
          if (!hasText) continue;
          if (Number.parseFloat(getComputedStyle(element).fontSize) <= 0) continue;
          found.push(element);
        }
        return found;
      };

      const gridOf = (selector: string | null) => {
        if (selector === null) return null;
        const element = document.querySelector(selector);
        if (element === null) throw new Error(`visual: grid selector not found: ${selector}`);
        const style = getComputedStyle(element);
        const tracks = style.gridTemplateColumns;
        return {
          columns: tracks === 'none' ? 0 : tracks.split(/\s+/).filter((t) => t !== '').length,
          gap: round(Number.parseFloat(style.columnGap) || 0),
          width: round(element.getBoundingClientRect().width),
          box: boxOf(element),
        };
      };

      const boxes: Record<string, { x: number; y: number; w: number; h: number }> = {};
      for (const [name, selector] of Object.entries(screen.boxes)) {
        const element = document.querySelector(selector);
        if (element === null)
          throw new Error(`visual: selector for "${name}" not found: ${selector}`);
        boxes[name] = boxOf(element);
      }

      const text = textNodes();
      const sizes: Record<string, number> = {};
      let minFont = Number.POSITIVE_INFINITY;
      const below = { count: 0, sizes };
      const offToken = new Map<string, { prop: string; hex: string; count: number; tag: string }>();

      for (const element of text) {
        const size = Number.parseFloat(getComputedStyle(element).fontSize);
        minFont = Math.min(minFont, size);
        if (size >= 12) continue;
        below.count += 1;
        const key = `${Number(size.toFixed(2))}px`;
        sizes[key] = (sizes[key] ?? 0) + 1;
      }

      for (const element of document.querySelectorAll('main *')) {
        if (!visible(element)) continue;
        const style = getComputedStyle(element);
        const painted = [
          ['color', style.color],
          ['backgroundColor', style.backgroundColor],
          [
            'borderColor',
            Number.parseFloat(style.borderTopWidth) > 0 ? style.borderTopColor : 'transparent',
          ],
        ] as const;
        for (const [prop, value] of painted) {
          const hex = toHex(value);
          if (hex === null || tokenSet.has(hex)) continue;
          const key = `${prop}|${hex}`;
          const entry = offToken.get(key);
          if (entry === undefined) {
            offToken.set(key, {
              prop,
              hex,
              count: 1,
              tag: element.tagName.toLowerCase(),
            });
          } else entry.count += 1;
        }
      }

      return {
        grid: gridOf(screen.grid),
        boxes,
        minFont: Number.isFinite(minFont) ? Number(minFont.toFixed(2)) : 0,
        below12: below,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        offToken: [...offToken.values()]
          .map(({ prop, hex, count, tag }) => `${prop} ${hex} ×${count} (${tag})`)
          .sort(),
      };
    },
    { screen: spec, tokens: THEME_COLOURS },
  );
}
