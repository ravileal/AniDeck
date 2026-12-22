import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Task 5 test harness: boots the CLI fake Transmission server (`tests/fake-transmission/server.mjs`)
 * in an ephemeral loopback port, waits for its port file and `/__control/state`, and exposes a
 * small typed RPC/control client. `stop()` is idempotent and promises SIGTERM -> SIGKILL with a
 * bounded wait plus temp-dir cleanup, so every spec can register it in `afterEach` without leaking
 * processes, sockets or files.
 */

const SERVER_CLI = fileURLToPath(
  new URL('../../../../tests/fake-transmission/server.mjs', import.meta.url),
);
const READY_TIMEOUT_MS = 8_000;
const READY_POLL_MS = 20;
const STOP_TIMEOUT_MS = 3_000;
const KILL_TIMEOUT_MS = 1_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface FakeTorrentFile {
  name: string;
  length: number;
  bytesCompleted: number;
}

export interface FakeFileStat {
  wanted: boolean;
  priority: number;
  bytesCompleted: number;
}

export interface FakeTorrentState {
  id: number;
  infoHash: string;
  hashString: string;
  name: string;
  status: number;
  percentDone: number;
  rateDownload: number;
  rateUpload: number;
  peersConnected: number;
  downloadDir: string;
  labels: string[];
  files: FakeTorrentFile[];
  fileStats: FakeFileStat[];
  queuePosition: number;
  metadataPercentComplete: number;
  totalSize: number;
  sizeWhenDone: number;
  leftUntilDone: number;
  [key: string]: unknown;
}

export interface FakeRpcCall {
  seq: number;
  method: string;
  arguments: Record<string, unknown>;
  outcome: string;
}

export interface FakeRemovedEntry {
  infoHash: string;
  deleteLocalData: boolean;
}

export interface FakeStateSnapshot {
  clockMs: number;
  sessionId: string;
  torrents: FakeTorrentState[];
  calls: FakeRpcCall[];
  removed: FakeRemovedEntry[];
}

export interface FakeRpcEnvelope {
  result?: string;
  arguments?: Record<string, unknown>;
}

export interface FakeRawResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  json: unknown;
}

export interface FakeTransmissionControlClient {
  rpc(method: string, args?: Record<string, unknown>): Promise<FakeRpcEnvelope>;
  raw(body: unknown, headers?: Record<string, string>): Promise<FakeRawResponse>;
  control(method: string, pathname: string, body?: unknown): Promise<unknown>;
  state(): Promise<FakeStateSnapshot>;
  advance(ms: number): Promise<FakeStateSnapshot>;
  patchTorrent(hash: string, patch: Record<string, unknown>): Promise<FakeStateSnapshot>;
  reset(): Promise<FakeStateSnapshot>;
}

export interface StartFakeTransmissionOptions {
  scenario: string | Record<string, unknown>;
  env?: Record<string, string | undefined>;
  auth?: { username: string; password: string };
}

export interface FakeTransmissionServer {
  /** URL to pass as `TRANSMISSION_URL` (`http://127.0.0.1:<port>/transmission/rpc`). */
  url: string;
  /** Origin of the fake server used by the control API. */
  baseUrl: string;
  port: number;
  child: ChildProcess;
  client: FakeTransmissionControlClient;
  stop(): Promise<void>;
}

const readAuth = (scenario: Record<string, unknown>): StartFakeTransmissionOptions['auth'] => {
  const auth = scenario['auth'];
  if (typeof auth !== 'object' || auth === null) return undefined;
  const candidate = auth as { username?: unknown; password?: unknown };
  if (typeof candidate.username !== 'string' || typeof candidate.password !== 'string') {
    return undefined;
  }
  return { username: candidate.username, password: candidate.password };
};

class FakeControlClient implements FakeTransmissionControlClient {
  private sessionId = '';
  private readonly authorization: string | undefined;

  constructor(
    private readonly baseUrl: string,
    auth?: { username: string; password: string },
  ) {
    this.authorization =
      auth === undefined
        ? undefined
        : `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`;
  }

