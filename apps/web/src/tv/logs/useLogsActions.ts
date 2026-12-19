import { useCallback, useRef, useState } from 'react';
import { fetchLogsExport } from '../../api/logs';
import { copyTextToClipboard } from './clipboard';
import type { LogsFiltersDTO } from '../../api/types';

export const COPY_SUCCESS_MESSAGE = 'Logs copiados!';
export const COPY_ERROR_MESSAGE = 'Não foi possível copiar os logs.';
export const COPY_FALLBACK_MESSAGE =
  'Não foi possível copiar automaticamente. Selecione o texto e copie.';
export const EXPORT_ERROR_MESSAGE = 'Não foi possível exportar os logs.';
export const EXPORT_FILENAME = 'anideck-logs.log';

export interface LogsActions {
  copyBusy: boolean;
  exportBusy: boolean;
  feedback: string;
  copyFallbackText: string | null;
  copyLogs: () => Promise<void>;
  closeCopyFallback: () => void;
  exportLogs: () => Promise<void>;
}

/**
 * "Copiar Logs" and "Exportar arquivo .log": both always read `/api/v1/logs/export` with the
 * current filters; neither scrapes the DOM nor mutates the hub. Double clicks are ignored while a
 * request is in flight, and copy feedback is announced through `aria-live` by the screen.
 */
export function useLogsActions(filters: LogsFiltersDTO): LogsActions {
  const [copyBusy, setCopyBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [copyFallbackText, setCopyFallbackText] = useState<string | null>(null);
  const copyLock = useRef(false);
  const exportLock = useRef(false);

  const copyLogs = useCallback(async (): Promise<void> => {
    if (copyLock.current) return;
    copyLock.current = true;
    setCopyBusy(true);
    setFeedback('');
    setCopyFallbackText(null);
    try {
      const text = await fetchLogsExport(filters);
      const value = typeof text === 'string' ? text : '';
      const copied = await copyTextToClipboard(value);
      if (copied) {
        setFeedback(COPY_SUCCESS_MESSAGE);
      } else {
        setCopyFallbackText(value);
        setFeedback(COPY_FALLBACK_MESSAGE);
      }
    } catch {
      setFeedback(COPY_ERROR_MESSAGE);
    } finally {
      copyLock.current = false;
      setCopyBusy(false);
    }
  }, [filters]);

  const exportLogs = useCallback(async (): Promise<void> => {
    if (exportLock.current) return;
    exportLock.current = true;
    setExportBusy(true);
    try {
      const text = await fetchLogsExport(filters);
      const blob = new Blob([typeof text === 'string' ? text : ''], {
        type: 'text/plain;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = EXPORT_FILENAME;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch {
      setFeedback(EXPORT_ERROR_MESSAGE);
    } finally {
      exportLock.current = false;
      setExportBusy(false);
    }
  }, [filters]);

  const closeCopyFallback = useCallback((): void => {
    setCopyFallbackText(null);
    setFeedback((current) => (current === COPY_FALLBACK_MESSAGE ? '' : current));
  }, []);

  return {
    copyBusy,
    exportBusy,
    feedback,
    copyFallbackText,
    copyLogs,
    closeCopyFallback,
    exportLogs,
  };
}
