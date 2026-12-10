#!/usr/bin/env bash
# Build the versioned FigCraft document and its print for the anime-tracker design system.
#
# The Flatpak cannot see /tmp or the worktree, so the CLI works inside a staging root under
# $HOME/Documents/ArtCraft; only the finished artefacts are copied back. Both inputs are
# consumed, never redefined here: the 6 canonical + 68 extended token names/values come from
# design-tokens.json and the 32 primitive names from the verified inventory.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STAGE="${HOME:?}/Documents/ArtCraft/design-system"
TOKENS="$ROOT/apps/web/src/design-system/design-tokens.json"
INVENTORY="$ROOT/docs/design-system/inventory.md"
DOC="$ROOT/docs/design-system/design-system.figcraft"
PNG="$ROOT/docs/design-system/design-system.png"

# A shell function keeps the real invocation visible as `figcraft-cli run` / `figcraft-cli render`
# while the binary itself is only reachable through Flatpak.
figcraft-cli() {
  flatpak run --command=figcraft-cli ai.storyteller.figcraft "$@" \
    --automation-read-root "$STAGE" --automation-write-root "$STAGE"
}

for input in "$TOKENS" "$INVENTORY"; do
  if [ ! -s "$input" ]; then
    echo "build-figcraft.sh: input ausente ou vazio: $input" >&2
    exit 1
  fi
done
mkdir -p "$STAGE"
rm -f "$STAGE/script.json" "$STAGE/design-system.figcraft" "$STAGE/design-system.png"

TOKENS_JSON="$TOKENS" INVENTORY_MD="$INVENTORY" SCRIPT_OUT="$STAGE/script.json" \
  node --input-type=module - <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';

const data = JSON.parse(readFileSync(process.env.TOKENS_JSON, 'utf8'));
const tokens = data.tokens;
if (!Array.isArray(tokens) || tokens.length !== 6) {
  throw new Error(`expected 6 canonical tokens, got ${tokens?.length ?? 'none'}`);
}
const byName = new Map(tokens.map((token) => [token.name, token.value]));
for (const { name, value } of tokens) {
  if (!/^#[0-9a-fA-F]{6}$/.test(value ?? '')) {
    throw new Error(`invalid or missing canonical token ${name} in design-tokens.json`);
  }
}

// The extended palette is the second half of the 74-token contract. Names and values are consumed
// verbatim; check-tokens.mjs is the authority that keeps them in sync with theme.css.
const palette = data.extendedPalette;
if (!Array.isArray(palette) || palette.length !== 68) {
  throw new Error(`expected 68 extended tokens, got ${palette?.length ?? 'none'}`);
}
const paletteNames = new Set();
for (const entry of palette) {
  if (
    !entry ||
    typeof entry.name !== 'string' ||
    !/^--tv-[a-z0-9-]+$/.test(entry.name) ||
    typeof entry.value !== 'string' ||
    entry.value.trim() === ''
  ) {
    throw new Error(`invalid extended token entry: ${JSON.stringify(entry)}`);
  }
  if (paletteNames.has(entry.name)) throw new Error(`duplicate extended token ${entry.name}`);
  paletteNames.add(entry.name);
}

