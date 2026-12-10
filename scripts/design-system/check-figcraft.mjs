#!/usr/bin/env node
/**
 * Contract check for the versioned FigCraft design system (Task 5 brief).
 *
 * The visual source must be a committed, non-empty `.figcraft` document plus a
 * print whose longest side is at least 1600 px (measured by PIL, never inferred
 * from the file size). Neither artefact may leak into the web bundle: the two
 * filenames cannot appear in `routes.tsx` or in any `vite.config.*`. The build
 * script must drive the FigCraft CLI through `figcraft-cli run` with `--out`.
 *
 * FIGCRAFT_ROOT overrides the repository root so every failure branch can be
 * exercised with fixtures without touching the committed artefacts.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = process.env.FIGCRAFT_ROOT ? resolve(process.env.FIGCRAFT_ROOT) : repoRoot;
const docPath = join(root, 'docs', 'design-system', 'design-system.figcraft');
const pngPath = join(root, 'docs', 'design-system', 'design-system.png');
const buildPath = join(root, 'scripts', 'design-system', 'build-figcraft.sh');
const routesPath = join(root, 'apps', 'web', 'src', 'routes.tsx');
const MIN_LONG_SIDE = 1600;
const ARTEFACTS = Object.freeze(['design-system.figcraft', 'design-system.png']);

/** List every `vite.config.*` below the root, skipping dependencies and git internals. */
function findViteConfigs(base) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && /^vite\.config\./.test(entry.name)) found.push(path);
    }
  };
  walk(base);
  return found.sort();
}

/** Both artefacts must exist as non-empty files before any other check runs. */
function checkArtefacts(errors) {
  for (const path of [docPath, pngPath]) {
    const label = relative(root, path);
    let stats;
    try {
      stats = statSync(path);
    } catch (error) {
      errors.push(`${label}: arquivo ausente (${error.code ?? error.message})`);
      continue;
    }
    if (!stats.isFile()) errors.push(`${label}: não é um arquivo`);
    if (stats.size === 0) errors.push(`${label}: arquivo vazio`);
  }
}

/** PIL is the authority for the print's dimensions; no header guessing here. */
function checkPngSize(errors) {
  let dimensions;
  try {
    const output = execFileSync(
      'python3',
      [
        '-c',
        'from PIL import Image; import sys; image = Image.open(sys.argv[1]); print(image.width, image.height)',
        pngPath,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const match = output.trim().match(/^(\d+)\s+(\d+)$/);
    if (!match) throw new Error(`saída inesperada: ${output.trim()}`);
    dimensions = { width: Number(match[1]), height: Number(match[2]) };
  } catch (error) {
    const detail = String(error.stderr ?? error.message)
      .trim()
      .split('\n')[0];
    errors.push(`design-system.png: falha ao medir com PIL (${detail})`);
    return null;
  }
  const longSide = Math.max(dimensions.width, dimensions.height);
  if (longSide < MIN_LONG_SIDE) {
    errors.push(
      `design-system.png: lado maior ${longSide}px < ${MIN_LONG_SIDE}px (${dimensions.width}x${dimensions.height})`,
    );
  }
  return dimensions;
}

/** Dev-only artefacts cannot be named in the runtime route table or bundler config. */
function checkNoBundleReference(errors) {
  const clients = [];
  try {
    if (!statSync(routesPath).isFile()) throw new Error('not a file');
    clients.push(routesPath);
  } catch (error) {
    errors.push(
      `apps/web/src/routes.tsx: arquivo esperado ausente (${error.code ?? error.message})`,
    );
  }
  clients.push(...findViteConfigs(root));
  for (const path of clients) {
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      errors.push(`${relative(root, path)}: não foi possível ler (${error.code ?? error.message})`);
      continue;
    }
    for (const artefact of ARTEFACTS) {
      if (text.includes(artefact)) {
        errors.push(`${relative(root, path)}: referencia ${artefact} (vazamento para o bundle)`);
      }
    }
  }
}

/** The script must call `figcraft-cli run` with an explicit `--out` destination. */
function checkBuildScript(errors) {
  let code;
  try {
    // The build explains its own invocations in comments; those must never satisfy a check.
    code = readFileSync(buildPath, 'utf8')
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
  } catch (error) {
    errors.push(
      `scripts/design-system/build-figcraft.sh: ausente (${error.code ?? error.message})`,
    );
    return;
  }
  if (!/^\s*figcraft-cli\s+run\b/m.test(code)) {
    errors.push('build-figcraft.sh: falta chamada `figcraft-cli run`');
  }
  if (!/--out\b/.test(code)) {
    errors.push('build-figcraft.sh: falta `--out`');
  }
  if (!/^\s*flatpak[^\n]*--command=figcraft-cli/m.test(code)) {
    errors.push('build-figcraft.sh: falta `flatpak ... --command=figcraft-cli`');
  }
  if (!/^\s*figcraft-cli\s+render\b/m.test(code)) {
    errors.push('build-figcraft.sh: falta chamada `render` para o print');
  }
}

const errors = [];
checkArtefacts(errors);
const dimensions = checkPngSize(errors);
checkNoBundleReference(errors);
checkBuildScript(errors);

if (errors.length > 0) {
  for (const error of errors) process.stderr.write(`${error}\n`);
  process.exit(1);
}
const size = dimensions ? ` (${dimensions.width}x${dimensions.height}px)` : '';
process.stdout.write(`FIGCRAFT_OK${size}\n`);
