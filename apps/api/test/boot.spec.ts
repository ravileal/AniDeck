/**
 * Boots the *whole* `AppModule` graph with the decorator metadata `tsc` emits.
 *
 * Why a compile step: vite/esbuild (what vitest transforms with) does not emit
 * `design:paramtypes` — `apps/api/vitest.config.ts` says so explicitly — so under
 * `Test.createTestingModule` a class provider whose constructor takes an interface resolves as
 * `new Service()` with `undefined` deps. The graph "boots" in tests while `main.ts` cannot start
 * in production: exactly how `GrabService` (single `GrabDeps` argument) shipped broken with the
 * suite green. `tsc` applies the same metadata the `api` build does, so the child process sees
 * what `node dist/apps/api/src/main.js` would see.
 *
 * The compiled tree is emitted under `apps/api/node_modules/.cache/` so Node keeps resolving
 * `@nestjs/*`, `knex`… from the api's own `node_modules`; only the three workspace packages are
 * shadowed by shims pointing at their freshly compiled `src`, because their checked-in
 * `package.json` mains point at a `dist/` this test must not require.
 */
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const apiRoot = join(repoRoot, 'apps', 'api');
const CACHE_DIR = join(apiRoot, 'node_modules', '.cache');

const WORKSPACE_PACKAGES = [
  { name: '@ravileal/anime-tracker-domain', dir: 'domain' },
  { name: '@ravileal/anime-tracker-indexers', dir: 'indexers' },
  { name: '@ravileal/anime-tracker-event-hub', dir: 'event-hub' },
] as const;

/** The harness `apps/api/test/helpers.ts` uses, run inside the compiled tree. */
const BOOT_RUNNER = `
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
process.env.DB_PATH = ':memory:';
const { AppModule } = await import('./apps/api/src/app.module.js');
const { APP_CONFIG } = await import('./apps/api/src/config/config.module.js');
const { loadConfig } = await import('./apps/api/src/config/config.js');
const config = loadConfig({ TORRENT_WATCHDOG: '0', DB_PATH: ':memory:' });
const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(APP_CONFIG)
  .useValue(config)
  .compile();
const app = moduleRef.createNestApplication({ logger: false });
await app.init();
await app.close();
console.log('APP_MODULE_BOOT_OK');
`;

const run = (script: string, args: string[], cwd: string): SpawnSyncReturns<string> => {
  const result = spawnSync(script, args, { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
};

const compileApi = (outDir: string): void => {
  const tsc = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  const args = ['-p', join(apiRoot, 'tsconfig.json'), '--rootDir', repoRoot, '--outDir', outDir];
  const result = run(process.execPath, [tsc, ...args], apiRoot);
  if (result.status !== 0) {
    throw new Error(`tsc failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
  }
};

/** Points `@ravileal/anime-tracker-*` at the compiled sources instead of a missing `dist/`. */
const linkWorkspacePackages = (outDir: string): void => {
  writeFileSync(join(outDir, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const scope = join(outDir, 'node_modules', '@ravileal');
  mkdirSync(scope, { recursive: true });
  for (const { name, dir } of WORKSPACE_PACKAGES) {
    const target = join(outDir, 'packages', dir);
    const manifest = { name, private: true, type: 'module', main: './src/index.js' };
    writeFileSync(join(target, 'package.json'), JSON.stringify(manifest));
    symlinkSync(target, join(scope, name.slice('@ravileal/'.length)), 'dir');
  }
};

const bootGraph = (outDir: string): SpawnSyncReturns<string> => {
  const runner = join(outDir, 'boot-runner.mjs');
  writeFileSync(runner, BOOT_RUNNER);
  return run(process.execPath, [runner], outDir);
};

let outDir: string | undefined;
afterAll(() => {
  if (outDir !== undefined) rmSync(outDir, { recursive: true, force: true });
});

describe('AppModule graph', () => {
  it('compiles and resolves every provider with production decorator metadata', () => {
    mkdirSync(CACHE_DIR, { recursive: true });
    const dir = mkdtempSync(join(CACHE_DIR, 'boot-graph-'));
    outDir = dir;
    compileApi(dir);
    linkWorkspacePackages(dir);

    const result = bootGraph(dir);
    if (result.status !== 0) {
      throw new Error(`AppModule did not boot:\n${result.stdout}\n${result.stderr}`);
    }
    expect(result.stdout).toContain('APP_MODULE_BOOT_OK');
  }, 120_000);
});
