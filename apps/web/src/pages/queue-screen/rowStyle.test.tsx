import { existsSync, readFileSync } from 'node:fs';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadRef, episodeFactory as episode, episodeRow } from '../../test/episodeRowHarness';

/**
 * What the row's paint reads: the class/attribute that switches a rule, the CSS variable carrying the
 * exact number, and the reduced-motion contract.
 *
 * jsdom lays nothing out, so the paint is proved where it lives — the stylesheet the component's
 * class names key into — and the component is proved not to force an animation inline. The
 * `prefers-reduced-motion` media query must be the switch that turns the turning border off; the
 * component may never set `animation` itself.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const styleSheet = (relative: string): string => {
  const candidates = [`src/${relative}`, `apps/web/src/${relative}`].map(
    (candidate) => `${process.cwd()}/${candidate}`,
  );
  const found = candidates.find((candidate) => existsSync(candidate));
  return found === undefined ? '' : readFileSync(found, 'utf8');
};

const css = (): string => styleSheet('pages/components/episodeActions.css');

describe('the conditional class and its attributes', () => {
  it('a removing row carries data-removing/aria-busy and the turning ring, and the row beside it does not', () => {
    const removing = render(
      episodeRow({
        episode: episode({ status: 'ready' }),
        busyKey: '1:2',
        removingKey: '1:2',
      }).element,
    );
    const busyGroup = removing.container.querySelector('[data-removing]');
    expect(busyGroup?.getAttribute('data-removing')).toBe('true');
    expect(busyGroup?.getAttribute('aria-busy')).toBe('true');

    cleanup();
    const idle = render(episodeRow({ episode: episode({ status: 'ready' }) }).element);
    // The write's attribute is absent outside the write: no `data-removing="false"` hangs on the row.
    expect(idle.container.querySelector('[data-removing]')).toBeNull();
    const idleGroup = idle.container.querySelector('[aria-busy]');
    expect(idleGroup).toBeNull();
  });

  it('the armed trash carries data-armed and no ring; the removing one carries the ring', () => {
    const armed = render(
      episodeRow({ episode: episode({ status: 'imported', hasFile: true }), armedKey: '1:2' })
        .element,
    );
    const armedVerb = armed.container.querySelector('.episode-verb');
    expect(armedVerb?.getAttribute('data-armed')).toBe('true');
    expect(armedVerb?.getAttribute('data-busy')).toBe('false');
    expect(armedVerb?.querySelector('.episode-verb-ring')).toBeNull();

    cleanup();
    const { container } = render(
      episodeRow({
        episode: episode({ status: 'imported', hasFile: true }),
        removingKey: '1:2',
        busyKey: '1:2',
      }).element,
    );
    const verb = container.querySelector('.episode-verb');
    // An in-flight removal is not an armed one: the ring is the question, not the danger colour.
    expect(verb?.getAttribute('data-armed')).toBe('false');
    expect(verb?.getAttribute('data-busy')).toBe('true');

    const ring = container.querySelector<HTMLElement>('.episode-verb-ring');
    expect(ring).not.toBeNull();
    // The spin belongs to the stylesheet: React adds no `animation` of its own.
    expect(ring?.getAttribute('style') ?? '').not.toContain('animation');
    expect(css()).toMatch(/\.episode-verb-ring\s*\{[^}]*animation:\s*episode-verb-spin/s);
  });

  it('the download border reads the share from the variable it sets', () => {
    const { container } = render(
      episodeRow({
        episode: episode({ status: 'downloading', download: downloadRef() }),
        transfer: { kind: 'moving', percent: 42.7 },
        percent: 42.7,
      }).element,
    );
    const button = container.querySelector<HTMLElement>('.episode-download');

    // Exact value: the paint multiplies it, so 43 and "43" must be what the border sees.
    expect(button?.style.getPropertyValue('--episode-progress')).toBe('43');
    expect(button?.getAttribute('data-download-progress')).toBe('43');
    expect(css()).toMatch(
      /\.episode-download\[data-download-progress\]\s*\{[^}]*conic-gradient\(/s,
    );
    // The exact expression the browser multiplies: the variable is a plain number, `%` is the rule's.
    expect(css()).toContain('calc(var(--episode-progress, 0) * 1%)');
  });
});

describe('reduced motion', () => {
  it('the stylesheet turns both spinning arcs off under prefers-reduced-motion', () => {
    expect(css()).toMatch(
      /@media \(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.episode-verb-ring\s*\{[^}]*animation:\s*none/s,
    );
    expect(css()).toMatch(
      /@media \(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.episode-preparing::before\s*\{[^}]*animation:\s*none/s,
    );
  });

  it('with the user asking for less motion, the row still renders its arcs and forces no animation', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    const { container } = render(
      episodeRow({
        episode: episode({ status: 'downloading', download: downloadRef() }),
        transfer: { kind: 'moving', percent: 10 },
        percent: 10,
        removingKey: '1:2',
        busyKey: '1:2',
      }).element,
    );

    // The information (the arc, the number) stays; only the spin is CSS's to remove.
    const button = container.querySelector<HTMLElement>('.episode-download');
    expect(button?.getAttribute('data-download-progress')).toBe('10');
    expect(button?.getAttribute('style') ?? '').not.toContain('animation');
  });
});
