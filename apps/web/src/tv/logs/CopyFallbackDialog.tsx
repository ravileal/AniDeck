import { useEffect, useRef } from 'react';
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';

/**
 * Manual copy fallback: a focus-managed dialog with the exported text selected in a readonly
 * textarea, announced as a modal, closable with Fechar or Escape. Focus returns through onClose.
 */
export function CopyFallbackDialog({
  text,
  onClose,
}: {
  text: string;
  onClose: () => void;
}): ReactElement | null {
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const area = textareaRef.current;
    if (area === null) return;
    area.focus();
    area.select();
    area.setSelectionRange(0, area.value.length);
  }, [text]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const focusable = [
        ...dialog.querySelectorAll<HTMLElement>('textarea, button:not([disabled])'),
      ];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="tv-logs-copy-overlay">
      <div
        className="tv-logs-copy-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tv-logs-copy-title"
        aria-describedby="tv-logs-copy-desc"
        ref={dialogRef}
      >
        <h2 className="tv-logs-copy-title" id="tv-logs-copy-title">
          Copiar Logs manualmente
        </h2>
        <p className="tv-logs-copy-desc" id="tv-logs-copy-desc">
          Não foi possível copiar automaticamente. Selecione o texto e copie.
        </p>
        <textarea
          className="tv-logs-copy-textarea"
          ref={textareaRef}
          readOnly
          aria-label="Logs para copiar"
          value={text}
          rows={12}
          spellCheck={false}
        />
        <div className="tv-logs-copy-actions">
          <button type="button" className="tv-logs-action" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
