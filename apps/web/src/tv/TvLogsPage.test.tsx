import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import logsFixture from './logs/__fixtures__/logs-page.json';
import type { LogsPageDTO, LogsStatusDTO } from '../api/types';
import {
  FakeEventSource,
  lastSource,
  resetFakeEventSource,
  sourceCount,
} from '../test/fakeEventSource';
import { TvLogsPage } from './TvLogsPage';
import { formatLogLine } from './logs/logsModel';
import { LogsErrorBoundary } from './logs/LogsErrorBoundary';
import { TvRefreshProvider } from './pullToRefresh';
import {
  pullToRefreshForTests,
  resetPullRefreshViewport,
  setMobileViewportForPullRefresh,
} from '../test/pullToRefreshGesture';

/**
 * Spec 56 component checklist (AGENTS-DEVELOPMENT 16 items). Item 12 (real layout) is measured in
 * Chromium by `tests/visual/logs.spec.ts`; every other item is pinned here. Item 11 covers the
 * observable classes/data attributes and the shipped CSS; the screen declares no animation, so the
 * reduced-motion clause is not applicable and is declared in the spec/TODO.
 */

const FIXTURE = logsFixture as unknown as LogsPageDTO;
const STATUS: LogsStatusDTO = {
  live: true,
  uptime_s: 15120,
  version: '1.4.2',
  checked_at: '2026-12-18T17:12:20.000Z',
};
const EXPORT_TEXT = '[2026-12-18T17:12:01.123Z] [SYSTEM] INFO api iniciada na porta 8481\n';

interface FetchCall {
  url: string;
  method: string;
}

type FetchHandler = (url: URL, init?: RequestInit) => Promise<Response> | Response;

const jsonResponse = (body: unknown, status = 200): Response => {
  const raw = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => raw,
  } as unknown as Response;
};

const textResponse = (body: string, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'text/plain; charset=utf-8' }),
    text: async () => body,
  }) as unknown as Response;

const stubFetch = (
  handler: FetchHandler,
): { calls: FetchCall[]; mock: ReturnType<typeof vi.fn> } => {
  const calls: FetchCall[] = [];
  const mock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: (init?.method ?? 'GET').toUpperCase() });
    return Promise.resolve(handler(new URL(url, 'http://localhost'), init));
  });
  vi.stubGlobal('fetch', mock);
  return { calls, mock };
};

const defaultHandler =
  (overrides: { page?: unknown; status?: unknown; exportText?: string } = {}): FetchHandler =>
  (url) => {
    if (url.pathname === '/api/v1/logs/status') {
      return jsonResponse(overrides.status ?? STATUS);
    }
    if (url.pathname === '/api/v1/logs/export')
      return textResponse(overrides.exportText ?? EXPORT_TEXT);
    if (url.pathname === '/api/v1/logs') return jsonResponse(overrides.page ?? FIXTURE);
    return jsonResponse({ error: 'not_found' }, 404);
  };

const deferred = <T,>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const callsTo = (calls: FetchCall[], path: string): FetchCall[] =>
  calls.filter((call) => new URL(call.url, 'http://localhost').pathname === path);

const logCalls = (calls: FetchCall[]): FetchCall[] => callsTo(calls, '/api/v1/logs');

const waitForLogCall = async (
  calls: FetchCall[],
  predicate: (url: URL) => boolean,
): Promise<void> => {
  await waitFor(() =>
    expect(logCalls(calls).some((call) => predicate(new URL(call.url, 'http://localhost')))).toBe(
      true,
    ),
  );
};

const readLocal = (paths: readonly string[]): string => {
  const path = paths
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate));
  return path === undefined ? '' : readFileSync(path, 'utf8');
};

const stubExecCommand = (impl?: () => boolean): void => {
  const target = document as Document & { execCommand?: unknown };
  if (impl === undefined) {
    Reflect.deleteProperty(target, 'execCommand');
    return;
  }
  target.execCommand = vi.fn(impl);
};

