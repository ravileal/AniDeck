#!/usr/bin/env node
/**
 * Contract check for the six canonical design tokens (Task 4 brief).
 *
 * The six (name, value) pairs below are copied verbatim from the brief and are this check's
 * single authority. Both `design-tokens.json` (the agent-facing inventory) and
 * `apps/web/src/theme.css` (the runtime owner) must declare exactly those pairs: missing,
 * extra, duplicated or conflicting declarations are all failures. Paths can be overridden
 * with TOKENS_JSON / THEME_CSS so the failure branches are testable without touching the
 * committed artifacts.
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

let jsonText;
let themeText;
try {
  jsonText = read(tokensPath);
  themeText = read(themePath);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const errors = [...checkJson(jsonText), ...checkTheme(themeText)];
if (errors.length > 0) {
  for (const error of errors) process.stderr.write(`${error}\n`);
  process.exit(1);
}
process.stdout.write('TOKENS_OK\n');
