// Trace colour artwork into bezier outlines, one group per connected component.
//
//   node trace-artwork.js <src.png> <out.json> [--min-area 100] [--threshold 0.25]
//
// Writes { src, width, height, comps: [{ area, bbox, ds, gradient, mean }] } where `ds` holds the
// potrace outline(s) in source pixels and `gradient` is a least-squares 2-stop fit of the
// component's colour field (a starting point, not a final answer — see build-lockup.js).
// Needs the `jimp` and `potrace` packages.
const Jimp = require('jimp');
const Potrace = require('potrace');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { PNG } = require('pngjs');

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
}

const src = process.argv[2];
const out = process.argv[3];
const minArea = Number(arg('--min-area', 80));
const threshold = Number(arg('--threshold', 0.25));

// --- read via pngjs by first converting with Jimp ---
async function readPixels(file) {
  const img = await Jimp.read(file);
  const { width, height, data } = img.bitmap;
  return { width, height, data };
}

function makeMask({ width, height, data }) {
  // colored = luminance above threshold (art on black)
  const mask = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    const r = data[p],
      g = data[p + 1],
      b = data[p + 2];
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const sat = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
    mask[i] = lum > threshold || sat > 0.5 ? 1 : 0;
  }
  return mask;
}

function components(mask, width, height, minArea) {
  const label = new Int32Array(width * height).fill(-1);
  const comps = [];
  const stack = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start] !== -1) continue;
    const id = comps.length;
    const px = [];
    let x0 = width,
      y0 = height,
      x1 = -1,
      y1 = -1;
    stack.length = 0;
    stack.push(start);
    label[start] = id;
    while (stack.length) {
      const i = stack.pop();
      px.push(i);
      const x = i % width,
        y = (i / width) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const nb = [i - 1, i + 1, i - width, i + width];
      for (const j of nb) {
        if (j < 0 || j >= mask.length) continue;
        if (Math.abs((j % width) - x) > 1) continue; // row wrap guard
        if (mask[j] && label[j] === -1) {
          label[j] = id;
          stack.push(j);
        }
      }
    }
    if (px.length >= minArea)
      comps.push({ id, px, area: px.length, bbox: [x0, y0, x1 - x0 + 1, y1 - y0 + 1] });
  }
  return comps;
}

function writeMask(comp, width, height, mask, file) {
  const png = new PNG({ width, height });
  const set = new Set(comp.px);
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    const on = set.has(i);
    png.data[p] = on ? 0 : 255;
    png.data[p + 1] = on ? 0 : 255;
    png.data[p + 2] = on ? 0 : 255;
    png.data[p + 3] = 255;
  }
  fs.writeFileSync(file, PNG.sync.write(png));
}

function traceFile(file) {
  return new Promise((resolve, reject) => {
    Potrace.trace(
      file,
      {
        threshold: 128,
        turdSize: 1,
        alphaMax: 1,
        optCurve: true,
        optTolerance: 0.2,
        color: '#ffffff',
        background: 'transparent',
      },
      (err, svg) => {
        if (err) return reject(err);
        const m = svg.match(/<path[^>]*d="([^"]+)"/g) || [];
        const ds = m.map((s) => s.match(/d="([^"]+)"/)[1]);
        const vb = (svg.match(/viewBox="([^"]+)"/) || [])[1];
        resolve({ ds, viewBox: vb });
      },
    );
  });
}

// least squares plane fit c = a0 + a1*x + a2*y
function fitPlane(samples) {
  // normal equations for [1,x,y]
  let S = 0,
    Sx = 0,
    Sy = 0,
    Sxx = 0,
    Sxy = 0,
    Syy = 0;
  for (const { x, y } of samples) {
    S += 1;
    Sx += x;
    Sy += y;
    Sxx += x * x;
    Sxy += x * y;
    Syy += y * y;
  }
  const A = [
    [S, Sx, Sy],
    [Sx, Sxx, Sxy],
    [Sy, Sxy, Syy],
  ];
  const rhs = [0, 0, 0];
  for (const { x, y, c } of samples) {
    rhs[0] += c;
    rhs[1] += c * x;
    rhs[2] += c * y;
  }
  // solve 3x3
  const inv = invert3(A);
  if (!inv) return null;
  const coef = [0, 1, 2].map((r) => inv[r][0] * rhs[0] + inv[r][1] * rhs[1] + inv[r][2] * rhs[2]);
  return coef; // [a0,a1,a2]
}

function invert3(m) {
  const [a, b, c] = m[0],
    [d, e, f] = m[1],
    [g, h, i] = m[2];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-9) return null;
  return [
    [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
}

function hex(rgb) {
  return (
    '#' +
    rgb
      .map((v) =>
        Math.max(0, Math.min(255, Math.round(v)))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

async function main() {
  const img = await readPixels(src);
  const { width, height, data } = img;
  const mask = makeMask(img);
  const comps = components(mask, width, height, minArea);
  comps.sort((a, b) => b.area - a.area);
  const outDir = path.join(os.tmpdir(), 'anideck-trace');
  fs.mkdirSync(outDir, { recursive: true });

  const result = { src: path.basename(src), width, height, comps: [] };
  let idx = 0;
  for (const comp of comps) {
    const maskFile = path.join(outDir, `mask-${idx}.png`);
    writeMask(comp, width, height, mask, maskFile);
    const { ds, viewBox } = await traceFile(maskFile);
    // gradient fit: sample every 3rd pixel
    const samples = [];
    for (let k = 0; k < comp.px.length; k += 3) {
      const i = comp.px[k];
      const x = i % width,
        y = (i / width) | 0;
      const p = i * 4;
      samples.push({ x, y, c: [data[p], data[p + 1], data[p + 2]] });
    }
    // fit per channel
    const planes = [0, 1, 2].map((ch) =>
      fitPlane(samples.map(({ x, y, c }) => ({ x, y, c: c[ch] }))),
    );
    // find gradient direction from channel planes
    let gx = 0,
      gy = 0;
    for (const pl of planes) {
      if (pl) {
        gx += pl[1];
        gy += pl[2];
      }
    }
    const [x0, y0, w, h] = comp.bbox;
    const colorAt = (cx, cy) => planes.map((pl) => (pl ? pl[0] + pl[1] * cx + pl[2] * cy : 0));
    // gradient endpoints: the two bbox corners that are extreme along the fit direction
    const len = Math.hypot(gx, gy) || 1;
    const ux = gx / len,
      uy = gy / len;
    const corners = [
      [x0, y0],
      [x0 + w, y0],
      [x0, y0 + h],
      [x0 + w, y0 + h],
    ];
    let cA = corners[0],
      cB = corners[0],
      bestA = Infinity,
      bestB = -Infinity;
    for (const c of corners) {
      const p = c[0] * ux + c[1] * uy;
      if (p < bestA) {
        bestA = p;
        cA = c;
      }
      if (p > bestB) {
        bestB = p;
        cB = c;
      }
    }
    const colA = hex(colorAt(cA[0], cA[1]));
    const colB = hex(colorAt(cB[0], cB[1]));
    result.comps.push({
      area: comp.area,
      bbox: comp.bbox,
      ds,
      gradient: { x1: cA[0], y1: cA[1], x2: cB[0], y2: cB[1], from: colA, to: colB },
      mean: hex([0, 1, 2].map((k) => samples.reduce((s, q) => s + q.c[k], 0) / samples.length)),
    });
    idx++;
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(`components: ${result.comps.length}`);
  for (const c of result.comps)
    console.log(
      ` area=${c.area} bbox=${c.bbox.join(',')} grad=${c.gradient.from}->${c.gradient.to}`,
    );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
