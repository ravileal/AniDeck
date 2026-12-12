# Splash lockup — vector asset

The TV splash needs a logo that is sharp at 1080p and 4K. Every previous attempt upscaled a
raster (1080p video from the 640×360 GIF, animated WebP, a 1100 px `splash-wordmark.webp`) and
therefore looked soft. This asset is **pure vector below the raster**: the shapes are traced from
the high-resolution artwork, the geometry is measured on the canonical horizontal lockup, and
nothing in the pipeline scales a bitmap up.

## Deliverables

| Path | What it is | Size |
| --- | --- | --- |
| `apps/web/public/brand/splash-lockup.svg` | primary asset, `<img>`-safe, transparent | 1600×900 viewBox (16:9), lockup 992 px wide |
| `apps/web/public/brand/splash-lockup@2x.png` | raster fallback, alpha, rendered from the SVG | 3840×2160 |
| `webos/splash-lockup.svg` | byte-identical copy for the webOS app shell | 1600×900 viewBox |

Canvas is 16:9 with a transparent background and no wording other than the AniDeck lockup, so
whoever consumes it can stretch it to `100vw/100vh` (`object-fit: contain`) over any dark
background. The lockup fills 62 % of the canvas width; dead space around it is intentional and
lets the entry animation scale/move it without clipping.

## Where each shape comes from

| Source | Native size | Used for |
| --- | --- | --- |
| `design/source/01.jpg` | 1568² (mark trimmed to 720×662) | D body, zigzag cut, play triangle |
| `design/source/02.jpg` | 1568² (wordmark trimmed to 892×178) | `Ani` and `eck` letterforms |
| `design/source/03.jpg` | 1568² | not used — its wordmark is a heavier cut than the horizontal lockup |
| `design/source/04.jpg` | 640×360 | geometry only: letter centres, cap height 82, x-height 60, baseline 108, D at 117×134 |
| `design/source/splash.gif` | 30 × 640×360 | not used — it is the low-resolution thing being replaced |

`04.jpg` is the correct horizontal lockup but too small to trace. `02.jpg` carries the same
letterforms at 892 px wide, and `01.jpg` the same mark at 720 px, so the small source supplies the
meter and the large sources supply the outlines.

## Technique

1. **Binarise and trace.** `trace-artwork.js` turns each high-resolution source into a binary
   mask (colour on black) and runs `potrace` per connected component, so every glyph and every
   shape of the mark becomes an independent bezier outline. Holes are preserved.
2. **Measure the lockup.** Connected components on `04.jpg` give each letter's box and centre.
   Scaling `02.jpg`'s letterforms by its x-height (126 px) to the lockup's x-height (60) puts the
   cap height at 82, which is exactly what `04.jpg` measures — the two sources agree.
3. **Rebuild the D's colour field.** The mark's colours are not linear: they rotate around the
   bowl (pink upper-left, orange upper-right, magenta right, purple bottom-right, crimson
   lower-left). `build-lockup.js` samples `01.jpg` along the outer ring every 15°, draws the field
   as a 96-step wedge fan, softens it with a small `feGaussianBlur` and clips it to the D outline.
   SVG 1.1 has no conic gradient, and a linear or radial fill visibly misses the original.
   `Ani` and `eck` keep straight two-point gradients sampled from `02.jpg`.
4. **Compose.** Letter centres and baseline from step 2, D at `04.jpg`'s size and position, whole
   lockup scaled to 992 px and centred on a 1600×900 canvas.

## Regenerating

```bash
node design/splash/tools/build-lockup.js apps/web/public/brand/splash-lockup.svg
cp apps/web/public/brand/splash-lockup.svg webos/splash-lockup.svg
rsvg-convert -w 3840 -h 2160 apps/web/public/brand/splash-lockup.svg \
  -o apps/web/public/brand/splash-lockup@2x.png
```

`build-lockup.js` needs only Node and the committed path data in `tools/paths/`. Re-tracing the
sources (only needed if the source artwork changes) additionally needs `jimp` and `potrace`, and
starts by trimming the artwork to its ink box so the traced coordinates are the ones the build
script expects:

```bash
magick design/source/01.jpg -fuzz 8% -trim +repage /tmp/mark-01.png
magick design/source/02.jpg -crop 1568x400+0+1100 +repage -fuzz 8% -trim +repage /tmp/wordmark-02.png

node design/splash/tools/trace-artwork.js /tmp/mark-01.png design/splash/tools/paths/mark-01.json --min-area 100
node design/splash/tools/trace-artwork.js /tmp/wordmark-02.png design/splash/tools/paths/wordmark-02.json --min-area 100
```

## Evidence

| File | What it shows |
| --- | --- |
| `evidence/lockup-1920x1080.png` | the asset at 1920×1080 over `#07070b` |
| `evidence/chromium-svg-1920x1080.png` | the same, rendered by Chromium as an `<img>` (filter + clip) |
| `evidence/lockup-edge-1to1.png` | unscaled 1:1 crop of the wordmark and D edges, no aliasing |
| `evidence/lockup-4k-downscaled-1920x1080.png` | 3840×2160 render downscaled to 1920×1080 |
| `evidence/compare-04-source-vs-vector.png` | `04.jpg` upscaled to 992 px (top, the old look) against the vector at the same size (bottom) |

## Preview on the TV (or on the desktop)

`design/splash/preview.html` is a static page: the real asset, the choreography from `tv.css`
copied verbatim (snapshot of `96921fe`), no build and no framework. Serve the repository root and
open it from the TV browser:

```bash
cd "$(git rev-parse --show-toplevel)"   # run from the repository root, whatever the checkout path
python3 -m http.server 8080 --bind 0.0.0.0
hostname -I | awk '{print $1}'   # the address to type on the TV: http://<that-ip>:8080
```

Open `http://<that-ip>:8080/design/splash/preview.html` on the TV. The server must run from the
repository root because the page loads the asset by its real path
(`../../apps/web/public/brand/splash-lockup.svg`); if the TV cannot reach the host, check that both
are on the same network and that port 8080 is not blocked by the host firewall.

| Key | Does |
| --- | --- |
| `R` or click | replay the entry |
| `L` | loop on/off (off freezes on the last frame, which is what the splash looks like while it waits) |
| `B` | background: the real `tv.css` radial gradient, or flat `#07070b` |
| `F` | fullscreen |

Timeline it reproduces: container in 260 ms → lockup enter 900 ms → shine sweep 500–2900 ms →
instant unmount at 3000 ms (`SPLASH_MIN_MS`), replay after a 900 ms gap. The shine is masked with
`mask-image: url(.../splash-lockup.svg)`, i.e. the same vector as the logo; that CSS mask does work
in Chromium, which is `evidence/preview-css-mask-proof.png` (the sweep painted solid white so the
mask edges are visible).

| File | What it shows |
| --- | --- |
| `evidence/preview-shine-1500ms.png` | the sweep crossing the wordmark at 1.5 s, mid-animation |
| `evidence/preview-css-mask-proof.png` | the CSS mask following the glyphs exactly (solid white sweep) |

## Known limits

- The three "page" blades of the standalone mark are **not** in the lockup, because the canonical
  horizontal lockup (`04.jpg`) does not have them. Re-adding them is a matter of emitting
  `tools/paths/mark-01.json` components `69,53,56,561` and `0,110,98,498` with their traced
  gradients.
- `01.jpg`'s smooth 3D shading (a slight highlight on the left stem) is approximated by the conic
  reconstruction; it is not a per-pixel match of the artwork.