// The inventory is the only source of primitive names; the count is pinned at 32.
const inventory = readFileSync(process.env.INVENTORY_MD, 'utf8');
const section = inventory.split(/^### Primitivas medidas \(32\)\s*$/m)[1];
if (!section) throw new Error('inventory.md: missing "Primitivas medidas (32)" section');
const body = section.split(/^Variações/m)[0];
const primitives = [...body.matchAll(/`([A-Z][A-Za-z0-9]*)`/g)].map((match) => match[1]);
if (new Set(primitives).size !== 32 || primitives.length !== 32) {
  throw new Error(`inventory.md: expected 32 distinct primitives, got ${primitives.length}`);
}

const PAD = 48;
const SWATCH_W = 248;
const SWATCH_H = 96;
const SWATCH_GAP = 16;
const CANON_Y = 150;
const CANON_LABEL_Y = CANON_Y + SWATCH_H + 10;
const EXT_TITLE_Y = CANON_LABEL_Y + 14;
const EXT_COLS = 8;
const EXT_W = Math.floor((6 * SWATCH_W + 5 * SWATCH_GAP - (EXT_COLS - 1) * SWATCH_GAP) / EXT_COLS);
const EXT_H = 48;
const EXT_ROW_H = EXT_H + 6 + 32 + 12;
const EXT_Y = EXT_TITLE_Y + 34;
const EXT_ROWS = Math.ceil(palette.length / EXT_COLS);
const PRIM_TITLE_Y = EXT_Y + EXT_ROWS * EXT_ROW_H + 12;
const PRIM_Y = PRIM_TITLE_Y + 34;
const PRIM_COLS = 8;
const PRIM_W = EXT_W;
const PRIM_H = 96;
const PRIM_GAP_X = SWATCH_GAP;
const PRIM_GAP_Y = 12;
const ROOT_W = PAD * 2 + 6 * SWATCH_W + 5 * SWATCH_GAP;
const ROOT_H = PRIM_Y + 4 * (PRIM_H + PRIM_GAP_Y) + PAD;

const children = [
  {
    type: 'text',
    name: 'Title',
    characters: 'anime-tracker · Design System',
    x: PAD,
    y: 32,
    props: { fontSize: 36, fontWeight: 600, fill: byName.get('--text') },
  },
  {
    type: 'text',
    name: 'Subtitle',
    characters:
      'Visual source of truth · 6 canonical tokens · 68 extended palette · 32 @ravileal/ui primitives',
    x: PAD,
    y: 88,
    props: { fontSize: 16, fill: byName.get('--muted') },
  },
  {
    type: 'text',
    name: 'Canonical section',
    characters: `Canonical tokens (${tokens.length})`,
    x: PAD,
    y: 120,
    props: { fontSize: 20, fontWeight: 600, fill: byName.get('--accent') },
  },
  {
    type: 'text',
    name: 'Extended section',
    characters: `Extended palette (${palette.length})`,
    x: PAD,
    y: EXT_TITLE_Y,
    props: { fontSize: 20, fontWeight: 600, fill: byName.get('--accent') },
  },
  {
    type: 'text',
    name: 'Primitives section',
    characters: `UI primitives (${primitives.length})`,
    x: PAD,
    y: PRIM_TITLE_Y,
    props: { fontSize: 20, fontWeight: 600, fill: byName.get('--accent') },
  },
];

// Six named colour rectangles, one per canonical token, filled with the token's own value.
tokens.forEach((token, index) => {
  children.push({
    type: 'rectangle',
    name: `${token.name} ${token.value}`,
    x: PAD + index * (SWATCH_W + SWATCH_GAP),
    y: CANON_Y,
    width: SWATCH_W,
    height: SWATCH_H,
    props: {
      fill: token.value,
      stroke: byName.get('--muted'),
      strokeWeight: 1,
      cornerRadius: 8,
    },
  });
  children.push({
    type: 'text',
    name: `${token.name} label`,
    characters: `${token.name}  ${token.value}`,
    x: PAD + index * (SWATCH_W + SWATCH_GAP),
    y: CANON_LABEL_Y,
    props: { fontSize: 15, fontWeight: 600, fill: byName.get('--text') },
  });
});

// One swatch + name + value per extended token. FigCraft accepts `rgb(r g b / a%)` fills and keeps
// the alpha, so the print shows the real TV values; the ring mask is a gradient recipe, not a
// paint, so its swatch uses --tv-black and the label still carries the full definition.
palette.forEach((token, index) => {
  const column = index % EXT_COLS;
  const row = Math.floor(index / EXT_COLS);
  const x = PAD + column * (EXT_W + SWATCH_GAP);
  const y = EXT_Y + row * EXT_ROW_H;
  const shownValue = token.name === '--tv-ring-mask' ? 'shared ring mask' : token.value;
  children.push({
    type: 'rectangle',
    name: `${token.name} ${token.value}`,
    x,
    y,
    width: EXT_W,
    height: EXT_H,
    props: {
      fill: token.name === '--tv-ring-mask' ? byName.get('--tv-black') : token.value,
      stroke: byName.get('--muted'),
      strokeWeight: 1,
      cornerRadius: 6,
    },
  });
  children.push({
    type: 'text',
    name: `${token.name} label`,
    characters: token.name,
    x,
    y: y + EXT_H + 4,
    props: { fontSize: 12, fontWeight: 600, fill: byName.get('--text') },
  });
  children.push({
    type: 'text',
    name: `${token.name} value`,
    characters: shownValue,
    x,
    y: y + EXT_H + 20,
    props: { fontSize: 12, fill: byName.get('--muted') },
  });
});

// One named child frame per verified primitive, in an 8 x 4 grid.
primitives.forEach((primitive, index) => {
  const column = index % PRIM_COLS;
  const row = Math.floor(index / PRIM_COLS);
  children.push({
    type: 'frame',
    name: primitive,
    x: PAD + column * (PRIM_W + PRIM_GAP_X),
    y: PRIM_Y + row * (PRIM_H + PRIM_GAP_Y),
    width: PRIM_W,
    height: PRIM_H,
    props: {
      fill: byName.get('--surface'),
      stroke: byName.get('--muted'),
      strokeWeight: 1,
      cornerRadius: 8,
    },
    children: [
      {
        type: 'text',
        name: `${primitive} label`,
        characters: primitive,
        x: 14,
        y: 36,
        props: { fontSize: 17, fontWeight: 600, fill: byName.get('--text') },
      },
    ],
  });
});

writeFileSync(
  process.env.SCRIPT_OUT,
  `${JSON.stringify(
    [
      {
        command: 'node.create',
        params: {
          type: 'frame',
          name: 'anime-tracker Design System',
          x: 0,
          y: 0,
          width: ROOT_W,
          height: ROOT_H,
          props: { fill: byName.get('--bg') },
          children,
        },
      },
    ],
    null,
    2,
  )}\n`,
);
NODE

figcraft-cli run "$STAGE/script.json" --out "$STAGE/design-system.figcraft"
figcraft-cli render "$STAGE/design-system.figcraft" --out "$STAGE/design-system.png" --scale 2

for artefact in design-system.figcraft design-system.png; do
  if [ ! -s "$STAGE/$artefact" ]; then
    echo "build-figcraft.sh: empty artefact: $STAGE/$artefact" >&2
    exit 1
  fi
done
cp -f "$STAGE/design-system.figcraft" "$DOC"
cp -f "$STAGE/design-system.png" "$PNG"
echo "FIGCRAFT_BUILD_OK"