  private async postRpc(body: unknown, headers: Record<string, string>): Promise<FakeRawResponse> {
    const response = await fetch(`${this.baseUrl}/transmission/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      json = null;
    }
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      text,
      json,
    };
  }

  private rpcHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.sessionId !== '') headers['x-transmission-session-id'] = this.sessionId;
    if (this.authorization !== undefined) headers.authorization = this.authorization;
    return headers;
  }

  async raw(body: unknown, headers: Record<string, string> = {}): Promise<FakeRawResponse> {
    return this.postRpc(body, headers);
  }

  async rpc(method: string, args: Record<string, unknown> = {}): Promise<FakeRpcEnvelope> {
    const body = { method, arguments: args };
    let response = await this.postRpc(body, this.rpcHeaders());
    if (response.status === 409) {
      const sessionId = response.headers['x-transmission-session-id'];
      if (sessionId !== undefined && sessionId !== '') {
        this.sessionId = sessionId;
        response = await this.postRpc(body, this.rpcHeaders());
      }
    }
    if (response.status !== 200) {
      throw new Error(`fake transmission HTTP ${response.status}: ${response.text}`);
    }
    return (response.json ?? {}) as FakeRpcEnvelope;
  }

  async control<T = unknown>(method: string, pathname: string, body?: unknown): Promise<T> {
    const pathnameWithSlash = pathname.startsWith('/') ? pathname : `/${pathname}`;
    const headers: Record<string, string> = {};
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetch(`${this.baseUrl}${pathnameWithSlash}`, init);
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = text;
    }
    if (!response.ok) {
      const error = new Error(
        `fake control ${method} ${pathnameWithSlash} failed: ${response.status}`,
      ) as Error & { status?: number; body?: unknown };
      error.status = response.status;
      error.body = parsed;
      throw error;
    }
    return parsed as T;
  }

  state(): Promise<FakeStateSnapshot> {
    return this.control<FakeStateSnapshot>('GET', '/__control/state');
  }

  advance(ms: number): Promise<FakeStateSnapshot> {
    return this.control<FakeStateSnapshot>('POST', '/__control/advance', { ms });
  }

  patchTorrent(hash: string, patch: Record<string, unknown>): Promise<FakeStateSnapshot> {
    return this.control<FakeStateSnapshot>(
      'POST',
      `/__control/torrents/${encodeURIComponent(hash)}`,
      patch,
    );
  }

  reset(): Promise<FakeStateSnapshot> {
    return this.control<FakeStateSnapshot>('POST', '/__control/reset', {});
  }
}

const waitForExit = (child: ChildProcess, timeoutMs: number): Promise<boolean> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(true);
      return;
    }
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    child.once('exit', onExit);
  });

const terminateChild = async (child: ChildProcess): Promise<void> => {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  if (await waitForExit(child, STOP_TIMEOUT_MS)) return;
  child.kill('SIGKILL');
  await waitForExit(child, KILL_TIMEOUT_MS);
};

interface ReadyInfo {
  port: number;
  baseUrl: string;
}

const waitForReady = async (
  portFile: string,
  child: ChildProcess,
  stderrRef: { text: string },
  getSpawnError: () => Error | null,
): Promise<ReadyInfo> => {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const spawnError = getSpawnError();
    if (spawnError !== null) {
      throw new Error(`fake transmission failed to spawn: ${spawnError.message}`);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `fake transmission exited early (code ${String(child.exitCode)}, signal ${String(
          child.signalCode,
        )}): ${stderrRef.text}`,
      );
    }
    try {
      const parsed = JSON.parse(await readFile(portFile, 'utf8')) as {
        port?: unknown;
        url?: unknown;
      };
      if (typeof parsed.port === 'number' && parsed.port > 0 && typeof parsed.url === 'string') {
        const response = await fetch(`${parsed.url}/__control/state`);
        await response.text();
        if (response.ok) return { port: parsed.port, baseUrl: parsed.url };
      }
    } catch {
      // The port file is written atomically; before that readFile/fetch may fail.
    }
    await sleep(READY_POLL_MS);
  }
  throw new Error(
    `fake transmission did not become ready within ${READY_TIMEOUT_MS}ms: ${stderrRef.text}`,
  );
};

export async function startFakeTransmissionServer(
  options: StartFakeTransmissionOptions,
): Promise<FakeTransmissionServer> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'anideck-fake-transmission-'));
  const portFile = path.join(tempDir, 'port.json');
  let scenarioArg: string;
  if (typeof options.scenario === 'string') {
    scenarioArg = options.scenario;
  } else {
    scenarioArg = path.join(tempDir, 'scenario.json');
    await writeFile(scenarioArg, JSON.stringify(options.scenario));
  }

  const stderrRef = { text: '' };
  const child = spawn(
    process.execPath,
    [SERVER_CLI, '--scenario', scenarioArg, '--port', '0', '--port-file', portFile, '--quiet'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...options.env },
    },
  );
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrRef.text += chunk.toString();
  });
  child.stdout?.resume();

  let spawnError: Error | null = null;
  child.on('error', (error: Error) => {
    spawnError = error;
  });

  let stopPromise: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopPromise !== null) return stopPromise;
    stopPromise = (async () => {
      try {
        await terminateChild(child);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    })();
    return stopPromise;
  };

  try {
    const ready = await waitForReady(portFile, child, stderrRef, () => spawnError);
    const auth =
      options.auth ??
      (typeof options.scenario === 'object' && options.scenario !== null
        ? readAuth(options.scenario)
        : undefined);
    const client = new FakeControlClient(ready.baseUrl, auth);
    return {
      url: `${ready.baseUrl}/transmission/rpc`,
      baseUrl: ready.baseUrl,
      port: ready.port,
      child,
      client,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
