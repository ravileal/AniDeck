import { describe, expect, it } from 'vitest';
import { counted, statusSummary } from './statusSummary';

/** The header's census line (T-H1): the numbers, their order and the PT-BR agreement. */
describe('statusSummary', () => {
  it('prints the shelf census in the mockup order', () => {
    expect(statusSummary({ all: 14, releasing: 1, finished: 11, announced: 2 })).toBe(
      '1 em exibição · 11 finalizadas · 2 anunciadas',
    );
  });

  it('agrees the noun with the count', () => {
    expect(statusSummary({ all: 1, releasing: 0, finished: 1, announced: 0 })).toBe(
      '0 em exibição · 1 finalizada · 0 anunciadas',
    );
    expect(counted(1, 'série', 'séries')).toBe('1 série');
    expect(counted(2, 'série', 'séries')).toBe('2 séries');
    expect(counted(0, 'série', 'séries')).toBe('0 séries');
  });

  it('keeps a zero line instead of hiding the state', () => {
    expect(statusSummary({ all: 0, releasing: 0, finished: 0, announced: 0 })).toBe(
      '0 em exibição · 0 finalizadas · 0 anunciadas',
    );
  });
});
