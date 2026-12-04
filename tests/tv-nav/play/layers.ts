import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { Box } from '../graph';

/**
 * What `/tv/play`'s way out is worth as *paint*, not as a node.
 *
 * The arrow-key contract proves where the ring goes; it says nothing about whether the stop can be
 * seen. This screen's way out is the one stop painted by the route instead of the library, over a
 * player whose stage is `position: fixed; z-index: 40` — the exact shape of a button that exists,
 * takes focus, and is nevertheless invisible because something else paints on top of it.
 *
 * So the ruler here is the compositor's: `elementFromPoint` at the button's centre (who wins the
 * pixel), and the pixels themselves (`screenshot` + a canvas read) — the accent ring `:focus-visible`
 * declares, and the mean luma of the pill. Both are read from a real screenshot of the 1920×1080
 * page, which is the only place a stacking order can be observed.
 */

/** The route's way out, by the id `TvPlayExit` paints and the ring policy targets. */
export const EXIT_ID = 'tv-play-exit';

/** The accent the theme declares (`--accent: #00c9a7`), as the ring paints it. */
const FALLBACK_ACCENT: [number, number, number] = [0, 201, 167];

/** A clip that covers the button plus the ring painted outside it (`outline-offset: 3px` + 3px). */
export function ringClip(box: Box): { x: number; y: number; width: number; height: number } {
  const pad = 12;
  return {
    x: Math.round(box.x - pad),
    y: Math.round(box.y - pad),
    width: Math.round(box.width + pad * 2),
    height: Math.round(box.height + pad * 2),
  };
}

export interface ExitLayer {
  /** The button's box as painted, in CSS pixels. */
  box: Box | null;
  /** `true` when the button is mounted and has a non-zero box. */
  painted: boolean;
  /** `z-index` the route's stylesheet resolved, and the stacking context it lands in. */
  zIndex: string;
  /** The nearest ancestor that establishes a stacking context, and what did it. */
  context: { selector: string; reason: string } | null;
  /** `elementFromPoint` at the centre of the box: who actually owns that pixel. */
  at: {
    id: string;
    tag: string;
    className: string;
    /** `true` when the hit is the button or one of its descendants. */
    isExit: boolean;
  } | null;
  /** The ring the stylesheet declares, so a `none` cannot pass as "no pixels to show". */
  outline: { style: string; width: string; color: string; offset: string };
  /** Painted opacity/visibility of the button itself (the HUD's state must not reach it). */
  opacity: string;
  visibility: string;
}

/** Reads the button's box, its stacking context, the hit test at its centre and its ring. */
export async function readExitLayer(page: Page): Promise<ExitLayer> {
  return page.evaluate((id) => {
    const button = document.querySelector<HTMLElement>(`#${id}`);
    const describe = (element: Element | null): string => {
      if (element === null) return 'nothing';
      const tag = element.tagName.toLowerCase();
      return element.id === '' ? tag : `${tag}#${element.id}`;
    };
    if (button === null) {
      return {
        box: null,
        painted: false,
        zIndex: '',
        context: null,
        at: null,
        outline: { style: 'none', width: '0px', color: '', offset: '0px' },
        opacity: '',
        visibility: '',
      };
    }
    const rect = button.getBoundingClientRect();
    const style = getComputedStyle(button);

    // Which ancestor makes a stacking context, and why. Every property below is one of the
    // triggers in CSS 2.1 appendix E / css-position-3; naming the trigger is what turns "it is
    // behind the player" into a rule that can be fixed and re-checked.
    const triggers: Array<[string, (s: CSSStyleDeclaration) => boolean]> = [
      ['position + z-index', (s) => s.position !== 'static' && s.zIndex !== 'auto'],
      ['isolation', (s) => s.isolation === 'isolate'],
      ['transform', (s) => s.transform !== 'none'],
      ['filter', (s) => s.filter !== 'none'],
      ['backdrop-filter', (s) => s.backdropFilter !== 'none'],
      ['perspective', (s) => s.perspective !== 'none'],
      ['contain: paint/layout', (s) => /paint|layout|strict|content/.test(s.contain)],
      ['opacity < 1', (s) => Number(s.opacity) < 1],
      ['will-change', (s) => s.willChange !== 'auto'],
      ['mix-blend-mode', (s) => s.mixBlendMode !== 'normal'],
    ];
    let context: { selector: string; reason: string } | null = null;
    for (let cursor = button.parentElement; cursor !== null; cursor = cursor.parentElement) {
      const own = getComputedStyle(cursor);
      const hit = triggers.find(([, test]) => test(own));
      if (hit !== undefined) {
        context = { selector: describe(cursor), reason: hit[0] };
        break;
      }
    }

    const centre = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const hit = document.elementFromPoint(centre.x, centre.y);
    const at =
      hit === null
        ? null
        : {
            id: hit.id,
            tag: hit.tagName.toLowerCase(),
            className: typeof hit.className === 'string' ? hit.className : '',
            isExit: hit === button || button.contains(hit),
          };

    return {
      box: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      painted: rect.width > 0 && rect.height > 0,
      zIndex: style.zIndex,
      context,
      at,
      outline: {
        style: style.outlineStyle,
        width: style.outlineWidth,
        color: style.outlineColor,
        offset: style.outlineOffset,
      },
      opacity: style.opacity,
      visibility: style.visibility,
    };
  }, EXIT_ID);
}

