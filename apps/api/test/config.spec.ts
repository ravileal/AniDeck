import { describe, expect, it } from 'vitest';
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
});
