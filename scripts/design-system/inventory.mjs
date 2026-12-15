#!/usr/bin/env node
/**
 * Verified inventory of the design system in apps/web.
 *
 * Default output is the measured JSON. `--check` compares every measurement with
 * the pins from the design-system spec (Task 2 brief) and exits 1 on any
 * divergence — it never rewrites a pin to make a check pass.
 *
 * Definitions (kept deliberately mechanical so the numbers are reproducible):
 *   themeLines  — `wc -l` of apps/web/src/theme.css.
 *   appTokens   — distinct `--*` declarations in theme.css `:root`, excluding `--ui-*` and the
 *                 68 `--tv-*` entries of the extended palette (ratified by the controller: those
 *                 are TV conversion tokens, not the six canonical app tokens).
 *   uiVariables — distinct `--ui-*` names in the installed @ravileal/ui `dist/styles.css`.
 *   tsxTotal/Prod/Test — all `.tsx` under apps/web/src; test = `*.test.tsx` or `*.spec.tsx`.
 *   cssFiles/cssLines — `.css` files under apps/web/src excluding theme.css (counted apart).
 *   imports — `import … from '@ravileal/ui'` statements.
 *   importFiles — files containing the `@ravileal/ui` specifier (`grep -rl`), which includes
 *                 the side-effect CSS import and mentions in comments.
 *   primitives — distinct `@ravileal/ui` components rendered as JSX in production `.tsx`
 *                 (runtime bindings only; `use*` hooks and `import type` are excluded).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = join(root, 'apps', 'web', 'src');

/** Pins are copied verbatim from the Task 2 brief. Changing one needs a spec decision. */
const PINS = Object.freeze({
  themeLines: 299,
  appTokens: 6,
  uiVariables: 38,
  tsxTotal: 215,
  tsxProd: 141,
  tsxTest: 74,
  cssFiles: 8,
  cssLines: 3289,
  imports: 103,
  importFiles: 100,
  primitives: 32,
});

/** Exact `wc -l` semantics: one unit per newline character. */
function lineCount(text) {
  let n = 0;
  for (const char of text) if (char === '\n') n += 1;
  return n;
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else if (entry.isFile()) out.push(path);
  }
  return out.sort();
}

function measure() {
  const files = walk(src);
  const theme = readFileSync(join(src, 'theme.css'), 'utf8');

  const rootBlock = theme.match(/:root\s*\{([^}]*)\}/);
  const appTokens = new Set();
  if (rootBlock) {
    for (const match of rootBlock[1].matchAll(/^\s*(--[a-z][\w-]*)\s*:/gim)) {
      if (!match[1].startsWith('--ui-') && !match[1].startsWith('--tv-')) {
        appTokens.add(match[1]);
      }
    }
  }

  const require = createRequire(join(root, 'apps', 'web', 'package.json'));
  const kitStyles = join(
    dirname(require.resolve('@ravileal/ui/package.json')),
    'dist',
    'styles.css',
  );
  const uiVariables = new Set(readFileSync(kitStyles, 'utf8').match(/--ui-[a-zA-Z0-9-]+/g) ?? []);

  const tsx = files.filter((path) => path.endsWith('.tsx'));
  const tsxTest = tsx.filter((path) => /\.(test|spec)\.tsx$/.test(path));

  const css = files.filter((path) => path.endsWith('.css') && basename(path) !== 'theme.css');

  let imports = 0;
  let importFiles = 0;
  const primitives = new Set();
  for (const path of files) {
    const text = readFileSync(path, 'utf8');
    if (text.includes('@ravileal/ui')) importFiles += 1;
    if (!/\.(tsx?|jsx?)$/.test(path)) continue;
    const bindings = new Set();
    for (const match of text.matchAll(
      /import\s+(type\s+)?\{([^{}]*)\}\s*from\s*['"]@ravileal\/ui['"]/g,
    )) {
      imports += 1;
      if (match[1]) continue; // type-only import: not a runtime primitive
      for (const part of match[2].split(',')) {
        const binding = part.trim().match(/^(?:type\s+)?([A-Za-z_$][\w$]*)/);
        if (binding && !/^\s*type\s/.test(part)) bindings.add(binding[1]);
      }
    }
    for (const match of text.matchAll(
      /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]@ravileal\/ui['"]/g,
    )) {
      imports += 1;
      bindings.add(match[1]);
    }
    // A primitive is a component actually rendered in production, not merely imported.
    if (path.endsWith('.tsx') && !/\.(test|spec)\.tsx$/.test(path)) {
      for (const name of bindings) {
        if (/^use[A-Z]/.test(name)) continue; // hook, not a rendered component
        if (new RegExp(`<${name}(?=[\\s/>])`).test(text)) primitives.add(name);
      }
    }
  }

  return {
    themeLines: lineCount(theme),
    appTokens: appTokens.size,
    uiVariables: uiVariables.size,
    tsxTotal: tsx.length,
    tsxProd: tsx.length - tsxTest.length,
    tsxTest: tsxTest.length,
    cssFiles: css.length,
    cssLines: css.reduce((sum, path) => sum + lineCount(readFileSync(path, 'utf8')), 0),
    imports,
    importFiles,
    primitives: primitives.size,
  };
}

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--check');
if (unknown.length > 0) {
  process.stderr.write(`usage: inventory.mjs [--check]\nunknown argument: ${unknown[0]}\n`);
  process.exit(2);
}

const measured = measure();
if (!args.includes('--check')) {
  process.stdout.write(`${JSON.stringify(measured, null, 2)}\n`);
} else {
  const divergences = Object.keys(PINS).filter((key) => measured[key] !== PINS[key]);
  if (divergences.length === 0) {
    process.stdout.write('INVENTORY_OK\n');
  } else {
    for (const key of divergences) {
      process.stderr.write(`${key}: measured=${measured[key]} pin=${PINS[key]}\n`);
    }
    process.exit(1);
  }
}
