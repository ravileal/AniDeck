#!/usr/bin/env node
/**
 * Task 6 contract: the two large TV stylesheets may not paint a literal colour.
 *
 * Every `#RRGGBB`, `#RGB` (also the 4/8-digit forms), `rgb(`, `rgba(`, `hsl(` or `hsla(` outside a
 * CSS comment is a failure, reported as `path:line: token`. Comments are the one exception: they
 * document the measured colour a rule replaces, and are not painted.
 *
 * COLORS_ROOT overrides the repository root so the RED and the negative branches can be exercised
 * with fixtures without touching the committed stylesheets.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = process.env.COLORS_ROOT ? resolve(process.env.COLORS_ROOT) : repoRoot;
const TARGETS = Object.freeze(['apps/web/src/tv/tv.css', 'apps/web/src/tv/tvSeries.css']);

/** Longer hex forms first, so `#0000` is one token and not `#000` plus a stray digit. */
const COLOR = /#[0-9a-f]{8}\b|#[0-9a-f]{6}\b|#[0-9a-f]{4}\b|#[0-9a-f]{3}\b|rgba?\(|hsla?\(/gi;

/** Replace comment characters with spaces, keeping newlines and column offsets. */
function stripComments(line, state) {
  let out = '';
  let index = 0;
  while (index < line.length) {
    if (state.inComment) {
      const end = line.indexOf('*/', index);
      if (end === -1) {
        out += ' '.repeat(line.length - index);
        index = line.length;
      } else {
        out += ' '.repeat(end + 2 - index);
        index = end + 2;
        state.inComment = false;
      }
      continue;
    }
    const start = line.indexOf('/*', index);
    if (start === -1) {
      out += line.slice(index);
      index = line.length;
    } else {
      out += `${line.slice(index, start)}  `;
      index = start + 2;
      state.inComment = true;
    }
  }
  return out;
}

const errors = [];
let scanned = 0;

for (const relativePath of TARGETS) {
  const absolutePath = join(root, ...relativePath.split('/'));
  let text;
  try {
    text = readFileSync(absolutePath, 'utf8');
  } catch (error) {
    errors.push(`${relativePath}: cannot read (${error.code ?? error.message})`);
    continue;
  }
  scanned += 1;
  const state = { inComment: false };
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    for (const match of stripComments(line, state).matchAll(COLOR)) {
      errors.push(`${relativePath}:${index + 1}: ${match[0]}`);
    }
  }
}

if (scanned !== TARGETS.length || errors.length > 0) {
  for (const error of errors) process.stderr.write(`${error}\n`);
  process.exit(1);
}
process.stdout.write('NO_HARDCODED_COLORS_OK\n');
