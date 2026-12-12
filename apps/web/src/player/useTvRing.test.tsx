import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTvRing } from './useTvRing';

/**
 * The ring's OSD behaviour (`useTvRing.ts`), measured without the library: a host box that paints
 * `.pl-stage` and the stops, and a counter on the `pointermove` the library reads as "viewer is
 * here".
 *
 * The regression: a 3 s `setInterval` woke the stage whenever focus was inside the host, which reset
 * the library's 5 s idle deadline forever, so the OSD never faded. The ring may only wake on real
 * viewer activity — the opening focus, a `focusin`, a key the policy consumes — never on a timer.
 */

type Rect = { x: number; y: number; width: number; height: number };

const rectOf = (rect: Rect): DOMRect =>
  ({
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    left: rect.x,
    top: rect.y,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
    toJSON: () => rect,
  }) as DOMRect;

/** A stop is a stop only when it is painted: jsdom has no layout, so the box is declared here. */
const paint = <T extends HTMLElement>(element: T, rect: Rect): T => {
  element.getClientRects = () => [rectOf(rect)] as unknown as DOMRectList;
  element.getBoundingClientRect = () => rectOf(rect);
  return element;
};

const playRect: Rect = { x: 112, y: 980, width: 56, height: 56 };

interface Fixture {
  host: HTMLDivElement;
  stage: HTMLDivElement;
  seek: HTMLButtonElement;
  row: HTMLButtonElement[];
  /** The action pills painted above the bar (skip intro / next episode). */
  pills: HTMLButtonElement[];
  play: HTMLButtonElement;
  fwd: HTMLButtonElement;
  moves: () => number;
  paintPlay: () => void;
}

const hosts: HTMLElement[] = [];

/** A host as the library paints it, with `.pl-stage` counting every wake. */
const buildHost = (options: { paintedPlay?: boolean; pills?: boolean } = {}): Fixture => {
  const host = document.createElement('div');
  const stage = document.createElement('div');
  stage.className = 'pl-stage';

  const controls = document.createElement('div');
  controls.className = 'pl-controls';
  const back = paint(document.createElement('button'), { x: 44, y: 980, width: 56, height: 56 });
  back.id = 'pl-back';
  const play = document.createElement('button');
  play.id = 'pl-play';
  const fwd = paint(document.createElement('button'), { x: 180, y: 980, width: 56, height: 56 });
  fwd.id = 'pl-fwd';
  controls.append(back, play, fwd);

  const seek = paint(document.createElement('button'), { x: 44, y: 919, width: 1832, height: 47 });
  seek.id = 'pl-seek';

  const pills: HTMLButtonElement[] = [];
  if (options.pills === true) {
    for (const [index, id] of ['seek-skip-intro', 'seek-next-episode'].entries()) {
      const pill = paint(document.createElement('button'), {
        x: 44 + index * 220,
        y: 862,
        width: 200,
        height: 44,
      });
      pill.id = id;
      pill.className = 'pl-pill';
      pills.push(pill);
    }
  }

  host.append(stage, seek, controls, ...pills);
  document.body.append(host);
  hosts.push(host);

  let playPainted = options.paintedPlay ?? true;
  const paintPlay = (): void => {
    if (playPainted) return;
    playPainted = true;
    paint(play, playRect);
  };
  if (playPainted) paint(play, playRect);
  else play.getClientRects = () => [] as unknown as DOMRectList;

  let count = 0;
  stage.addEventListener('pointermove', () => {
    count += 1;
  });
  return {
    host,
    stage,
    seek,
    row: [back, play, fwd],
    pills,
    play,
    fwd,
    moves: () => count,
    paintPlay,
  };
};

const mountRing = (
  fixture: Fixture,
): ReturnType<typeof renderHook<ReturnType<typeof useTvRing>, unknown>> =>
  renderHook(() => useTvRing({ current: fixture.host }, '1:2'));

afterEach(() => {
  vi.useRealTimers();
  for (const host of hosts.splice(0)) host.remove();
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
});

/**
 * Defeito 7 (run anime-tracker-ui-v6): o host lê as pílulas pintadas do DOM e entrega `↑` do slider
 * a elas; `↓` volta ao slider; OK segue para a lib (que clica no botão focado, uma vez).
 */
