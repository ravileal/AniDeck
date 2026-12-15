#!/usr/bin/env node
/**
 * Contract check for docs/design-system/proposta.md (Task 3 brief).
 *
 * Requires the eight mandated sections, at least one `arquivo:linha` evidence
 * reference inside `Problema`, and the mandatory content decisions (duplication,
 * single owner, migration order, baseline risk, gate + VISUAL=1, and the first
 * improvement being hardcoded colour with FigCraft as the visual source).
 * It reads the proposal as-is and never rewrites it to make a check pass.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const proposalPath = join(root, 'docs', 'design-system', 'proposta.md');

/** Titles are verbatim from the Task 3 brief; accents included. */
const SECTIONS = Object.freeze([
  'Contexto',
  'Inventário',
  'Problema',
  'Dono único',
  'Migração',
  'Riscos',
  'Critérios',
  'Priorização',
]);

/** Each requirement is a literal marker that must exist in the named section body. */
const REQUIREMENTS = Object.freeze([
  { section: 'Problema', all: ['theme.css', '--ui-'], label: 'duplicação theme.css ↔ --ui-*' },
  {
    section: 'Dono único',
    all: ['theme.css', '@ravileal/ui', 'design.md', 'figcraft'],
    label: 'dono único por decisão (theme.css, kit, DESIGN.md, FigCraft)',
  },
  {
    section: 'Migração',
    all: ['tv.css', 'tvseries.css', 'por último'],
    label: 'ordem de migração com tv.css/tvSeries.css por último',
  },
  { section: 'Riscos', all: ['baseline'], label: 'risco de baseline' },
  { section: 'Critérios', all: ['gate', 'visual=1'], label: 'critérios gate + VISUAL=1' },
  {
    section: 'Priorização',
    all: ['cor hardcoded', 'figcraft'],
    label: 'primeira melhoria = cor hardcoded; FigCraft como fonte visual',
  },
]);

/** Split the markdown into heading-delimited section bodies. */
function parseSections(text) {
  const sections = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (heading) {
      current = { lines: [] };
      sections.set(heading[2].trim(), current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  return sections;
}

/** Body of a section = its lines until the next heading (any level). */
function bodyOf(sections, title) {
  const section = sections.get(title);
  return section ? section.lines.join('\n') : '';
}

function validate(text) {
  const errors = [];
  const sections = parseSections(text);

  for (const title of SECTIONS) {
    if (!sections.has(title)) errors.push(`seção ausente: ${title}`);
  }

  const problem = bodyOf(sections, 'Problema');
  const evidence = problem.match(/[\w./-]+\.[A-Za-z0-9]+:\d+/g) ?? [];
  if (evidence.length === 0) {
    errors.push('Problema: falta pelo menos uma referência arquivo:linha');
  }

  for (const requirement of REQUIREMENTS) {
    const body = bodyOf(sections, requirement.section).toLocaleLowerCase();
    const missing = requirement.all.filter((needle) => !body.includes(needle.toLocaleLowerCase()));
    if (missing.length > 0) {
      errors.push(`${requirement.section}: falta ${missing.join(', ')} (${requirement.label})`);
    }
  }

  // "Primeira melhoria" must literally be the first numbered item in Priorização.
  const firstItem = bodyOf(sections, 'Priorização')
    .split(/\r?\n/)
    .find((line) => /^\s*\d+\./.test(line));
  if (!firstItem || !/cor hardcoded/i.test(firstItem)) {
    errors.push('Priorização: o primeiro item deve ser a cor hardcoded (Task 6)');
  }

  return errors;
}

let text;
try {
  text = readFileSync(proposalPath, 'utf8');
} catch (error) {
  process.stderr.write(`cannot read ${proposalPath}: ${error.code ?? error.message}\n`);
  process.exit(1);
}

const errors = validate(text);
if (errors.length === 0) {
  process.stdout.write('PROPOSAL_OK\n');
} else {
  for (const error of errors) process.stderr.write(`${error}\n`);
  process.exit(1);
}
