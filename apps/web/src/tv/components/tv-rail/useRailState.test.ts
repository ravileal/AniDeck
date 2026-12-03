import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useRailState } from './useRailState';

/**
 * The rail's collapse is the moment it hands the ring back: Escape on an empty search field closes
 * the rail and unmounts the input, and the wall's painted card must take the browser's focus — the
 * measured bug was the ring painting a card while `document.activeElement` sat on `<body>`.
 */

afterEach(() => {
  document.body.innerHTML = '';
});

const paintedCard = (): HTMLButtonElement => {
  const card = document.createElement('button');
  card.setAttribute('type', 'button');
  card.setAttribute('data-tv-card', '');
  card.setAttribute('data-card-id', 'library:series:3');
  card.setAttribute('data-focused', 'true');
  document.body.appendChild(card);
  return card;
};

describe('useRailState', () => {
  it('leaves the browser focus on the card the wall paints', () => {
    const card = paintedCard();
    const { result } = renderHook(() => useRailState());

    result.current.collapse();
    expect(document.activeElement).toBe(card);
  });

  it('does not steal the focus when nothing is painted', () => {
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    const { result } = renderHook(() => useRailState());

    result.current.collapse();
    expect(document.activeElement).toBe(field);
  });
});
