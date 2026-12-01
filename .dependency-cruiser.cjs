/**
 * Circular-dependency meter, read by `scripts/quality.mjs`.
 *
 * One rule only: no module may reach back to a module that already reaches it. The interesting
 * part is not the rule but `tsPreCompilationDeps: true` below — without it dependency-cruiser
 * skips `import type` edges, and the two cycles this gate was built for (and any new one that
 * closes through a type-only import) would be invisible. A gate that only follows value imports
 * is a gate that can be walked around with one `type` keyword.
 *
 * `doNotFollow` keeps generated and vendored trees out of the graph entirely: a cycle through
 * `node_modules` is not our code to fix, and `dist`/`.nx` are build artefacts of the same sources.
 * `tsConfig` resolves the `@ravileal/anime-tracker-*` path aliases exactly as the compiler does, so
 * a cross-package import is an edge to the real file, not an unresolved string.
 *
 * `forbidden` is what `depcruise --output-type json` reports per violation; `scripts/quality.mjs`
 * reads `summary.violations` / the cycle list and never parses the pretty reporter.
 */
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'A module may not take part in a cycle, even one closed by `import type`: the pair then ' +
        'has two reasons to change together and nothing keeps them in step at runtime.',
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: '(^|/)(node_modules|dist|coverage|\\.nx)/' },
    exclude: { path: '(^|/)(node_modules|dist|coverage|\\.nx)/' },
    includeOnly: '^(apps|packages)/[^/]+/src/',
    tsConfig: { fileName: 'tsconfig.base.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
