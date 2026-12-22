import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PRESETS } from './scenario.mjs';

const SERVER_CLI = fileURLToPath(new URL('./server.mjs', import.meta.url));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class FakeTransmissionClient {
  constructor(url, { username, password, headers = {} } = {}) {
    this.url = String(url).replace(/\/$/, '');
    this.username = username;
    this.password = password;
    this.headers = headers;
    this.sessionId = '';
  }

  authHeader() {
    if (this.username === undefined || this.password === undefined) return null;
    return `Basic ${Buffer.from(`${this.username}:${this.password}`).toString('base64')}`;
  }

  async post(body) {
    const headers = { 'content-type': 'application/json', ...this.headers };
    const authorization = this.authHeader();
    if (authorization) headers.authorization = authorization;
    if (this.sessionId) headers['x-transmission-session-id'] = this.sessionId;
    const response = await fetch(`${this.url}/transmission/rpc`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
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

  async rpc(method, args = {}) {
    const body = { method, arguments: args };
    let response = await this.post(body);
    if (response.status === 409) {
      const sessionId = response.headers['x-transmission-session-id'];
      if (sessionId) {
        this.sessionId = sessionId;
        response = await this.post(body);
      }
    }
    if (response.status !== 200) {
      throw new Error(`fake transmission HTTP ${response.status}: ${response.text}`);
    }
    return response.json;
  }

  async raw(body, headers = {}) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    const response = await fetch(`${this.url}/transmission/rpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: payload,
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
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

  async control(pathname, method = 'GET', body) {
    const init = { method, headers: {} };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetch(
      `${this.url}${pathname.startsWith('/') ? pathname : `/${pathname}`}`,
      init,
    );
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    if (!response.ok) {
      const error = new Error(`control ${method} ${pathname} failed: ${response.status}`);
      error.status = response.status;
      error.body = parsed;
      throw error;
    }
    return parsed;
  }

  state() {
    return this.control('/__control/state');
  }

  advance(ms) {
    return this.control('/__control/advance', 'POST', { ms });
  }

  patchTorrent(hash, patch) {
    return this.control(`/__control/torrents/${encodeURIComponent(hash)}`, 'POST', patch);
  }

  reset() {
    return this.control('/__control/reset', 'POST', {});
  }
}

const waitForReady = async (portFile, child, stderrRef) => {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`fake transmission exited early: ${stderrRef.text}`);
    }
    try {
      const parsed = JSON.parse(await readFile(portFile, 'utf8'));
      if (parsed.port > 0 && parsed.url) {
        const response = await fetch(`${parsed.url}/__control/state`);
        if (response.ok) return parsed;
      }
    } catch {
      // not ready yet
    }
    await sleep(20);
  }
  throw new Error(`fake transmission did not become ready: ${stderrRef.text}`);
};

export async function startFakeTransmission({ scenario, portFile } = {}) {
  const tempDirs = [];
  let scenarioArg;
  let auth = null;
  if (typeof scenario === 'string') {
    scenarioArg = scenario;
    auth = PRESETS[scenario]?.auth ?? null;
  } else {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-transmission-scenario-'));
    tempDirs.push(dir);
    scenarioArg = path.join(dir, 'scenario.json');
    await writeFile(scenarioArg, JSON.stringify(scenario ?? { torrents: [] }));
    auth = scenario?.auth ?? null;
  }
  let resolvedPortFile = portFile;
  if (!resolvedPortFile) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-transmission-port-'));
    tempDirs.push(dir);
    resolvedPortFile = path.join(dir, 'port.json');
  }
  const child = spawn(
    process.execPath,
    [
      SERVER_CLI,
      '--scenario',
      scenarioArg,
      '--port',
      '0',
      '--port-file',
      resolvedPortFile,
      '--quiet',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const stderrRef = { text: '' };
  child.stderr.on('data', (chunk) => {
    stderrRef.text += chunk.toString();
  });
  child.stdout.resume();
  const info = await waitForReady(resolvedPortFile, child, stderrRef);
  const client = new FakeTransmissionClient(info.url, {
    username: auth?.username,
    password: auth?.password,
  });
  let stopping = null;
  const stop = () => {
    if (stopping) return stopping;
    stopping = (async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        const stopChild = (signal) =>
          new Promise((resolve) => {
            let timer;
            const done = () => {
              clearTimeout(timer);
              resolve();
            };
            timer = setTimeout(done, signal === 'SIGTERM' ? 3000 : 1000);
            exited.then(done);
            child.kill(signal);
          });
        await stopChild('SIGTERM');
        if (child.exitCode === null && child.signalCode === null) {
          await stopChild('SIGKILL');
        }
      }
      await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    })();
    return stopping;
  };
  return { client, child, url: info.url, port: info.port, stop };
}
