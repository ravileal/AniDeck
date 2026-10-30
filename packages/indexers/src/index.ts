/**
 * Indexers barrel. The `IndexerAdapter` port, the Nyaa/TokyoTosho adapters, the release
 * parser and the scorer land in T3.1–T3.3 (phase P3). The types below only fix the
 * package identity and the adapter ids so later tasks agree on names.
 */
export const INDEXERS_PACKAGE = '@ravileal/anime-tracker-indexers';

/** Adapters that are actually implemented, plus the two measured as blocked (F4/F5). */
export type IndexerId = 'nyaa' | 'tokyotosho' | 'anidex' | 'animetosho';
