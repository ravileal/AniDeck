#!/usr/bin/env node
/**
 * Rebuilds the AniDeck splash lockup as pure vector.
 *
 *   node design/splash/tools/build-lockup.js [out.svg]
 *
 * Inputs (all committed, produced by trace-artwork.js):
 *   design/splash/tools/paths/mark-01.json     glyph outlines of the mark, traced from design/source/01.jpg
 *   design/splash/tools/paths/wordmark-02.json  "AniDeck" outlines, traced from design/source/02.jpg
 *
 * Geometry (letter centres, baseline, D size) is measured on design/source/04.jpg,
 * the canonical horizontal lockup. Nothing is upscaled: every pixel of the output is
 * evaluated from these vector paths.
 *
 * Output canvas is 1600x900 (16:9) with a transparent background; the lockup occupies
 * 992 px (62%) of the width, centred.
 */
const fs = require('fs');
const path = require('path');

const PATHS = path.join(__dirname, 'paths');
const mark = JSON.parse(fs.readFileSync(path.join(PATHS, 'mark-01.json'), 'utf8'));
const word = JSON.parse(fs.readFileSync(path.join(PATHS, 'wordmark-02.json'), 'utf8'));

const pick = (trace, x, y, w, h) => {
  const c = trace.comps.find(
    (c) => c.bbox[0] === x && c.bbox[1] === y && c.bbox[2] === w && c.bbox[3] === h,
  );
  if (!c) throw new Error(`traced component ${x},${y} ${w}x${h} not found`);
  return c;
};

/* --- shapes ------------------------------------------------------------------------ */
const dMain = pick(mark, 149, 1, 570, 660); // D body above the zigzag cut
const dLower = pick(mark, 149, 336, 152, 325); // D body below the zigzag cut (same fill)
const dPlay = pick(mark, 319, 211, 203, 239); // play triangle inside the counter
const gA = pick(word, 0, 7, 156, 167);
const gN = pick(word, 168, 48, 112, 126);
const gI = pick(word, 303, 52, 33, 122);
const gIdot = pick(word, 300, 0, 38, 38);
const gE = pick(word, 515, 49, 119, 127);
const gC = pick(word, 646, 49, 116, 127);
const gK = pick(word, 778, 5, 113, 169);

/* --- 04.jpg layout, in 04 pixels: cap 82, x-height 60, baseline 108 ---------------- */
const BASELINE = 108;
const SRC_BASELINE = 174; // in 02.jpg units
const XHEIGHT = 60;
const sAni = XHEIGHT / 126;
const sEck = XHEIGHT / 127;
const sMark = 134 / 660;
const MARK_CX = 260.5;
const MARK_CY = 68;

const glyph = (c, cx, s, fill) => {
  const [x, , w] = c.bbox;
  const tx = cx - (x + w / 2) * s;
  const ty = BASELINE - SRC_BASELINE * s;
  return `<path d="${c.ds.join(' ')}" fill="${fill}" transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${s.toFixed(6)})"/>`;
};

const markTx = MARK_CX - (149 + 570 / 2) * sMark;
const markTy = MARK_CY - (1 + 660 / 2) * sMark;
const markT = `translate(${markTx.toFixed(3)} ${markTy.toFixed(3)}) scale(${sMark.toFixed(6)})`;

/* --- the mark's colour field is angular around the bowl, so it is rebuilt as a
       conic gradient: a fan of thin wedges (Sampled every 15 deg on 01.jpg),
       softened with a small blur and clipped to the D outline. SVG 1.1 has no
       conic gradients and a linear/radial fill cannot reproduce this field. ------ */
const CX = 455,
  CY = 330,
  R = 620,
  STEPS = 96;
