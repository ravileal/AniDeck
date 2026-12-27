import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactElement, ReactNode } from 'react';
import { TV_BREAKPOINTS, isAppRuntime } from './layout';
import './pullToRefresh.css';

/**
 * Spec 83 — pull-to-refresh for the mobile shell.
 *
 * The shell owns the gesture and the indicator; each mounted screen registers the reload of its
 * own data (`registerRefresh(handler)`), and the registration is removed on unmount (or replaced
 * when another screen mounts on the same shell). A gesture is accepted only when:
 *
 * - the viewport is mobile (`<= 640px`) or the app runtime (desktop mouse/keyboard never changes);
 * - no registered handler exists → the gesture does nothing visible;
 * - the touch target is not an editable field and there is no text selection;
 * - the active scrollport (`target` and its ancestors, plus the document) is at the top;
 * - the drag is predominantly vertical and downward.
 *
 * The pull follows the finger with resistance; crossing the threshold arms the release; releasing
 * calls the handler once while the indicator says «Atualizando…» until it settles (success or
 * failure — errors simply end the indicator; there is no blocking alert).
 */

export type RefreshHandler = () => Promise<void> | void;

export interface TvRefreshContextValue {
  /** Registers the mounted screen's reload; returns the unregister cleanup. */
  registerRefresh: (handler: RefreshHandler | null) => () => void;
}

/** Finger travel needed to arm the refresh. */
export const PULL_REFRESH_THRESHOLD_PX = 72;
/** Maximum distance the content shifts while pulling. */
export const PULL_REFRESH_MAX_PX = 96;
/** Fraction of the finger travel the content follows. */
export const PULL_REFRESH_RESISTANCE = 0.5;
/** Smallest vertical travel considered a pull. */
export const PULL_REFRESH_SLOP_PX = 8;

type RefreshPhase = 'idle' | 'pulling' | 'armed' | 'refreshing';

interface PullState {
  phase: RefreshPhase;
  distance: number;
  progress: number;
}

const IDLE: PullState = { phase: 'idle', distance: 0, progress: 0 };

const NOOP_REFRESH: TvRefreshContextValue = {
  registerRefresh: () => () => {},
};

const TvRefreshContext = createContext<TvRefreshContextValue>(NOOP_REFRESH);

/** The shell's refresh registration; outside the shell it is a safe no-op. */
export function useTvRefresh(): TvRefreshContextValue {
  return useContext(TvRefreshContext);
}

/**
 * Registers `handler` as the mounted screen's reload for as long as the screen is mounted. The
 * latest handler is read through a ref, so the registration is stable across re-renders.
 */
export function useTvRefreshHandler(handler: RefreshHandler): void {
  const { registerRefresh } = useTvRefresh();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => registerRefresh(() => handlerRef.current()), [registerRefresh]);
}

/** Whether the pull-to-refresh gesture is enabled for the current viewport/runtime. */
export function isPullRefreshEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  if (isAppRuntime()) return true;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(`(max-width: ${TV_BREAKPOINTS.mobileMax}px)`).matches;
  }
  return window.innerWidth <= TV_BREAKPOINTS.mobileMax;
}

interface TouchPoint {
  clientX: number;
  clientY: number;
}

const firstTouch = (event: TouchEvent): TouchPoint | null => {
  const list =
    event.touches !== undefined && event.touches.length > 0 ? event.touches : event.changedTouches;
  const touch = list?.[0];
  return touch === undefined || touch === null
    ? null
    : { clientX: touch.clientX, clientY: touch.clientY };
};

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

const isEditableTarget = (target: EventTarget | null): boolean => {
  const element = target instanceof Element ? target : null;
  if (element !== null && element.closest(EDITABLE_SELECTOR) !== null) return true;
  const selection = typeof window.getSelection === 'function' ? window.getSelection() : null;
  return selection !== null && selection.toString() !== '';
};

/** The scroll offset of the target's active scrollport: any scrolled ancestor or the document. */
const scrollOffsetOf = (target: EventTarget | null): number => {
  const doc = document.scrollingElement ?? document.documentElement;
  if ((doc?.scrollTop ?? 0) > 0) return doc.scrollTop;
  if (typeof window.scrollY === 'number' && window.scrollY > 0) return window.scrollY;
  let node: Element | null = target instanceof Element ? target : null;
  while (node !== null) {
    if (node instanceof HTMLElement && node.scrollTop > 0) return node.scrollTop;
    node = node.parentElement;
  }
  return 0;
};

const isAtScrollTop = (target: EventTarget | null): boolean => scrollOffsetOf(target) === 0;

interface Gesture {
  startX: number;
  startY: number;
  target: EventTarget | null;
}

const labelOf = (phase: RefreshPhase): string =>
  phase === 'refreshing'
    ? 'Atualizando…'
    : phase === 'armed'
      ? 'Solte para atualizar'
      : 'Puxe para atualizar';

export interface TvRefreshProviderProps {
  children?: ReactNode;
}

/**
 * The shell layer of the pull-to-refresh: gesture capture, registration context and the
 * accessible indicator (`role="status"` / `aria-live="polite"`). It paints the indicator as a
 * fixed overlay next to the shell's children and drives the content shift through the root's
 * `data-tv-refresh` / `--tv-refresh-pull` custom properties (idle clears both).
 */
