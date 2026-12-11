/**
 * Scroll an in-page section target into view WITHOUT moving the document.
 *
 * Native `scrollIntoView` scrolls every scrollable ancestor — and on a phone browser the
 * document is one of them: `100vh` there is taller than the visible viewport (the browser
 * bars), so the document becomes scrollable and the shell itself slides up, bar first. The
 * target lives inside the screen's own scroller (`.tv-home`), so measure the delta against
 * that scroller's box and its scroll-padding, and move only it. The native call remains as
 * the fallback for a target with no scroller ancestor.
 */
export function scrollSectionTarget(target: Element): void {
  const candidate = target.closest('.tv-home');
  if (candidate instanceof HTMLElement) {
    const delta = target.getBoundingClientRect().top - candidate.getBoundingClientRect().top;
    const paddingTop = Number.parseFloat(getComputedStyle(candidate).scrollPaddingTop) || 0;
    candidate.scrollTop += delta - paddingTop;
    return;
  }
  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ block: 'start' });
  }
}
