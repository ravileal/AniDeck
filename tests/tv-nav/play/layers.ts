import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { Box } from '../graph';

/**
 * What the top of `/tv/play` is worth as paint, now that the way out is the remote's Voltar.
 *
 * The corner used to hold a route-painted button (`#tv-play-exit`) that was also a ring stop. Its
 * history is the reason this file exists rather than a plain `querySelector` assertion: the button
 * had a box, took focus and answered `Enter` while the player's stage (`position: fixed;
 * z-index: 40`) painted over it, so "the node exists" said nothing about what the viewer saw.
 * Removing it is only honest if the corner is *empty*: no node carries the old id, no painted
 * button sits in the HUD's band, and the pixel the old pill owned belongs to the player's own
 * chrome. All three are read from the real 1920×1080 page — the DOM and the compositor — never
 * from `offsetParent`, which reports `null` for every fixed-position stop and would therefore
 * "prove" the absence of a control that is still there and still focusable.
 */

/** The id the removed way-out button painted. Nothing may carry it now. */
export const EXIT_ID = 'tv-play-exit';

/** The patch the old pill occupied: `top: 28px; right: 32px`, ~108×50 plus its dark bed. */
export const CORNER = { x: 1748, y: 8, width: 172, height: 92 };

/** The HUD band the corner sits in: the top 140 px of the page, at the TV's 1920×1080. */
export const HUD_BAND = { x: 0, y: 0, width: 1920, height: 140 };

/** Where the old pill's centre was — the pixel the compositor still has to answer for. */
export const CORNER_CENTRE = { x: 1834, y: 58 };

export interface TopCorner {
  /** Elements carrying the removed id, anywhere in the document. */
  exits: number;
  /** Every painted `<button>` whose box reaches into the HUD band. */
  buttons: Array<{ id: string; label: string; box: Box }>;
  /** `elementFromPoint` at the old pill's centre: who owns that pixel now. */
  hit: {
    tag: string;
    id: string;
    className: string;
    /** `true` when the hit is inside the player library's own subtree. */
    inPlayer: boolean;
    /** `true` when the hit is a control (button, link, or anything focusable). */
    isControl: boolean;
  } | null;
  /** The focused stop at this instant, for the caller's own bookkeeping. */
  active: string | null;
}

/** Reads the corner the way the viewer sees it: no node, no painted button, the player owns it. */
export async function readTopCorner(page: Page): Promise<TopCorner> {
  return page.evaluate(
    ({
      id,
      band,
      centre,
    }: {
      id: string;
      band: { x: number; y: number; width: number; height: number };
      centre: { x: number; y: number };
    }) => {
      const exits = document.querySelectorAll(`[id="${id}"]`).length;

      const buttons: Array<{ id: string; label: string; box: Box }> = [];
      for (const element of document.querySelectorAll<HTMLElement>('button')) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        if (box.bottom < band.y || box.top > band.y + band.height) continue;
        buttons.push({
          id: element.id,
          label: (element.getAttribute('aria-label') ?? element.textContent ?? '').trim(),
          box: {
            x: Math.round(box.x),
            y: Math.round(box.y),
            width: Math.round(box.width),
            height: Math.round(box.height),
          },
        });
      }

      const hit = document.elementFromPoint(centre.x, centre.y);
      const control =
        hit !== null &&
        (hit.closest('button, a, [tabindex]') !== null ||
          hit.tagName === 'BUTTON' ||
          hit.tagName === 'A');

      const active = document.activeElement;
      return {
        exits,
        buttons,
        hit:
          hit === null
            ? null
            : {
                tag: hit.tagName.toLowerCase(),
                id: hit.id,
                className: typeof hit.className === 'string' ? hit.className : '',
                inPlayer: hit.closest('.lp-root, .pl') !== null,
                isControl: control,
              },
        active: active instanceof HTMLElement && active.id !== '' ? active.id : null,
      };
    },
    { id: EXIT_ID, band: HUD_BAND, centre: CORNER_CENTRE },
  );
}

export interface Paint {
  /** Pixels within `tolerance` of the accent colour, inside the clip. */
  accent: number;
  /** Mean luma (0–255) of the clip: what the HUD looks like next to a black stage. */
  luma: number;
  /** The clip really captured, in device pixels (the TV suite runs at dsf 1). */
  size: { width: number; height: number };
  /** Where the capture went, when the caller asked for a file. */
  file: string | null;
}

/**
 * Captures a clip and counts the accent pixels it really contains.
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
      target: accent.length === 3 ? accent : [0, 201, 167],
      tolerance: options.tolerance ?? 60,
    },
  );

  return { ...counted, file };
}

/** Where the suite writes its screenshots: under `test-results/`, which no commit carries. */
export const SHOT_DIR = path.resolve(__dirname, '../../../test-results/tv-exit');
