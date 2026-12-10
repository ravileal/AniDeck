#!/usr/bin/env bash
# Build the versioned FigCraft document and its print for the anime-tracker design system.
#
# The Flatpak cannot see /tmp or the worktree, so the CLI works inside a staging root under
# $HOME/Documents/ArtCraft; only the finished artefacts are copied back. Both inputs are
# consumed, never redefined here: token names/values come from design-tokens.json and the
# 32 primitive names from the verified inventory.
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

const tokens = JSON.parse(readFileSync(process.env.TOKENS_JSON, 'utf8')).tokens;
if (!Array.isArray(tokens) || tokens.length !== 6) {
  throw new Error(`expected 6 canonical tokens, got ${tokens?.length ?? 'none'}`);
}
const byName = new Map(tokens.map((token) => [token.name, token.value]));
for (const name of ['--bg', '--surface', '--text', '--muted']) {
  if (!/^#[0-9a-fA-F]{6}$/.test(byName.get(name) ?? '')) {
    throw new Error(`invalid or missing token ${name} in design-tokens.json`);
  }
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
const PRIM_COLS = 8;
const PRIM_W = 180;
const PRIM_H = 96;
const PRIM_GAP_X = 16;
const PRIM_GAP_Y = 12;
const PRIM_Y = 332;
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
    characters: 'Visual source of truth · 6 canonical tokens · 32 @ravileal/ui primitives',
    x: PAD,
    y: 88,
    props: { fontSize: 16, fill: byName.get('--muted') },
  },
];

// Six named colour rectangles, one per canonical token, filled with the token's own value.
tokens.forEach((token, index) => {
  children.push({
    type: 'rectangle',
    name: `${token.name} ${token.value}`,
    x: PAD + index * (SWATCH_W + SWATCH_GAP),
    y: 160,
    width: SWATCH_W,
    height: SWATCH_H,
    props: {
      fill: token.value,
      stroke: byName.get('--muted'),
      strokeWeight: 1,
      cornerRadius: 8,
    },
  });
});

// Legible labels sit below each swatch, on the dark page background.
tokens.forEach((token, index) => {
  children.push({
    type: 'text',
    name: `${token.name} label`,
    characters: `${token.name}  ${token.value}`,
    x: PAD + index * (SWATCH_W + SWATCH_GAP),
    y: 160 + SWATCH_H + 12,
    props: { fontSize: 15, fontWeight: 600, fill: byName.get('--text') },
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
