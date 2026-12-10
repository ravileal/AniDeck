#!/usr/bin/env node
/**
 * Contract check for the six canonical design tokens (Task 4 brief).
 *
 * The six (name, value) pairs below are copied verbatim from the brief and are this check's
 * single authority. Both `design-tokens.json` (the agent-facing inventory) and
 * `apps/web/src/theme.css` (the runtime owner) must declare exactly those pairs: missing,
 * extra, duplicated or conflicting declarations are all failures. The same contract covers the
 * 68 `extendedPalette` entries: each must be declared in theme.css with the same value after
 * whitespace normalisation, and every `var(--tv-*)` used in the two TV stylesheets must have a
 * declaration either in `:root` or locally in the stylesheet (e.g. `--tv-ring`).
 *
 * Paths can be overridden with TOKENS_JSON / THEME_CSS / TV_CSS_FILES (comma separated) so the
 * failure branches are testable without touching the committed artifacts.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tokensPath = process.env.TOKENS_JSON
  ? resolve(process.env.TOKENS_JSON)
  : join(root, 'apps', 'web', 'src', 'design-system', 'design-tokens.json');
const themePath = process.env.THEME_CSS
  ? resolve(process.env.THEME_CSS)
  : join(root, 'apps', 'web', 'src', 'theme.css');
const cssPaths = process.env.TV_CSS_FILES
  ? process.env.TV_CSS_FILES.split(',')
      .map((path) => resolve(path.trim()))
      .filter(Boolean)
  : [
      join(root, 'apps', 'web', 'src', 'tv', 'tv.css'),
      join(root, 'apps', 'web', 'src', 'tv', 'tvSeries.css'),
    ];

/** Verbatim from the Task 4 brief; this is the contract, never inferred from either file. */
const EXPECTED = Object.freeze([
  { name: '--bg', value: '#0b1422' },
  { name: '--surface', value: '#101c2e' },
  { name: '--text', value: '#eaf0f8' },
  { name: '--muted', value: '#9fb4cd' },
  { name: '--accent', value: '#00c9a7' },
  { name: '--danger', value: '#f87171' },
]);

function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`cannot read ${path}: ${error.code ?? error.message}`);
  }
}

/** Positive checks: every expected pair exists; negative checks: no extra or duplicate token. */
function checkJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return [`design-tokens.json: JSON inválido (${error.message})`];
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.tokens)) {
    return ['design-tokens.json: falta a chave "tokens" como array'];
  }

  const errors = [];
  if (data.tokens.length !== EXPECTED.length) {
    errors.push(
      `design-tokens.json: esperados ${EXPECTED.length} tokens, encontrados ${data.tokens.length}`,
    );
  }

  const seen = new Map();
  data.tokens.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`tokens[${index}]: entrada inválida`);
      return;
    }
    for (const key of ['name', 'value', 'role']) {
      if (typeof entry[key] !== 'string' || entry[key].trim() === '') {
        errors.push(`tokens[${index}]: campo "${key}" ausente ou vazio`);
      }
    }
    if (typeof entry.name === 'string' && typeof entry.value === 'string') {
      if (seen.has(entry.name)) errors.push(`tokens[${index}]: nome duplicado ${entry.name}`);
      seen.set(entry.name, entry.value);
    }
  });

  for (const { name, value } of EXPECTED) {
    if (!seen.has(name)) errors.push(`design-tokens.json: token ausente ${name}`);
    else if (seen.get(name) !== value) {
      errors.push(`design-tokens.json: ${name} = ${seen.get(name)} (esperado ${value})`);
    }
  }
  for (const name of seen.keys()) {
    if (!EXPECTED.some((expected) => expected.name === name)) {
      errors.push(`design-tokens.json: token inesperado ${name}`);
    }
  }
  return errors;
}

/** One declaration per token, with the exact brief value; a second declaration is drift. */
function checkTheme(text) {
  const errors = [];
  for (const { name, value } of EXPECTED) {
    const declarations = [...text.matchAll(new RegExp(`${name}\\s*:\\s*([^;]+);`, 'g'))];
    if (declarations.length === 0) errors.push(`theme.css: ${name} ausente`);
    if (declarations.length > 1) {
      errors.push(`theme.css: ${name} declarado ${declarations.length} vezes`);
    }
    for (const declaration of declarations) {
      const actual = declaration[1].trim();
      if (actual !== value) {
        errors.push(`theme.css: ${name} = ${actual} (esperado ${value})`);
      }
    }
  }
  return errors;
}