const STOPS = [
  [0, [225, 68, 111]],
  [15, [213, 58, 136]],
  [30, [197, 49, 159]],
  [45, [179, 41, 178]],
  [60, [173, 42, 184]],
  [75, [180, 40, 173]],
  [90, [198, 37, 153]],
  [105, [219, 33, 134]],
  [120, [253, 40, 94]],
  [135, [254, 41, 87]],
  [150, [254, 48, 76]],
  [180, [254, 57, 74]],
  [210, [255, 40, 92]],
  [225, [255, 33, 94]],
  [240, [254, 35, 91]],
  [255, [255, 60, 76]],
  [270, [255, 80, 51]],
  [285, [254, 93, 38]],
  [300, [254, 102, 29]],
  [315, [255, 105, 44]],
  [330, [248, 93, 65]],
  [345, [239, 85, 85]],
  [360, [225, 68, 111]],
];
const colorAt = (deg) => {
  const d = ((deg % 360) + 360) % 360;
  for (let i = 0; i < STOPS.length - 1; i++) {
    const [a0, c0] = STOPS[i],
      [a1, c1] = STOPS[i + 1];
    if (d >= a0 && d <= a1) {
      const t = (d - a0) / (a1 - a0);
      return c0.map((v, k) => Math.round(v + (c1[k] - v) * t));
    }
  }
  return STOPS[0][1];
};
const pt = (deg) => {
  const r = (deg * Math.PI) / 180;
  return `${(CX + R * Math.cos(r)).toFixed(1)} ${(CY + R * Math.sin(r)).toFixed(1)}`;
};
const wedges = [];
for (let i = 0; i < STEPS; i++) {
  const a0 = (i * 360) / STEPS - 0.35; // ±0.35 deg overlap kills hairline seams
  const a1 = ((i + 1) * 360) / STEPS + 0.35;
  const c = colorAt(((i + 0.5) * 360) / STEPS);
  const hex = c.map((v) => v.toString(16).padStart(2, '0')).join('');
  wedges.push(`<path d="M${CX} ${CY}L${pt(a0)}L${pt(a1)}Z" fill="#${hex}"/>`);
}

/* --- canvas ------------------------------------------------------------------------ */
const CW = 1600,
  CH = 900;
const LOCKUP_W = 516,
  LOCKUP_H = 136;
const SCALE = 992 / LOCKUP_W;
const offX = (CW - LOCKUP_W * SCALE) / 2;
const offY = (CH - LOCKUP_H * SCALE) / 2;
const dCombined = `${dMain.ds.join(' ')} ${dLower.ds.join(' ')}`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CW} ${CH}" width="${CW}" height="${CH}" role="img" aria-label="AniDeck">
  <title>AniDeck</title>
  <defs>
    <linearGradient id="aniGrad" gradientUnits="userSpaceOnUse" x1="0" y1="120" x2="336" y2="120">
      <stop offset="0" stop-color="#12d3ff"/>
      <stop offset="0.45" stop-color="#04b6fb"/>
      <stop offset="1" stop-color="#0197fd"/>
    </linearGradient>
    <linearGradient id="eckGrad" gradientUnits="userSpaceOnUse" x1="515" y1="200" x2="891" y2="200">
      <stop offset="0" stop-color="#ff2461"/>
      <stop offset="0.45" stop-color="#fc3d55"/>
      <stop offset="0.8" stop-color="#fd5440"/>
      <stop offset="1" stop-color="#fe6136"/>
    </linearGradient>
    <linearGradient id="dPlay" gradientUnits="userSpaceOnUse" x1="332" y1="216" x2="470" y2="420">
      <stop offset="0" stop-color="#ff7a17"/>
      <stop offset="0.45" stop-color="#fe4a33"/>
      <stop offset="1" stop-color="#ff2b5e"/>
    </linearGradient>
    <filter id="dSoften" x="-10%" y="-10%" width="120%" height="120%">
      <feGaussianBlur stdDeviation="9" edgeMode="duplicate"/>
    </filter>
    <clipPath id="dClip"><path d="${dCombined}"/></clipPath>
  </defs>
  <g transform="translate(${offX.toFixed(3)} ${offY.toFixed(3)}) scale(${SCALE.toFixed(6)})">
    <g id="mark" transform="${markT}">
      <g id="mark-d" clip-path="url(#dClip)">
        <g filter="url(#dSoften)">${wedges.join('')}</g>
      </g>
      <path id="mark-play" d="${dPlay.ds.join(' ')}" fill="url(#dPlay)"/>
    </g>
    <g id="wordmark-ani">
      ${glyph(gA, 40.5, sAni, 'url(#aniGrad)')}
      ${glyph(gN, 113.5, sAni, 'url(#aniGrad)')}
      ${glyph(gI, 160.5, sAni, 'url(#aniGrad)')}
      ${glyph(gIdot, 160.4, sAni, 'url(#aniGrad)')}
    </g>
    <g id="wordmark-eck">
      ${glyph(gE, 366, sEck, 'url(#eckGrad)')}
      ${glyph(gC, 427.5, sEck, 'url(#eckGrad)')}
      ${glyph(gK, 487.5, sEck, 'url(#eckGrad)')}
    </g>
  </g>
</svg>
`;

const out = process.argv[2] || path.join(__dirname, 'lockup.svg');
fs.writeFileSync(out, svg);
console.log(`wrote ${out} (${(svg.length / 1024).toFixed(1)} kB)`);