const stubMissingClipboard = (): void => {
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
};

beforeEach(() => {
  resetFakeEventSource();
  vi.stubGlobal('EventSource', FakeEventSource);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

afterEach(() => {
  resetPullRefreshViewport();
  cleanup();
  stubExecCommand(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const renderLogs = (): void => {
  render(<TvLogsPage />);
};

const waitForLoaded = async (): Promise<void> => {
  await screen.findByText(/api iniciada na porta 8481/);
};

describe('item 1/2/14/15 — render, variants and backend fixture', () => {
  it('renders the fixture contract: sidebar, title, pill, uptime, filters, mono lines and footer', async () => {
    const { calls } = stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();

    expect(screen.getByRole('heading', { level: 1, name: 'Logs do Sistema' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Logs do Sistema' }).getAttribute('aria-current'),
    ).toBe('page');
    expect(screen.getByRole('button', { name: 'Copiar Logs' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Exportar arquivo .log' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Limpar console' })).toBeTruthy();
    expect(screen.getByText('Uptime 04h 12m')).toBeTruthy();
    expect(screen.getByPlaceholderText('Buscar nos logs...')).toBeTruthy();

    const tabs = within(screen.getByRole('group', { name: 'Filtrar por nível' }));
    for (const label of ['Todos', 'INFO', 'WARN', 'ERROR', 'DEBUG']) {
      expect(tabs.getByRole('button', { name: label })).toBeTruthy();
    }
    expect(tabs.getByRole('button', { name: 'Todos' }).getAttribute('aria-pressed')).toBe('true');

    const select = screen.getByLabelText('Módulo') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual([
      'Todos os módulos',
      'downloader',
      'importer',
      'player',
      'system',
    ]);
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      '',
      'downloader',
      'importer',
      'player',
      'system',
    ]);

    const lines = screen.getAllByText(/\[SYSTEM\]|\bDOWNLOADER\b|\bIMPORTER\b|\bPLAYER\b/);
    expect(lines.length).toBeGreaterThanOrEqual(6);
    expect(screen.getByText('arquivo importado para a biblioteca')).toBeTruthy();
    expect(screen.getByText(/torrent sem peers saudáveis/)).toBeTruthy();
    expect(screen.getByText('falha ao ler metadados do episodio')).toBeTruthy();
    expect(screen.getByText('sessao de playback criada')).toBeTruthy();
    expect(screen.getByText(/Total: 1\.842 eventos • Auto-scroll ativo/)).toBeTruthy();
    expect((screen.getByLabelText('Auto-scroll') as HTMLInputElement).checked).toBe(true);

    await waitFor(() => expect(sourceCount()).toBe(1));
    expect(lastSource().url).toContain('/api/v1/logs/stream?');
    expect(new URL(lastSource().url, 'http://localhost').searchParams.has('order')).toBe(false);
    expect(lastSource().url).toContain('after=1006');
    expect(callsTo(calls, '/api/v1/logs/status')).toHaveLength(1);
  });

  it('renders separate line spans with contiguous textContent and the sidebar heading', async () => {
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    const firstLine = document.querySelector<HTMLElement>('.tv-logs-line')!;
    expect(firstLine.querySelector('.tv-logs-line-prefix')!.textContent).toMatch(
      /^\[\d{2}:\d{2}:\d{2}\] \[SYSTEM\]$/,
    );
    expect(firstLine.querySelector('.tv-logs-line-level')!.textContent).toBe('INFO');
    expect(firstLine.querySelector('.tv-logs-line-message')!.textContent).toBe(
      'api iniciada na porta 8481',
    );
    expect(firstLine.querySelector('.tv-logs-line-text')!.textContent).toBe(
      formatLogLine(FIXTURE.logs[0]!),
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Configurações' })).toBeTruthy();
  });

  it('shows Conectando…, Reconectando…, Offline and Uptime — on the non-live variants', async () => {
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    expect(screen.getByText('Conectando…')).toBeTruthy();
    expect(screen.queryByText(/Em tempo real/)).toBeNull();

    act(() => lastSource().emit('ready', { cursor: 1006 }));
    expect(await screen.findByText(/Em tempo real • Ativo/)).toBeTruthy();
    expect(screen.queryByText(/Conectando…/)).toBeNull();

    act(() => lastSource().emitRaw('error', JSON.stringify({ error: 'db_error' })));
    expect(await screen.findByText('Reconectando…')).toBeTruthy();
    expect(screen.queryByText(/Em tempo real/)).toBeNull();
  });

  it('shows Offline and Uptime — when the status probe is down or malformed', async () => {
    stubFetch(defaultHandler({ status: { live: false, uptime_s: null, version: null } }));
    renderLogs();
    await waitForLoaded();
    expect(await screen.findByText('Offline')).toBeTruthy();
    expect(screen.getByText('Uptime —')).toBeTruthy();
    expect(screen.queryByText(/Em tempo real/)).toBeNull();
  });

  it('item 3 — does not hardcode modules or show inputs outside the described controls', async () => {
    stubFetch(
      defaultHandler({
        page: { logs: [], next_cursor: null, total: 0, order: 'asc', modules: ['custom'] },
      }),
    );
    renderLogs();
    await screen.findByText('Nenhum log encontrado.');
    const select = screen.getByLabelText('Módulo') as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value)).toEqual(['', 'custom']);
    expect(screen.queryByRole('button', { name: 'Biblioteca' })).toBeNull();
    expect(screen.queryByText(/Em tempo real/)).toBeNull();
  });
});

describe('item 4/5/6 — interaction, repetition guard and internal UI state', () => {
  it('selects level and module filters, sending raw module value and reloading from zero', async () => {
    const { calls } = stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();

    fireEvent.click(screen.getByRole('button', { name: 'WARN' }));
    await waitForLogCall(calls, (url) => url.searchParams.get('level') === 'warn');
    expect(screen.getByRole('button', { name: 'WARN' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Todos' }).getAttribute('aria-pressed')).toBe(
      'false',
    );

    fireEvent.change(screen.getByLabelText('Módulo'), { target: { value: 'downloader' } });
    await waitForLogCall(calls, (url) => url.searchParams.get('module') === 'downloader');
    const last = new URL(logCalls(calls).at(-1)!.url, 'http://localhost');
    expect(last.searchParams.get('level')).toBe('warn');
    expect(last.searchParams.get('module')).toBe('downloader');
    expect(last.searchParams.get('order')).toBe('asc');
    expect(last.searchParams.get('service')).toBeNull();
  });

  it('debounces search to one request per settled term (no duplicate calls)', async () => {
    const { calls } = stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();

    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'ep' } });
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'episodio' } });
    await waitForLogCall(calls, (url) => url.searchParams.get('q') === 'episodio');
    const withQ = logCalls(calls).filter((call) =>
      new URL(call.url, 'http://localhost').searchParams.has('q'),
    );
    expect(withQ).toHaveLength(1);
    expect(new URL(withQ[0]!.url, 'http://localhost').searchParams.get('q')).toBe('episodio');
  });

  it('toggles auto-scroll state: footer copy and checkbox drive scroll behavior', async () => {
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    const checkbox = screen.getByLabelText('Auto-scroll') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    expect(screen.getByText(/Auto-scroll ativo/)).toBeTruthy();
    expect(screen.queryByText(/Auto-scroll pausado/)).toBeNull();

    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
    expect(screen.getByText(/Auto-scroll pausado/)).toBeTruthy();
    expect(screen.queryByText(/Auto-scroll ativo/)).toBeNull();

    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    expect(screen.getByText(/Auto-scroll ativo/)).toBeTruthy();
  });

  it('clears only the local console, keeps the stream open and never calls a mutating route', async () => {
    const { calls } = stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    act(() => lastSource().emit('ready', { cursor: 1006 }));

    fireEvent.click(screen.getByRole('button', { name: 'Limpar console' }));
    expect(screen.queryByText(/api iniciada na porta 8481/)).toBeNull();
    expect(screen.getByText('Console limpo — aguardando novos logs.')).toBeTruthy();
    expect(lastSource().closed).toBe(false);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);

    act(() =>
      lastSource().emit('log', {
        id: 2000,
        ts: '2026-12-18T17:20:00.000Z',
        module: 'system',
        level: 'info',
        message: 'novo depois de limpar',
        attrs: {},
      }),
    );
    expect(await screen.findByText(/novo depois de limpar/)).toBeTruthy();
    expect(screen.queryByText(/api iniciada na porta 8481/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'INFO' }));
    await waitForLogCall(calls, (url) => url.searchParams.get('level') === 'info');
    await screen.findByText(/api iniciada na porta 8481/);
    expect(calls.filter((call) => call.method !== 'GET')).toHaveLength(0);
  });

  it('copies through the export endpoint with current filters and guards a double click', async () => {
    const pending = deferred<Response>();
    const { calls } = stubFetch((url) => {
      if (url.pathname === '/api/v1/logs/export') return pending.promise;
      return defaultHandler()(url);
    });
    renderLogs();
    await waitForLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'ERROR' }));
    await waitForLogCall(calls, (url) => url.searchParams.get('level') === 'error');

    const copy = screen.getByRole('button', { name: 'Copiar Logs' });
    fireEvent.click(copy);
    fireEvent.click(copy);
    await waitFor(() => expect(callsTo(calls, '/api/v1/logs/export')).toHaveLength(1));
    expect(copy.getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByText('Logs copiados!')).toBeNull();

    await act(async () => {
      pending.resolve(textResponse(EXPORT_TEXT));
    });
    expect(await screen.findByText('Logs copiados!')).toBeTruthy();
    expect(copy.getAttribute('aria-busy')).toBe('false');
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(EXPORT_TEXT);
    const exportUrl = new URL(callsTo(calls, '/api/v1/logs/export')[0]!.url, 'http://localhost');
    expect(exportUrl.searchParams.get('level')).toBe('error');
    expect(exportUrl.searchParams.get('order')).toBe('asc');
  });

  it('announces a copy failure and does not touch the clipboard', async () => {
    stubFetch((url) => {
      if (url.pathname === '/api/v1/logs/export') {
        return jsonResponse({ error: 'logs_unavailable' }, 503);
      }
      return defaultHandler()(url);
    });
    renderLogs();
    await waitForLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar Logs' }));
    expect(await screen.findByText('Não foi possível copiar os logs.')).toBeTruthy();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('falls back to execCommand when clipboard rejects, succeeds and guards a double click', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const exec = vi.fn(() => true);
    stubExecCommand(exec);
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    const copy = screen.getByRole('button', { name: 'Copiar Logs' });
    fireEvent.click(copy);
    fireEvent.click(copy);
    expect(await screen.findByText('Logs copiados!')).toBeTruthy();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('copies through execCommand when navigator.clipboard is absent', async () => {
    stubMissingClipboard();
    const exec = vi.fn(() => true);
    stubExecCommand(exec);
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Copiar Logs' }));
    expect(await screen.findByText('Logs copiados!')).toBeTruthy();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('opens the accessible manual dialog when clipboard and execCommand both fail', async () => {
    stubMissingClipboard();
    stubExecCommand(() => false);
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    const copy = screen.getByRole('button', { name: 'Copiar Logs' });
    fireEvent.click(copy);
    const dialog = await screen.findByRole('dialog', { name: 'Copiar Logs manualmente' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(
      within(dialog).getByText(
        'Não foi possível copiar automaticamente. Selecione o texto e copie.',
      ),
    ).toBeTruthy();
    const area = within(dialog).getByLabelText('Logs para copiar') as HTMLTextAreaElement;
    expect(area.value).toBe(EXPORT_TEXT);
    expect(area.readOnly).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(area));
    expect(area.selectionStart).toBe(0);
    expect(area.selectionEnd).toBe(EXPORT_TEXT.length);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(copy);
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('opens the manual dialog when execCommand throws and closes with Escape', async () => {
    stubMissingClipboard();
    stubExecCommand(() => {
      throw new Error('copy blocked');
    });
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    const copy = screen.getByRole('button', { name: 'Copiar Logs' });
    fireEvent.click(copy);
    const dialog = await screen.findByRole('dialog', { name: 'Copiar Logs manualmente' });
    expect(within(dialog).getByLabelText('Logs para copiar')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(copy);
    expect(stubExecCommand).toBeTruthy();
  });

  it('reopens the manual fallback with the same exported text after closing', async () => {
    stubMissingClipboard();
    stubExecCommand(() => false);
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    const copy = screen.getByRole('button', { name: 'Copiar Logs' });
    fireEvent.click(copy);
    let dialog = await screen.findByRole('dialog', { name: 'Copiar Logs manualmente' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(copy);
    dialog = await screen.findByRole('dialog', { name: 'Copiar Logs manualmente' });
    expect((within(dialog).getByLabelText('Logs para copiar') as HTMLTextAreaElement).value).toBe(
      EXPORT_TEXT,
    );
  });

  it('announces an export failure without creating a blob or clicking an anchor', async () => {
    stubFetch((url) => {
      if (url.pathname === '/api/v1/logs/export') {
        return jsonResponse({ error: 'logs_upstream_error' }, 502);
      }
      return defaultHandler()(url);
    });
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:nope');
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    renderLogs();
    await waitForLoaded();
    const button = screen.getByRole('button', { name: 'Exportar arquivo .log' });
    fireEvent.click(button);
    expect(await screen.findByText('Não foi possível exportar os logs.')).toBeTruthy();
    expect(createUrl).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(button.getAttribute('aria-busy')).toBe('false');
  });

  it('ignores repeated stream ids without inflating total', async () => {
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    act(() => lastSource().emit('ready', { cursor: 1006 }));

    // Duplicate of a row already in the fixture page: no new line, no total bump.
    act(() => lastSource().emit('log', { ...FIXTURE.logs[5], message: 'repetido' }));
    expect(document.querySelectorAll('.tv-logs-line')).toHaveLength(6);
    expect(screen.getByText(/Total: 1\.842 eventos/)).toBeTruthy();
    expect(screen.queryByText(/repetido/)).toBeNull();

    // New row appends and counts once; a replay of the same id is discarded.
    act(() => lastSource().emit('log', { ...FIXTURE.logs[5], id: 1007, message: 'ao vivo' }));
    expect(await screen.findByText(/ao vivo/)).toBeTruthy();
    expect(document.querySelectorAll('.tv-logs-line')).toHaveLength(7);
    expect(screen.getByText(/Total: 1\.843 eventos/)).toBeTruthy();
    act(() => lastSource().emit('log', { ...FIXTURE.logs[5], id: 1007, message: 'ao vivo' }));
    expect(document.querySelectorAll('.tv-logs-line')).toHaveLength(7);
    expect(screen.getAllByText(/ao vivo/)).toHaveLength(1);
    expect(screen.getByText(/Total: 1\.843 eventos/)).toBeTruthy();
  });

  it('reconnects using the updated cursor without duplicating or inflating total', async () => {
    const { calls } = stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    act(() => lastSource().emit('ready', { cursor: 1006 }));
    act(() => lastSource().emit('log', { ...FIXTURE.logs[5], id: 1007, message: 'ao vivo' }));
    expect(await screen.findByText(/ao vivo/)).toBeTruthy();
    const first = lastSource();
    act(() => first.emit('error'));
    expect(await screen.findByText('Reconectando…')).toBeTruthy();
    await waitFor(() => expect(sourceCount()).toBe(2), { timeout: 3000 });
    const second = lastSource();
    expect(first.closed).toBe(true);
    expect(second.url).toContain('after=1007');
    act(() => second.emit('ready', { cursor: 1007 }));
    act(() => second.emit('log', { ...FIXTURE.logs[5], id: 1007, message: 'ao vivo' }));
    expect(document.querySelectorAll('.tv-logs-line')).toHaveLength(7);
    expect(screen.getByText(/Total: 1\.843 eventos/)).toBeTruthy();
    act(() => second.emit('log', { ...FIXTURE.logs[5], id: 1008, message: 'depois da reconexão' }));
    expect(await screen.findByText(/depois da reconexão/)).toBeTruthy();
    expect(document.querySelectorAll('.tv-logs-line')).toHaveLength(8);
    expect(screen.getByText(/Total: 1\.844 eventos/)).toBeTruthy();
    expect(
      new URL(callsTo(calls, '/api/v1/logs')[0]!.url, 'http://localhost').searchParams.get('order'),
    ).toBe('asc');
  });

  it('exports a blob named anideck-logs.log through the export endpoint and guards repetition', async () => {
    const pending = deferred<Response>();
    const { calls } = stubFetch((url) => {
      if (url.pathname === '/api/v1/logs/export') return pending.promise;
      return defaultHandler()(url);
    });
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:logs-1');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    let clicked: { download: string; href: string } | null = null;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked = { download: this.download, href: this.href };
    });

    renderLogs();
    await waitForLoaded();
    const button = screen.getByRole('button', { name: 'Exportar arquivo .log' });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(callsTo(calls, '/api/v1/logs/export')).toHaveLength(1));
    expect(button.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      pending.resolve(textResponse(EXPORT_TEXT));
    });
    await waitFor(() => expect(clicked).not.toBeNull());
    expect(createUrl).toHaveBeenCalledTimes(1);
    const blob = createUrl.mock.calls[0]?.[0] as Blob;
    expect(blob.type).toBe('text/plain;charset=utf-8');
    const blobText = await new Promise<string>((resolveText) => {
      const reader = new FileReader();
      reader.onload = () => resolveText(String(reader.result));
      reader.readAsText(blob);
    });
    expect(blobText).toBe(EXPORT_TEXT);
    expect(clicked).toEqual({ download: 'anideck-logs.log', href: 'blob:logs-1' });
    expect(revokeUrl).toHaveBeenCalledWith('blob:logs-1');
    expect(button.getAttribute('aria-busy')).toBe('false');
  });
});

describe('item 7/8/9 — transitions, async lifecycle and degraded data', () => {
  it('measures loading -> error -> retry loading -> success with positive and negative checks', async () => {
    const retryPending = deferred<Response>();
    let logAttempts = 0;
    const { calls } = stubFetch((url) => {
      if (url.pathname === '/api/v1/logs') {
        logAttempts += 1;
        if (logAttempts === 1) {
          return jsonResponse(
            { error: 'logs_unavailable', message: 'Logs are not configured on this api' },
            503,
          );
        }
        return retryPending.promise;
      }
      return defaultHandler()(url);
    });
    renderLogs();
    // BEFORE: while the first list read is pending, loading copy exists and no log line exists.
    await screen.findByText('Carregando logs…');
    expect(screen.queryByText(/api iniciada na porta 8481/)).toBeNull();

    // DURING/ERROR: the 503 renders a pt-BR alert + retry; loading copy and English text disappear.
    expect(
      await screen.findByText(
        'Logs indisponíveis: o token de acesso aos logs não está configurado na API.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Logs are not configured/)).toBeNull();
    expect(screen.queryByText('Carregando logs…')).toBeNull();
    const retry = screen.getByRole('button', { name: 'Tentar novamente' });
    fireEvent.click(retry);
    await screen.findByText('Carregando logs…');
    expect(screen.queryByText(/api iniciada na porta 8481/)).toBeNull();

    // AFTER: retry resolves with the fixture; error disappears and the list paints.
    await act(async () => retryPending.resolve(jsonResponse(FIXTURE)));
    await screen.findByText(/api iniciada na porta 8481/);
    expect(screen.queryByText(/Logs indisponíveis/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
    expect(logCalls(calls)).toHaveLength(2);
  });

  it('ignores a stale response when filters change before the old read resolves', async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    let count = 0;
    stubFetch((url) => {
      if (url.pathname === '/api/v1/logs') {
        count += 1;
        return count === 1 ? first.promise : second.promise;
      }
      return defaultHandler()(url);
    });
    renderLogs();
    await waitFor(() => expect(count).toBe(1));
    fireEvent.change(screen.getByLabelText('Buscar'), { target: { value: 'erro' } });
    await waitFor(() => expect(count).toBe(2), { timeout: 2000 });

    const newer = {
      ...FIXTURE,
      logs: [{ ...FIXTURE.logs[0], id: 3000, message: 'resposta nova' }],
      total: 1,
    };
    await act(async () => second.resolve(jsonResponse(newer)));
    await screen.findByText(/resposta nova/);
    expect(screen.queryByText(/api iniciada na porta 8481/)).toBeNull();

    const older = {
      ...FIXTURE,
      logs: [{ ...FIXTURE.logs[0], id: 3001, message: 'resposta velha' }],
      total: 1,
    };
    await act(async () => first.resolve(jsonResponse(older)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/resposta velha/)).toBeNull();
    expect(screen.getByText(/resposta nova/)).toBeTruthy();
  });

  it('survives degraded payloads: missing logs, null fields, invalid attrs and bad status/frames', async () => {
    stubFetch(
      defaultHandler({
        page: {
          logs: [
            {
              id: 1,
              ts: null,
              module: null,
              level: null,
              message: null,
              attrs: 'not-an-object',
            },
          ],
          modules: null,
          total: 'oops',
        },
        status: {},
      }),
    );
    renderLogs();
    await waitFor(() => expect(document.querySelectorAll('.tv-logs-line')).toHaveLength(1));
    expect(document.querySelector('.tv-logs-line')?.textContent).toContain('[SYSTEM] INFO');
    expect(screen.getByText(/Total: 1 eventos/)).toBeTruthy();
    act(() => lastSource().emitRaw('log', '{broken'));
    act(() => lastSource().emit('log', { id: 2, message: 'degradado tambem' }));
    expect(await screen.findByText(/degradado tambem/)).toBeTruthy();
    expect(screen.getByText('Offline')).toBeTruthy();
  });
});

describe('item 10/11/13/16 — accessibility, observable styles, boundary, determinism', () => {
  it('exposes labels/roles, aria-live regions and keyboard-focusable controls', async () => {
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();

    expect(screen.getByRole('log', { name: 'Linhas de log' })).toBeTruthy();
    const logRegion = screen.getByRole('log', { name: 'Linhas de log' });
    expect(logRegion.getAttribute('aria-live')).toBe('polite');
    expect(logRegion.getAttribute('tabindex')).toBe('0');
    expect(screen.getByLabelText('Módulo')).toBeTruthy();
    expect(screen.getByLabelText('Buscar')).toBeTruthy();
    expect(screen.getByLabelText('Auto-scroll')).toBeTruthy();
    const feedback = document.querySelector('.tv-logs-feedback');
    expect(feedback?.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByRole('button', { name: 'ERROR' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(screen.queryByRole('button', { name: 'Biblioteca' })).toBeNull();
  });

  it('paints level classes/data attributes and ships token/focus CSS with a >=12px mono list', async () => {
    stubFetch(defaultHandler());
    renderLogs();
    await waitForLoaded();
    expect(document.querySelector('.tv-logs-line--success')?.getAttribute('data-level')).toBe(
      'SUCCESS',
    );
    expect(document.querySelector('.tv-logs-line--warn')?.getAttribute('data-level')).toBe('WARN');
    expect(document.querySelector('.tv-logs-line--error')?.getAttribute('data-level')).toBe(
      'ERROR',
    );
    expect(document.querySelector('.tv-logs-line--debug')?.getAttribute('data-level')).toBe(
      'DEBUG',
    );
    const css = readLocal(['src/tv/tvLogs.css', 'apps/web/src/tv/tvLogs.css']);
    const theme = readLocal(['src/theme.css', 'apps/web/src/theme.css']);
    const tokens = readLocal([
      'src/design-system/design-tokens.json',
      'apps/web/src/design-system/design-tokens.json',
    ]);
    expect(css).toContain(':focus-visible');
    expect(css).toContain('font-family:');
    expect(css).toContain('tv-logs-line--success');
    expect(css).toContain('tv-logs-line-level');
    expect(css).toContain('tv-logs-sr-only');
    expect(css).toContain('.tv-shell.tv-shell--logs');
    expect(css).toContain("url('/brand/logs-backdrop.svg')");
    expect(css).toContain('backdrop-filter: blur(');
    expect(css).toContain('color-mix(in srgb');
    expect(css).not.toContain('--tv-logs-');
    expect(css).not.toContain('radial-gradient(');
    expect(theme).not.toContain('--tv-logs-');
    expect(tokens).not.toContain('--tv-logs-');
    expect(css).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });

  it('keeps a render exception inside the boundary fallback without killing siblings', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Boom = (): never => {
      throw new Error('render boom');
    };
    render(
      <div>
        <LogsErrorBoundary>
          <Boom />
        </LogsErrorBoundary>
        <span>fora do boundary</span>
      </div>,
    );
    expect(screen.getByRole('alert').textContent).toContain('Não foi possível exibir os logs.');
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeTruthy();
    expect(screen.getByText('fora do boundary')).toBeTruthy();
    expect(consoleError).toHaveBeenCalled();
  });

  it('is deterministic: repeated mounts with the same answer paint the same lines', async () => {
    const snapshots: string[] = [];
    for (let run = 0; run < 3; run += 1) {
      resetFakeEventSource();
      stubFetch(defaultHandler());
      const view = render(<TvLogsPage />);
      await screen.findByText(/api iniciada na porta 8481/);
      snapshots.push(
        [...document.querySelectorAll('.tv-logs-line')].map((node) => node.textContent).join('\n'),
      );
      view.unmount();
      cleanup();
      vi.unstubAllGlobals();
      vi.stubGlobal('EventSource', FakeEventSource);
    }
    expect(new Set(snapshots).size).toBe(1);
  });
});

describe('spec 83 — pull-to-refresh dos logs', () => {
  it('refaz o feed ao soltar o gesto e encerra o indicador quando a resposta chega', async () => {
    setMobileViewportForPullRefresh();
    const second = deferred<Response>();
    let attempts = 0;
    const { calls } = stubFetch((url) => {
      if (url.pathname === '/api/v1/logs') {
        attempts += 1;
        return attempts === 1 ? jsonResponse(FIXTURE) : second.promise;
      }
      return defaultHandler()(url);
    });
    render(
      <TvRefreshProvider>
        <TvLogsPage />
      </TvRefreshProvider>,
    );
    await waitForLoaded();
    const section = document.querySelector<HTMLElement>('.tv-logs')!;
    const before = logCalls(calls).length;

    pullToRefreshForTests(section);

    await waitFor(() => expect(logCalls(calls).length).toBe(before + 1));
    expect(document.querySelector('[data-tv-refresh-indicator]')?.textContent).toContain(
      'Atualizando…',
    );

    await act(async () => {
      second.resolve(jsonResponse(FIXTURE));
    });
    await waitFor(() => expect(document.querySelector('[data-tv-refresh-indicator]')).toBeNull());
  });
});