/** Whitespace-only drift (line breaks in long gradient values) is not a value change. */
function normalizeValue(value) {
  return value.replace(/\s+/g, ' ').trim();
}

/** Declared `--tv-*` names and values inside :root; duplicates are drift, not a shorthand. */
function themeTvDeclarations(theme) {
  const rootBlock = theme.match(/:root\s*\{([\s\S]*?)\}/);
  if (!rootBlock) return null;
  const declarations = new Map();
  const duplicates = [];
  for (const match of rootBlock[1].matchAll(/^\s*(--tv-[a-zA-Z0-9-]+)\s*:\s*([^;]+);/gm)) {
    if (declarations.has(match[1])) duplicates.push(match[1]);
    declarations.set(match[1], normalizeValue(match[2]));
  }
  return { declarations, duplicates };
}

/** The extended palette has two edit locations (JSON and theme.css): both must agree. */
function checkPalette(jsonText, themeText) {
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch {
    return []; // checkJson already reports an unparseable JSON
  }
  if (!Array.isArray(data?.extendedPalette)) {
    return ['design-tokens.json: falta a chave "extendedPalette" como array'];
  }

  const errors = [];
  const fromJson = new Map();
  data.extendedPalette.forEach((entry, index) => {
    const label = `extendedPalette[${index}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${label}: entrada inválida`);
      return;
    }
    for (const key of ['name', 'value', 'role']) {
      if (typeof entry[key] !== 'string' || entry[key].trim() === '') {
        errors.push(`${label}: campo "${key}" ausente ou vazio`);
      }
    }
    if (typeof entry.name !== 'string' || !/^--tv-[a-z0-9-]+$/.test(entry.name)) {
      errors.push(`${label}: nome ${JSON.stringify(entry.name)} inválido`);
      return;
    }
    if (fromJson.has(entry.name)) errors.push(`${label}: nome duplicado ${entry.name}`);
    if (typeof entry.value === 'string') fromJson.set(entry.name, normalizeValue(entry.value));
  });

  const parsed = themeTvDeclarations(themeText);
  if (!parsed) return [...errors, 'theme.css: bloco :root ausente'];
  for (const name of parsed.duplicates) {
    errors.push(`theme.css: ${name} declarado mais de uma vez`);
  }
  for (const [name, value] of fromJson) {
    if (!parsed.declarations.has(name)) errors.push(`theme.css: extended token ausente ${name}`);
    else if (parsed.declarations.get(name) !== value) {
      errors.push(`theme.css: ${name} = ${parsed.declarations.get(name)} (esperado ${value})`);
    }
  }
  for (const name of parsed.declarations.keys()) {
    if (!fromJson.has(name)) errors.push(`design-tokens.json: extended token inesperado ${name}`);
  }
  return errors;
}

/** Every var(--tv-*) in the TV CSS must resolve; local declarations count as declarations. */
function checkTvReferences(cssFiles, themeDeclarations) {
  const errors = [];
  const declared = new Set(themeDeclarations);
  let references = 0;
  for (const { text } of cssFiles) {
    for (const match of text.matchAll(/^\s*(--tv-[a-zA-Z0-9-]+)\s*:/gm)) declared.add(match[1]);
  }
  for (const { label, text } of cssFiles) {
    for (const match of text.matchAll(/var\(\s*(--tv-[a-zA-Z0-9-]+)/g)) {
      references += 1;
      if (declared.has(match[1])) continue;
      const line = text.slice(0, match.index).split('\n').length;
      errors.push(`${label}:${line}: var(${match[1]}) sem declaração`);
    }
  }
  if (references === 0) errors.push('nenhuma referência var(--tv-*) encontrada nos CSS da TV');
  return errors;
}

let jsonText;
let themeText;
try {
  jsonText = read(tokensPath);
  themeText = read(themePath);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const cssFiles = [];
for (const path of cssPaths) {
  try {
    cssFiles.push({ label: path.replace(`${root}/`, ''), text: read(path) });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
const parsedTheme = themeTvDeclarations(themeText);
const errors = [
  ...checkJson(jsonText),
  ...checkTheme(themeText),
  ...checkPalette(jsonText, themeText),
  ...checkTvReferences(cssFiles, parsedTheme ? parsedTheme.declarations.keys() : []),
];
if (errors.length > 0) {
  for (const error of errors) process.stderr.write(`${error}\n`);
  process.exit(1);
}
process.stdout.write('TOKENS_OK\n');
