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
 *
 * ## The shim mirrors each package's real `exports` — and that is not cosmetic
 *
 * `@ravileal/anime-tracker-domain` exposes `./episodic-formats` as a subpath export:
 * `exports['./episodic-formats'] -> './dist/episodic-formats.js'` in
 * `packages/domain/package.json`, sourced from `packages/domain/src/episodic-formats.ts`, and
 * `tsc -p packages/domain` does emit that file. The first api import of a subpath
 * (`apps/api/src/series/series.format.ts`) used to die here with
 * `ERR_MODULE_NOT_FOUND … /anime-tracker-domain/episodic-formats`.
 *
 * That was a **harness limitation, not an app defect**, and the split was measured, so nobody
 * has to re-litigate it: the same `src` + `dist` under the real manifest resolve the subpath and
 * expose `EPISODIC_FORMATS` / `isEpisodicFormat`, while the same tree under a `main`-only
 * manifest reproduces the production error verbatim. The only variable is the manifest — which
 * this file writes. A `main`-only shim also silently forbids *every future subpath*, so the fix
 * is to derive `exports` from the real `package.json` and rewrite `./dist/` to `./src/`, never to
 * touch an app import.
 *
 * Consequences of that rule:
 *  - `types` conditions are dropped. The snapshot is runtime-only (`api/tsconfig.json` compiles
 *    with `declaration: false`, and a `types` target rewritten to the source `.ts` would name a
 *    file the tree does not contain — `packages/domain/src` is not copied, only its `.js` emit
 *    is). Node never selects the `types` condition, so nothing is lost.
 *  - Targets that do not live under `./dist/` (e.g. `./package.json`) are kept verbatim.
 *  - A declared subpath whose target cannot be found in the tree fails *here*, with the subpath
 *    named, instead of surfacing as a raw `ERR_MODULE_NOT_FOUND` from the child process. This is
 *    a harness assertion: if the real package grows an export shape this mapping cannot follow,
 *    the test says so instead of blaming the app.
 *  - A subpath the api imports but the package does *not* declare stays a hard failure in the
 *    child process (`ERR_PACKAGE_PATH_NOT_EXPORTED`) — that one is a real defect, because the
 *    production build would fail identically.
 */
import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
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

type ExportValue = string | string[] | { [condition: string]: ExportValue };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const DIST_PREFIX = './dist/';
const SRC_PREFIX = './src/';

/** `./dist/x.js` -> `./src/x.js`; anything outside `./dist/` (e.g. `./package.json`) is kept. */
const toSources = (target: string, condition?: string): string => {
  if (!target.startsWith(DIST_PREFIX)) return target;
  const mapped = SRC_PREFIX + target.slice(DIST_PREFIX.length);
  return condition === 'types' ? mapped.replace(/\.d\.ts$/, '.ts') : mapped;
};

const HARNESS_HINT =
  'Teach linkWorkspacePackages() how to rewrite it, or keep the subpath inside src/ so tsc emits it.';

/**
 * Rewrites one export target and proves the result exists in the compiled tree, so a declared
 * subpath can never degrade into an unexplained `ERR_MODULE_NOT_FOUND` from the child process.
 */
const mapTarget = (
  pkgName: string,
  where: string,
  raw: string,
  treeDir: string,
  condition: string,
): string => {
  const mapped = toSources(raw, condition);
  if (mapped.startsWith('./') && !mapped.includes('*')) {
    const file = join(treeDir, mapped.slice(2));
    if (!existsSync(file)) {
      throw new Error(
        `boot harness: cannot map ${where} of ${pkgName}: "${raw}" -> "${mapped}", which the ` +
          `compiled tree does not contain (${file}). ${HARNESS_HINT}`,
      );
    }
  }
  return mapped;
};

/** Mirrors one value of a real `exports` map into the source layout; `undefined` means "drop". */
const mapExportValue = (
  pkgName: string,
  where: string,
  value: unknown,
  treeDir: string,
  condition: string,
): ExportValue | undefined => {
  if (condition === 'types') return undefined;
  if (typeof value === 'string') return mapTarget(pkgName, where, value, treeDir, condition);
  if (Array.isArray(value)) {
    return value.map((entry: unknown, index) => {
      if (typeof entry !== 'string') {
        throw new Error(
          `boot harness: cannot map ${where} of ${pkgName}: fallback #${index} is not a string. ` +
            HARNESS_HINT,
        );
      }
      return mapTarget(pkgName, where, entry, treeDir, condition);
    });
  }
  if (isRecord(value)) {
    const mirrored: { [condition: string]: ExportValue } = {};
    for (const [key, nested] of Object.entries(value)) {
      const mapped = mapExportValue(pkgName, where, nested, treeDir, key);
      if (mapped !== undefined) mirrored[key] = mapped;
    }
    if (Object.keys(mirrored).length === 0) {
      throw new Error(
        `boot harness: cannot map ${where} of ${pkgName}: no runtime condition left after ` +
          `dropping types. ${HARNESS_HINT}`,
      );
    }
    return mirrored;
  }
  throw new Error(
    `boot harness: cannot map ${where} of ${pkgName}: unsupported target ` +
      `${JSON.stringify(value)}. ${HARNESS_HINT}`,
  );
};

/** Builds the shim manifest for one workspace package from its real `package.json`. */
const shimManifest = (name: string, dir: string, treeDir: string): Record<string, unknown> => {
  const realPath = join(repoRoot, 'packages', dir, 'package.json');
  const real: unknown = JSON.parse(readFileSync(realPath, 'utf8'));
  if (!isRecord(real)) throw new Error(`boot harness: ${realPath} is not an object`);

  const manifest: Record<string, unknown> = { name, private: true, type: 'module' };
  if (typeof real['main'] === 'string') {
    manifest['main'] = mapTarget(name, 'main', real['main'], treeDir, 'default');
  }

  const declared = real['exports'];
  if (typeof declared === 'string') {
    manifest['exports'] = {
      '.': mapTarget(name, 'export "."', declared, treeDir, 'default'),
    };
  } else if (isRecord(declared)) {
    const mirrored: { [subpath: string]: ExportValue } = {};
    for (const [subpath, value] of Object.entries(declared)) {
      const where = `export "${subpath}"`;
      const mapped = mapExportValue(name, where, value, treeDir, 'default');
      if (mapped === undefined) {
        throw new Error(`boot harness: cannot map ${where} of ${name}: no runtime condition.`);
      }
      mirrored[subpath] = mapped;
    }
    manifest['exports'] = mirrored;
  } else if (declared !== undefined) {
    throw new Error(
      `boot harness: cannot map exports of ${name}: unsupported shape ` +
        `${JSON.stringify(declared)}. ${HARNESS_HINT}`,
    );
  }

  return manifest;
};

/** Points `@ravileal/anime-tracker-*` at the compiled sources instead of a missing `dist/`. */
const linkWorkspacePackages = (outDir: string): void => {
  writeFileSync(join(outDir, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const scope = join(outDir, 'node_modules', '@ravileal');
  mkdirSync(scope, { recursive: true });
  for (const { name, dir } of WORKSPACE_PACKAGES) {
    const target = join(outDir, 'packages', dir);
    const manifestPath = join(target, 'package.json');
    // The shim *is* the `./package.json` export target, so it has to exist before the real
    // manifest's targets can be validated against the tree.
    writeFileSync(manifestPath, '{}');
    writeFileSync(manifestPath, JSON.stringify(shimManifest(name, dir, target)));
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
