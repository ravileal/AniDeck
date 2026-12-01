/**
 * Typed HTTP client for the api contracts (docs/contracts.md) — the public face of `./client/`.
 *
 * The pieces behind this barrel:
 *
 * - `client/core` — `API_BASE`, the budgets, `RequestOptions`, `ApiError` and `withQuery`;
 * - `client/http` — `request`/`requestWithHeaders`: the budget, the single GET retry and the
 *   `ApiError` normalisation;
 * - `client/verbs` — the GET/write/parser shapes the typed methods are written with;
 * - `client/metaApi`, `client/libraryApi`, `client/queueApi` — the typed method groups;
 * - `client/endpoints` — the one `api` object composed from those groups.
 *
 * Everything a screen used to import from `./client` still comes from here.
 */
export * from './client/core';
export * from './client/http';
export * from './client/endpoints';
