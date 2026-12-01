import { describe, expect, it } from 'vitest';
import { ScoringRequestError } from '../../api/scoring';
import type { AttributeSet, ScoringProfile } from '../../api/scoring';
import {
  criteriaLabelsOf,
  errorList,
  legendLinesOf,
  pageSubtitle,
  ruleCountLabel,
  subtitleOf,
  tabLabelOf,
  valueDisplayName,
} from './copy';
import { DESCRIPTION_SUBTITLE, FALLBACK_NOTE, SECTION_SUBTITLE } from './constants';

const subs: AttributeSet = {
  id: 'subs',
  label: 'Legendas',
  values: [{ id: 'unknown', label: 'Sem sinal', patterns: [], weight: 0 }],
};

const description: AttributeSet = {
  id: 'audio',
  label: 'Áudio',
  source: 'description',
  values: [{ id: 'ptbr', label: 'PT-BR', patterns: [], tokens: ['ptbr'], weight: 12 }],
};

describe('tabLabelOf', () => {
  it('names the tab, and falls back to the id for an unknown one', () => {
    expect(tabLabelOf('values')).toBe('1. Valores');
    expect(tabLabelOf('preview')).toBe('4. Prévia');
    expect(tabLabelOf('nope' as never)).toBe('nope');
  });
});

describe('subtitleOf', () => {
  it('adds the fallback note to the reserved criterion and to description ones', () => {
    expect(subtitleOf(subs)).toBe(`${SECTION_SUBTITLE} ${FALLBACK_NOTE}`);
    expect(subtitleOf(description)).toBe(`${DESCRIPTION_SUBTITLE} ${FALLBACK_NOTE}`);
    const plain: AttributeSet = { ...subs, id: 'resolution', label: 'Resolução' };
    expect(subtitleOf(plain)).toBe(SECTION_SUBTITLE);
  });
});

describe('ruleCountLabel', () => {
  it('uses the singular for one rule', () => {
    expect(ruleCountLabel(1)).toBe('1 regra');
    expect(ruleCountLabel(5)).toBe('5 regras');
    expect(ruleCountLabel(0)).toBe('0 regras');
  });
});

describe('pageSubtitle', () => {
  it('says where the profile came from and whether it is dirty', () => {
    expect(pageSubtitle(true, false)).toBe(
      'Perfil global salvo; as séries sem regras próprias seguem esta lista.',
    );
    expect(pageSubtitle(false, true)).toBe('Usando o padrão do sistema. Há alterações não salvas.');
  });
});

describe('legendLinesOf', () => {
  it('names the columns the rows fill', () => {
    expect(legendLinesOf(description)).toEqual(['Rótulo · Peso', 'Marcas da descrição']);
    expect(legendLinesOf(subs)).toEqual(['Rótulo · Peso', 'Padrões do título']);
  });
});

describe('valueDisplayName', () => {
  it('uses the label, then the id, then the row position', () => {
    expect(valueDisplayName({ id: 'ptbr', label: 'PT-BR', patterns: [], weight: 1 }, 0)).toBe(
      'PT-BR',
    );
    expect(valueDisplayName({ id: 'ptbr', patterns: [], weight: 1 }, 0)).toBe('ptbr');
    expect(valueDisplayName({ id: '', patterns: [], weight: 1 }, 2)).toBe('valor 3');
  });
});

describe('errorList', () => {
  it('translates every validation string of a scoring refusal', () => {
    const error = new ScoringRequestError(400, 'invalid_profile', [
      'categories:invalid:13',
      'values:sets:resolution:duplicate_value:1440p',
    ]);
    expect(errorList(error)).toEqual([
      'A categoria `13` é inválida; use o formato 1_3.',
      'O critério Resolução já tem o valor 1440p.',
    ]);
  });

  it('keeps the message of a plain failure and has one for an unknown throw', () => {
    expect(errorList(new Error('boom'))).toEqual(['boom']);
    expect(errorList(undefined)).toEqual(['Não foi possível concluir a ação.']);
  });

  it('names a criterion the way the screen shows it', () => {
    const labels = { audio: 'Áudio' };
    expect(
      errorList(new ScoringRequestError(400, 'x', ['values:sets:audio:empty']), labels),
    ).toEqual(['O critério Áudio precisa de pelo menos um valor.']);
  });
});

describe('criteriaLabelsOf', () => {
  const profile = {
    required: [],
    preferred: [],
    rejected: [],
    aliases: [],
    preferPtbr: false,
    preferredGroups: [],
    values: { sets: [subs, description], seederTiers: [] },
    categories: [],
    weights: {},
  } satisfies ScoringProfile;

  it('maps every criterion id to its on-screen label', () => {
    expect(criteriaLabelsOf(profile)).toEqual({ subs: 'Legendas', audio: 'Áudio' });
    expect(criteriaLabelsOf(null)).toEqual({});
  });
});
