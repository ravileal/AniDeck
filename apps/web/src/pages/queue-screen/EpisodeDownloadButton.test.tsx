import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EpisodeDownloadButton } from './EpisodeDownloadButton';

/**
 * The download control is the **only** carrier of a download's share (T85).
 *
 * The owner's rule has two halves, and both are asserted here: the share is the button's own border
 * (the attribute and the CSS custom property the `conic-gradient` reads), and its legend is a single
 * percent — no `Baixando`, no `faltam 12 min`, no second line anywhere in the control.
 */

/** Every non-empty text node inside `node`, in document order. */
const textNodes = (node: HTMLElement): string[] => {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts: string[] = [];
  for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
    const text = (current.textContent ?? '').trim();
    if (text !== '') texts.push(text);
  }
  return texts;
};

describe('EpisodeDownloadButton', () => {
  it('fills its own border to the share and prints only the percent', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <EpisodeDownloadButton code="E02" percent={42.6} disabled={false} onOpen={onOpen} />,
    );
    const button = container.querySelector<HTMLButtonElement>('.episode-download');
    expect(button).not.toBeNull();
    if (button === null) return;

    // The border: the arc's value and the number the `conic-gradient` multiplies.
    expect(button.getAttribute('data-download-progress')).toBe('43');
    expect(button.style.getPropertyValue('--episode-progress')).toBe('43');

    // The legend: one word, and it is the percent.
    expect(textNodes(button).join('')).toBe('43%');
    expect(button.textContent).toBe('43%');
    expect(button.textContent).not.toContain('Baixando');
    expect(button.textContent).not.toContain('faltam');

    // The accessible name still says what the press opens, plus the share an arc cannot speak.
    expect(button.getAttribute('aria-label')).toBe('Opções de download de E02, 43% baixado');
    // No glyph beside the number: one control, one meaning.
    expect(button.querySelector('svg')).toBeNull();

    // Still the row's entry to the picker.
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('is the plain download glyph when no client sample proves a share', () => {
    const { container } = render(
      <EpisodeDownloadButton code="E02" percent={null} disabled={false} onOpen={vi.fn()} />,
    );
    const button = container.querySelector<HTMLButtonElement>('.episode-download');
    if (button === null) throw new Error('no button');

    expect(button.hasAttribute('data-download-progress')).toBe(false);
    expect(button.style.getPropertyValue('--episode-progress')).toBe('');
    // A guessed border is worse than none: no number, and the glyph instead.
    expect(textNodes(button)).toEqual([]);
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button.getAttribute('aria-label')).toBe('Opções de download de E02');
  });

  it('clamps a share the paint cannot draw', () => {
    const { container } = render(
      <EpisodeDownloadButton code="E02" percent={140} disabled={false} onOpen={vi.fn()} />,
    );
    const button = container.querySelector<HTMLButtonElement>('.episode-download');
    expect(button?.getAttribute('data-download-progress')).toBe('100');

    const { container: negative } = render(
      <EpisodeDownloadButton code="E03" percent={-3} disabled={false} onOpen={vi.fn()} />,
    );
    expect(
      negative
        .querySelector<HTMLButtonElement>('.episode-download')
        ?.getAttribute('data-download-progress'),
    ).toBe('0');
  });
});
