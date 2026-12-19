/**
 * Clipboard write with a legacy fallback for non-secure contexts (HTTP/LAN/mobile) where
 * `navigator.clipboard` is absent or rejects. Never throws and never logs the copied text.
 */

const copyViaExecCommand = (text: string): boolean => {
  if (typeof document === 'undefined' || document.body === null) return false;
  if (typeof document.execCommand !== 'function') return false;

  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.setAttribute('aria-label', 'Logs para copiar');
  textarea.setAttribute('tabindex', '-1');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  document.body.appendChild(textarea);

  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    textarea.remove();
    try {
      previous?.focus({ preventScroll: true });
    } catch {
      // The previous element may have been removed while copying; nothing else to restore.
    }
  }
};

/** Tries the async Clipboard API, then the hidden-textarea `execCommand('copy')` fallback. */
export const copyTextToClipboard = async (text: string): Promise<boolean> => {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard !== undefined &&
      navigator.clipboard !== null &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied / insecure context: continue with the legacy path below.
  }
  return copyViaExecCommand(text);
};