describe('useTvRing — the action pills above the bar', () => {
  it('moves seek → «Pular abertura» on ↑, back to the seek on ↓, and passes OK to the library', () => {
    const fixture = buildHost({ pills: true });
    const { result, unmount } = mountRing(fixture);

    act(() => {
      fixture.seek.focus();
    });

    // ANTES: o anel no slider, nenhuma pílula focada.
    expect(document.activeElement).toBe(fixture.seek);
    expect(fixture.pills.length).toBe(2);

    // DURANTE: ↑ consome a tecla e entrega o foco à ação preferida.
    act(() => {
      expect(result.current('ArrowUp')).toBe('consumed');
    });
    expect(document.activeElement).toBe(fixture.pills[0]);
    expect(document.activeElement).not.toBe(fixture.pills[1]);

    // DEPOIS: ↓ devolve ao slider; OK é da lib.
    act(() => {
      expect(result.current('ArrowDown')).toBe('consumed');
    });
    expect(document.activeElement).toBe(fixture.seek);
    act(() => {
      fixture.pills[0]?.focus();
    });
    expect(result.current('Enter')).toBe('pass');
    expect(document.activeElement).toBe(fixture.pills[0]);
    unmount();
  });

  it('without a painted pill, ↑ on the seek still clamps (no OSD hide, no focus lost)', () => {
    const fixture = buildHost();
    const { result, unmount } = mountRing(fixture);

    act(() => {
      fixture.seek.focus();
    });
    act(() => {
      expect(result.current('ArrowUp')).toBe('consumed');
    });
    expect(document.activeElement).toBe(fixture.seek);
    unmount();
  });
});

describe('useTvRing — the OSD deadline', () => {
  it('does not wake the stage on a timer while the ring sits on a stop', () => {
    vi.useFakeTimers();
    const fixture = buildHost();
    const { unmount } = mountRing(fixture);

    // ANTES: the opening focus is real activity, so the OSD gets its full deadline once.
    expect(document.activeElement).toBe(fixture.row[1]);
    const afterOpening = fixture.moves();
    expect(afterOpening).toBeGreaterThan(0);

    // DURANTE: ten seconds of silence, with the ring still on the play button.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    // DEPOIS: the library alone owns the idle deadline; the host did not reset it.
    expect(fixture.moves()).toBe(afterOpening);
    expect(document.activeElement).toBe(fixture.row[1]);
    unmount();
  });

  it('still wakes on a real focusin', () => {
    vi.useFakeTimers();
    const fixture = buildHost();
    const { unmount } = mountRing(fixture);
    const before = fixture.moves();

    act(() => {
      fixture.fwd.focus();
    });

    expect(document.activeElement).toBe(fixture.row[2]);
    expect(fixture.moves()).toBe(before + 1);
    unmount();
  });

  it('still wakes on a key the ring consumes, and not on one it passes', () => {
    vi.useFakeTimers();
    const fixture = buildHost();
    const { result, unmount } = mountRing(fixture);

    act(() => {
      fixture.seek.focus();
    });
    const before = fixture.moves();

    // A key the policy does not own keeps flowing to the library: no wake from the host.
    expect(result.current('ArrowLeft')).toBe('pass');
    expect(fixture.moves()).toBe(before);

    // The consumed key wakes once itself, and the focus it moves lands inside the host, which is
    // real activity too: two wakes, neither of them a timer.
    expect(result.current('ArrowDown')).toBe('consumed');
    expect(fixture.moves()).toBe(before + 2);
    expect(document.activeElement).toBe(fixture.row[2]);
    unmount();
  });

  it('applies the opening focus once the play button is painted, and disconnects the observer', async () => {
    vi.useFakeTimers();
    const fixture = buildHost({ paintedPlay: false });
    const { unmount } = mountRing(fixture);

    // The library paints its chrome hidden: no ring yet, and no wake.
    expect(document.activeElement).not.toBe(fixture.row[1]);
    expect(fixture.moves()).toBe(0);

    act(() => {
      fixture.paintPlay();
      fixture.host.setAttribute('data-revealed', 'true');
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.activeElement).toBe(fixture.row[1]);
    expect(fixture.moves()).toBeGreaterThan(0);

    unmount();
    fixture.play.blur();
    const afterUnmount = fixture.moves();

    // A late mutation must not refocus: cleanup closed the observer with the effect.
    act(() => {
      fixture.host.setAttribute('data-revealed', 'late');
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.activeElement).not.toBe(fixture.row[1]);
    expect(fixture.moves()).toBe(afterUnmount);
  });

  it('leaves no repeating wake or listener behind on unmount', () => {
    vi.useFakeTimers();
    const fixture = buildHost();
    const { unmount } = mountRing(fixture);
    const afterOpening = fixture.moves();

    unmount();

    act(() => {
      vi.advanceTimersByTime(60_000);
      fixture.fwd.focus();
    });

    expect(fixture.moves()).toBe(afterOpening);
  });

  it('stays idle when the route has nothing to mount', () => {
    vi.useFakeTimers();
    const fixture = buildHost();
    const { unmount } = renderHook(() => useTvRing({ current: fixture.host }, null));

    expect(document.activeElement).not.toBe(fixture.row[1]);
    expect(fixture.moves()).toBe(0);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(fixture.moves()).toBe(0);
    unmount();
  });
});