export function TvRefreshProvider({ children }: TvRefreshProviderProps = {}): ReactElement | null {
  const [state, setState] = useState<PullState>(IDLE);
  const stateRef = useRef(state);
  const mounted = useRef(true);
  const gesture = useRef<Gesture | null>(null);
  const handlerRef = useRef<RefreshHandler | null>(null);

  const apply = useCallback((next: PullState): void => {
    stateRef.current = next;
    setState(next);
  }, []);

  const registerRefresh = useCallback((handler: RefreshHandler | null): (() => void) => {
    handlerRef.current = handler;
    return () => {
      if (handlerRef.current === handler) handlerRef.current = null;
    };
  }, []);
  const value = useMemo<TvRefreshContextValue>(() => ({ registerRefresh }), [registerRefresh]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--tv-refresh-pull', `${state.distance}px`);
    root.style.setProperty('--tv-refresh-progress', String(state.progress));
    if (state.phase === 'idle') delete root.dataset.tvRefresh;
    else root.dataset.tvRefresh = state.phase;
  }, [state]);

  useEffect(
    () => () => {
      const root = document.documentElement;
      delete root.dataset.tvRefresh;
      root.style.removeProperty('--tv-refresh-pull');
      root.style.removeProperty('--tv-refresh-progress');
    },
    [],
  );

  useEffect(() => {
    const cancelGesture = (): void => {
      gesture.current = null;
      if (stateRef.current.phase !== 'refreshing') apply(IDLE);
    };

    const onStart = (event: TouchEvent): void => {
      if ((event.touches?.length ?? 0) > 1) {
        cancelGesture();
        return;
      }
      if (!isPullRefreshEnabled() || handlerRef.current === null) return;
      if (stateRef.current.phase === 'refreshing' || gesture.current !== null) return;
      const touch = firstTouch(event);
      if (touch === null) return;
      if (isEditableTarget(event.target)) return;
      if (!isAtScrollTop(event.target)) return;
      gesture.current = { startX: touch.clientX, startY: touch.clientY, target: event.target };
    };

    const onMove = (event: TouchEvent): void => {
      const current = gesture.current;
      if (current === null) return;
      if (handlerRef.current === null) {
        cancelGesture();
        return;
      }
      if ((event.touches?.length ?? 0) > 1) {
        cancelGesture();
        return;
      }
      const touch = firstTouch(event);
      if (touch === null) return;
      const dx = touch.clientX - current.startX;
      const dy = touch.clientY - current.startY;
      if (dy <= 0) {
        if (dy < -PULL_REFRESH_SLOP_PX || Math.abs(dx) > PULL_REFRESH_SLOP_PX) cancelGesture();
        else if (stateRef.current.phase === 'pulling' || stateRef.current.phase === 'armed') {
          apply(IDLE);
        }
        return;
      }
      if (Math.abs(dx) > Math.abs(dy)) {
        cancelGesture();
        return;
      }
      if (!isAtScrollTop(current.target)) {
        cancelGesture();
        return;
      }
      if (dy < PULL_REFRESH_SLOP_PX) {
        if (stateRef.current.phase === 'pulling' || stateRef.current.phase === 'armed') {
          apply(IDLE);
        }
        return;
      }
      if (event.cancelable) event.preventDefault();
      const distance = Math.min(PULL_REFRESH_MAX_PX, dy * PULL_REFRESH_RESISTANCE);
      const progress = Math.min(1, dy / PULL_REFRESH_THRESHOLD_PX);
      apply({
        phase: dy >= PULL_REFRESH_THRESHOLD_PX ? 'armed' : 'pulling',
        distance,
        progress,
      });
    };

    const finishRefresh = (): void => {
      if (!mounted.current) return;
      if (stateRef.current.phase !== 'refreshing') return;
      apply(IDLE);
    };

    const onEnd = (event: TouchEvent): void => {
      if ((event.touches?.length ?? 0) > 0) {
        cancelGesture();
        return;
      }
      const current = gesture.current;
      if (current === null) return;
      gesture.current = null;
      if (stateRef.current.phase !== 'armed' || handlerRef.current === null) {
        apply(IDLE);
        return;
      }
      const handler = handlerRef.current;
      apply({ phase: 'refreshing', distance: 0, progress: 0 });
      let result: Promise<void> | void;
      try {
        result = handler();
      } catch {
        finishRefresh();
        return;
      }
      Promise.resolve(result)
        .catch(() => undefined)
        .then(finishRefresh);
    };

    const onCancel = (): void => {
      cancelGesture();
    };

    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onEnd, { passive: true });
    window.addEventListener('touchcancel', onCancel, { passive: true });
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onCancel);
    };
  }, [apply]);

  return (
    <TvRefreshContext.Provider value={value}>
      {state.phase === 'idle' ? null : (
        <div
          className="tv-refresh-indicator"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-tv-refresh-indicator
          data-phase={state.phase}
        >
          <span className="tv-refresh-spinner" aria-hidden="true" />
          <span className="tv-refresh-label">{labelOf(state.phase)}</span>
        </div>
      )}
      {children}
    </TvRefreshContext.Provider>
  );
}