export interface Paint {
  /** Pixels within `tolerance` of the accent colour, inside the clip. */
  accent: number;
  /** Mean luma (0–255) of the clip: what the pill looks like next to a black stage. */
  luma: number;
  /** The clip really captured, in device pixels (the TV suite runs at dsf 1). */
  size: { width: number; height: number };
  /** Where the capture went, when the caller asked for a file. */
  file: string | null;
}

/**
 * Counts the accent pixels a clip really contains.
 *
 * The PNG is decoded by the browser itself (`createImageBitmap` on the screenshot's data URL), so
 * the count is of the compositor's own output and the suite needs no image dependency. `clip` is
 * in CSS pixels; at `deviceScaleFactor: 1` that is one image pixel per CSS pixel.
 */
export async function paintOf(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
  options: { file?: string; tolerance?: number } = {},
): Promise<Paint> {
  const shot = await page.screenshot({ clip });
  const file = options.file ?? null;
  if (file !== null) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, shot);
  }

  const accent = await page.evaluate(() => {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const probe = document.createElement('span');
    probe.style.color = value === '' ? '#4ea1ff' : value;
    document.body.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    const match = /(\d+),\s*(\d+),\s*(\d+)/.exec(resolved);
    return match === null ? [0, 201, 167] : [Number(match[1]), Number(match[2]), Number(match[3])];
  });

  const counted = await page.evaluate(
    async ({ dataUrl, target, tolerance }) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      if (context === null) throw new Error('no 2d context to read the screenshot');
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      let accentPixels = 0;
      let luma = 0;
      const total = data.length / 4;
      for (let index = 0; index < data.length; index += 4) {
        const r = data[index]!;
        const g = data[index + 1]!;
        const b = data[index + 2]!;
        luma += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const distance = Math.sqrt(
          (r - target[0]!) ** 2 + (g - target[1]!) ** 2 + (b - target[2]!) ** 2,
        );
        if (distance <= tolerance) accentPixels += 1;
      }
      return {
        accent: accentPixels,
        luma: total === 0 ? 0 : Math.round((luma / total) * 10) / 10,
        size: { width: image.width, height: image.height },
      };
    },
    {
      dataUrl: `data:image/png;base64,${shot.toString('base64')}`,
      target: accent.length === 3 ? accent : FALLBACK_ACCENT,
      tolerance: options.tolerance ?? 60,
    },
  );

  return { ...counted, file };
}

/** Where the suite writes its screenshots: under `test-results/`, which no commit carries. */
export const SHOT_DIR = path.resolve(__dirname, '../../../test-results/tv-exit');
