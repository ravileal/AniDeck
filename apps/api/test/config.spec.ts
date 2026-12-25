import { describe, expect, it } from 'vitest';
import { getIndexers } from '@ravileal/anideck-indexers';
import { DEFAULT_DB_PATH } from '../src/db/config.js';
import { CONFIG_DEFAULTS, ConfigError, LOG_LEVELS, loadConfig } from '../src/config/config.js';

describe('loadConfig', () => {
  it('applies every documented default (docs/contracts.md env table)', () => {
    const config = loadConfig({});

    expect(config).toMatchObject({
      apiPort: 8481,
      apiHost: '0.0.0.0',
      dbPath: DEFAULT_DB_PATH,
      hubUrl: 'http://127.0.0.1:8095',
      hubSubscriberSecret: '',
      libraryPath: './data/animes',
      downloadsPath: './data/downloads',
      webDist: '../web/dist',
      importMode: 'copy',
      logLevel: 'info',
    });
    expect(config.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(config).toEqual(expect.objectContaining({ ...CONFIG_DEFAULTS }));
    expect(config.hubLogsToken).toBe('');
  });

  it('reads HUB_LOGS_TOKEN, keeping a blank value unset and never leaking it in /config', () => {
    expect(loadConfig({ HUB_LOGS_TOKEN: '  logs-secret  ' }).hubLogsToken).toBe('logs-secret');
    expect(loadConfig({ HUB_LOGS_TOKEN: '   ' }).hubLogsToken).toBe('');
  });

  it('reads APP_VERSION as the canonical version and normalizes a v-prefixed tag', () => {
    expect(loadConfig({ APP_VERSION: 'v1.12.4' }).version).toBe('1.12.4');
    expect(loadConfig({ APP_VERSION: '1.12.4-beta.1' }).version).toBe('1.12.4-beta.1');
    // blank/empty stays unset, so compose ${APP_VERSION:-} falls back to package.json
    expect(loadConfig({ APP_VERSION: '  ' }).version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('fails the boot naming APP_VERSION when it is not a semantic version', () => {
    expect(() => loadConfig({ APP_VERSION: 'latest' })).toThrow(
      /APP_VERSION must be a semantic version/,
    );
  });

  it('coerces numbers and keeps explicit values', () => {
    const config = loadConfig({
      API_PORT: '9001',
      API_HOST: '127.0.0.1',
      DB_PATH: '/data/anime.db',
      HUB_URL: 'http://hub:8095',
      HUB_SUBSCRIBER_SECRET: 'top-secret',
      LIBRARY_PATH: '/animes',
      DOWNLOADS_PATH: '/downloads',
      WEB_DIST: '/web',
      IMPORT_MODE: 'hardlink',
      LOG_LEVEL: 'debug',
    });

    expect(config.apiPort).toBe(9001);
    expect(typeof config.apiPort).toBe('number');
    expect(config.apiHost).toBe('127.0.0.1');
    expect(config.dbPath).toBe('/data/anime.db');
    expect(config.hubUrl).toBe('http://hub:8095');
    expect(config.hubSubscriberSecret).toBe('top-secret');
    expect(config.libraryPath).toBe('/animes');
    expect(config.downloadsPath).toBe('/downloads');
    expect(config.webDist).toBe('/web');
    expect(config.importMode).toBe('hardlink');
    expect(config.logLevel).toBe('debug');
  });

  it('treats an empty value as unset, so compose `${VAR:-}` cannot blank a default', () => {
    const config = loadConfig({ API_PORT: '', HUB_URL: '   ', HUB_SUBSCRIBER_SECRET: '' });

    expect(config.apiPort).toBe(8481);
    expect(config.hubUrl).toBe('http://127.0.0.1:8095');
    expect(config.hubSubscriberSecret).toBe('');
  });

  it('defaults in-place on and reads ANIME_INPLACE=0 as the legacy copy flow', () => {
    expect(loadConfig({}).inPlace).toBe(true);
    expect(loadConfig({ ANIME_INPLACE: '1' }).inPlace).toBe(true);
    expect(loadConfig({ ANIME_INPLACE: '0' }).inPlace).toBe(false);
    expect(loadConfig({ ANIME_INPLACE: '' }).inPlace).toBe(true);
    expect(() => loadConfig({ ANIME_INPLACE: 'yes' })).toThrow(/ANIME_INPLACE/);
  });

  it('reads MEDIA_LINKS_DIR as the opt-in media view, off when blank', () => {
    expect(loadConfig({}).mediaLinksDir).toBeUndefined();
    expect(loadConfig({ MEDIA_LINKS_DIR: '/media-links' }).mediaLinksDir).toBe('/media-links');
    expect(loadConfig({ MEDIA_LINKS_DIR: '   ' }).mediaLinksDir).toBeUndefined();
  });

  it('points the synopsis translator at the in-stack service and validates TRANSLATOR_URL (T41)', () => {
    expect(loadConfig({}).translatorUrl).toBe('http://translator:8080');
    expect(loadConfig({ TRANSLATOR_URL: 'http://translator.test:8080' }).translatorUrl).toBe(
      'http://translator.test:8080',
    );
    expect(() => loadConfig({ TRANSLATOR_URL: 'translator:8080' })).toThrow(
      /TRANSLATOR_URL must be an absolute http\(s\) URL/,
    );
  });

  it('reads the translation control-plane knobs and their defaults', () => {
    expect(loadConfig({})).toMatchObject({
      translationJobToken: '',
      translationLeaseTtlMs: 300_000,
      translationHeartbeatMs: 60_000,
      translationEphemeralName: 'translator',
    });

    const config = loadConfig({
      TRANSLATION_JOB_TOKEN: ' job-secret ',
      TRANSLATION_LEASE_TTL_MS: '120000',
      TRANSLATION_HEARTBEAT_MS: '30000',
      TRANSLATION_EPHEMERAL_NAME: 'translator-ephemeral',
    });

    expect(config.translationJobToken).toBe('job-secret');
    expect(config.translationLeaseTtlMs).toBe(120_000);
    expect(config.translationHeartbeatMs).toBe(30_000);
    expect(config.translationEphemeralName).toBe('translator-ephemeral');

    expect(() =>
      loadConfig({ TRANSLATION_LEASE_TTL_MS: 'soon', TRANSLATION_HEARTBEAT_MS: '0' }),
    ).toThrow(ConfigError);
  });

  it('reads ANIME_INDEXERS as the configured indexer list, feeding getIndexers', () => {
    const config = loadConfig({ ANIME_INDEXERS: 'tokyotosho' });

    expect(config.indexers).toEqual(['tokyotosho']);
    expect(config.indexers).not.toContain('nyaa');
    expect(getIndexers(config.indexers).map((adapter) => adapter.id)).toEqual(['tokyotosho']);
  });

  it('normalizes ANIME_INDEXERS: trims, lowercases, collapses duplicates and blanks', () => {
    const config = loadConfig({ ANIME_INDEXERS: ' NYAA , tokyotosho ,nyaa,,' });

    expect(config.indexers).toEqual(['nyaa', 'tokyotosho']);
    expect(getIndexers(config.indexers).map((adapter) => adapter.id)).toEqual([
      'nyaa',
      'tokyotosho',
    ]);
  });

  it('defaults ANIME_INDEXERS to every implemented indexer when empty or absent', () => {
    for (const env of [
      {},
      { ANIME_INDEXERS: '' },
      { ANIME_INDEXERS: '   ' },
      { ANIME_INDEXERS: ',,' },
    ]) {
      const config = loadConfig(env);

      expect(config.indexers).toEqual(['nyaa', 'tokyotosho']);
      expect(config.indexers).toHaveLength(2);
    }
  });

  it('fails the boot naming the valid indexers for an unknown ANIME_INDEXERS id', () => {
    try {
      loadConfig({ ANIME_INDEXERS: 'nyaa,prowlarr' });
      expect.unreachable('an unknown indexer must fail the boot, never fall back silently');
    } catch (error) {
      const failure = error as ConfigError;
      expect(failure).toBeInstanceOf(ConfigError);
      expect(failure.message).toContain('ANIME_INDEXERS');
      expect(failure.message).toContain('"prowlarr"');
      expect(failure.message).toContain('nyaa');
      expect(failure.message).toContain('tokyotosho');
    }
  });

  it('fails the boot naming the valid indexers for research-only ANIME_INDEXERS ids', () => {
    for (const id of ['anidex', 'animetosho']) {
      try {
        loadConfig({ ANIME_INDEXERS: id });
        expect.unreachable(`research-only indexer ${id} must fail the boot`);
      } catch (error) {
        const failure = error as ConfigError;
        expect(failure).toBeInstanceOf(ConfigError);
        expect(failure.message).toContain('ANIME_INDEXERS');
        expect(failure.message).toContain(`"${id}"`);
        expect(failure.message).toContain('research-only');
        expect(failure.message).toContain('nyaa');
        expect(failure.message).toContain('tokyotosho');
      }
    }
  });

  it('lists a bad ANIME_INDEXERS alongside every other malformed variable', () => {
    try {
      loadConfig({ ANIME_INDEXERS: 'prowlarr', IMPORT_MODE: 'move' });
      expect.unreachable('malformed values must fail together');
    } catch (error) {
      const failure = error as ConfigError;
      expect(failure.problems).toHaveLength(2);
      expect(failure.message).toContain('ANIME_INDEXERS');
      expect(failure.message).toContain('IMPORT_MODE must be one of copy, hardlink, auto');
    }
  });

  it('returns a frozen object', () => {
    expect(Object.isFrozen(loadConfig({}))).toBe(true);
  });

  it('lists every malformed variable in a single ConfigError', () => {
    const boom = (): unknown =>
      loadConfig({ API_PORT: 'eighty', IMPORT_MODE: 'move', LOG_LEVEL: 'loud' });

    expect(boom).toThrow(ConfigError);
    try {
      boom();
    } catch (error) {
      const failure = error as ConfigError;
      expect(failure.name).toBe('ConfigError');
      expect(failure.problems).toHaveLength(3);
      expect(failure.message).toContain(
        'API_PORT must be an integer between 1 and 65535 (got "eighty")',
      );
      expect(failure.message).toContain(
        'IMPORT_MODE must be one of copy, hardlink, auto (got "move")',
      );
      expect(failure.message).toContain(
        `LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')} (got "loud")`,
      );
    }
  });

  it('rejects out-of-range ports and non-http hub URLs', () => {
    expect(() => loadConfig({ API_PORT: '70000' })).toThrow(/API_PORT/);
    expect(() => loadConfig({ API_PORT: '0' })).toThrow(/API_PORT/);
    expect(() => loadConfig({ HUB_URL: 'hub:8095' })).toThrow(/HUB_URL/);
    expect(() => loadConfig({ HUB_URL: 'ftp://hub/health' })).toThrow(/HUB_URL/);
  });

  it('parses the watchdog knobs and lists every malformed one (T28.3)', () => {
    const config = loadConfig({
      TORRENT_WATCHDOG: '0',
      TORRENT_WATCHDOG_MIN_AGE_SECONDS: '0',
      TORRENT_WATCHDOG_STRIKES: '3',
      TORRENT_WATCHDOG_MAX_SWAPS: '0',
      TORRENT_WATCHDOG_PROBE_TIMEOUT_MS: '30000',
    });

    expect(config).toMatchObject({
      torrentWatchdog: false,
      torrentWatchdogMinAgeSeconds: 0,
      torrentWatchdogStrikes: 3,
      torrentWatchdogMaxSwaps: 0,
      torrentWatchdogProbeTimeoutMs: 30_000,
    });

    expect(loadConfig({}).torrentWatchdog).toBe(true);

    try {
      loadConfig({
        TORRENT_WATCHDOG: 'yes',
        TORRENT_WATCHDOG_MIN_AGE_SECONDS: 'soon',
        TORRENT_WATCHDOG_STRIKES: '0',
      });
      expect.unreachable('malformed watchdog values must fail');
    } catch (error) {
      const failure = error as ConfigError;
      expect(failure.problems).toHaveLength(3);
      expect(failure.message).toContain('TORRENT_WATCHDOG must be 0 or 1');
      expect(failure.message).toContain('TORRENT_WATCHDOG_MIN_AGE_SECONDS must be an integer');
      expect(failure.message).toContain('TORRENT_WATCHDOG_STRIKES must be an integer');
    }
  });
});
