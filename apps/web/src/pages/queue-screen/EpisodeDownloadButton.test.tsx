import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ringPercent, transferOf } from '../../api/transfer';
import type { TorrentProgressDTO } from '../../api/types';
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
      <EpisodeDownloadButton
        code="E02"
        percent={42}
        moving={false}
        disabled={false}
        onOpen={onOpen}
      />,
    );
    const button = container.querySelector<HTMLButtonElement>('.episode-download');
    expect(button).not.toBeNull();
    if (button === null) return;

    // The border: the arc's value and the number the `conic-gradient` multiplies.
    expect(button.getAttribute('data-download-progress')).toBe('42');
    expect(button.style.getPropertyValue('--episode-progress')).toBe('42');

    // The legend: one word, and it is the percent.
    expect(textNodes(button).join('')).toBe('42%');
    expect(button.textContent).toBe('42%');
    expect(button.textContent).not.toContain('Baixando');
    expect(button.textContent).not.toContain('faltam');

    // The accessible name still says what the press opens, plus the share an arc cannot speak.
    expect(button.getAttribute('aria-label')).toBe('Opções de download de E02, 42% baixado');
    // No glyph beside the number: one control, one meaning.
    expect(button.querySelector('svg')).toBeNull();

    // Still the row's entry to the picker.
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('is the plain download glyph when no client sample proves a share', () => {
    const { container } = render(
      <EpisodeDownloadButton
        code="E02"
        percent={null}
        moving={false}
        disabled={false}
        onOpen={vi.fn()}
      />,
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
      <EpisodeDownloadButton
        code="E02"
        percent={140}
        moving={false}
        disabled={false}
        onOpen={vi.fn()}
      />,
    );
    const button = container.querySelector<HTMLButtonElement>('.episode-download');
    expect(button?.getAttribute('data-download-progress')).toBe('100');

    const { container: negative } = render(
      <EpisodeDownloadButton
        code="E03"
        percent={-3}
        moving={false}
        disabled={false}
        onOpen={vi.fn()}
      />,
    );
    expect(
      negative
        .querySelector<HTMLButtonElement>('.episode-download')
        ?.getAttribute('data-download-progress'),
    ).toBe('0');
  });

  /**
   * The orbit's switch: `data-moving` rides on the same control as the arc and is set from the
   * client's own verdict (`isMoving`), never from the state word. A stalled transfer keeps the arc
   * and loses the attribute, so the dot the CSS paints stands still instead of disappearing.
   */
  it('marks the arc moving only while the client proves bytes are arriving', () => {
    const { container: moving } = render(
      <EpisodeDownloadButton code="E02" percent={42} moving disabled={false} onOpen={vi.fn()} />,
    );
    const arc = moving.querySelector<HTMLButtonElement>('.episode-download');
    expect(arc?.getAttribute('data-download-progress')).toBe('42');
    expect(arc?.getAttribute('data-moving')).toBe('true');

    const { container: stalled } = render(
      <EpisodeDownloadButton
        code="E02"
        percent={42}
        moving={false}
        disabled={false}
        onOpen={vi.fn()}
      />,
    );
    const still = stalled.querySelector<HTMLButtonElement>('.episode-download');
    // The arc is still there — only the motion is gone.
    expect(still?.getAttribute('data-download-progress')).toBe('42');
    expect(still?.hasAttribute('data-moving')).toBe(false);
  });

  it('does not claim motion over a control with no track', () => {
    const { container } = render(
      <EpisodeDownloadButton code="E02" percent={null} moving disabled={false} onOpen={vi.fn()} />,
    );
    const button = container.querySelector<HTMLButtonElement>('.episode-download');
    expect(button?.hasAttribute('data-download-progress')).toBe(false);
    expect(button?.hasAttribute('data-moving')).toBe(false);
  });

  /**
   * T27: the arc is painted from the same verdict the badge reads. A 99,x% sample with bytes still
   * pending must stop at 99 — the `Math.round(99.6)` 100 used to claim a finished download here.
   */
  it('caps the arc at 99 while a real 99,6% sample still has bytes to fetch', () => {
    const torrent: TorrentProgressDTO = {
      infoHash: '7345fecf5768f2065ba59ce92f5c131345c2ea11',
      name: 'Super no Ura de Yani Suu Futari',
      percent: 99.6,
      rateDownload: 500_000,
      rateUpload: 0,
      etaSeconds: 12,
      status: 4,
      leftBytes: 1_024,
      totalBytes: 1_000_000,
      downloadedBytes: 998_976,
      downloadDir: '/downloads/anime',
      error: 0,
      errorString: '',
    };
    const verdict = transferOf({ state: 'published', phase: 'downloading', sample: torrent });
    expect(verdict.kind).toBe('moving');
    const { container } = render(
      <EpisodeDownloadButton
        code="E02"
        percent={ringPercent(verdict)}
        moving
        disabled={false}
        onOpen={vi.fn()}
      />,
    );
    const button = container.querySelector<HTMLButtonElement>('.episode-download');
    expect(button).not.toBeNull();
    if (button === null) return;
    expect(button.getAttribute('data-download-progress')).toBe('99');
    expect(button.style.getPropertyValue('--episode-progress')).toBe('99');
    expect(button.textContent).toBe('99%');
    expect(button.textContent).not.toContain('100');
    expect(button.getAttribute('aria-label')).toBe('Opções de download de E02, 99% baixado');
  });
});
