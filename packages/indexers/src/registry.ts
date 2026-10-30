/**
 * Adapter registry.
 *
 * Two indexers are implemented (`nyaa`, `tokyotosho`). AniDex and AnimeTosho are listed as
 * research-only entries carrying the measured blockers verbatim from plan §1 F4/F5, so a future
 * attempt starts from the evidence instead of re-litigating whether they "should" work.
 */
import type { IndexerAdapter, IndexerAdapterOptions, IndexerId } from './port.js';
import { NyaaIndexer } from './nyaa.js';
import { TokyoToshoIndexer } from './tokyotosho.js';

export interface ResearchOnlyIndexer {
  readonly id: IndexerId;
  readonly displayName: string;
  /** Plan §1 fact, verbatim. */
  readonly blocker: string;
  /** The measurement that produced the fact. */
  readonly evidence: string;
}

export const RESEARCH_ONLY: readonly ResearchOnlyIndexer[] = [
  {
    id: 'anidex',
    displayName: 'AniDex',
    blocker:
      'AniDex is behind DDoS-Guard (JS challenge, 902-byte page, 0 items) — not usable server-side.',
    evidence: 'curl https://anidex.info/rss/?q=...',
  },
  {
    id: 'animetosho',
    displayName: 'AnimeTosho',
    blocker: 'AnimeTosho feed URL returned an error page (0 items) with the plain UA.',
    evidence: 'curl https://animetosho.org/feed/?q=...',
  },
];

export const IMPLEMENTED_IDS = ['nyaa', 'tokyotosho'] as const;
export type ImplementedIndexerId = (typeof IMPLEMENTED_IDS)[number];

type Factory = (options: IndexerAdapterOptions) => IndexerAdapter;

const FACTORIES: Readonly<Record<ImplementedIndexerId, Factory>> = {
  nyaa: (options) => new NyaaIndexer(options),
  tokyotosho: (options) => new TokyoToshoIndexer(options),
};

/**
 * Build the adapters the caller asked for, in the requested order.
 *
 * No names → every implemented indexer. Duplicates collapse to one adapter. An unknown name, or one
 * of the research-only ids, throws instead of being skipped: a typo in a series profile must not
 * quietly halve the search results.
 */
export function getIndexers(
  names?: readonly string[],
  options: IndexerAdapterOptions = {},
): IndexerAdapter[] {
  const requested = names === undefined || names.length === 0 ? [...IMPLEMENTED_IDS] : names;
  const adapters: IndexerAdapter[] = [];
  const seen = new Set<string>();

  for (const raw of requested) {
    const name = raw.trim().toLowerCase();
    if (name === '' || seen.has(name)) continue;
    seen.add(name);

    const research = RESEARCH_ONLY.find((entry) => entry.id === name);
    if (research !== undefined) {
      throw new Error(
        `indexer "${name}" is research-only: ${research.blocker} (evidence: ${research.evidence})`,
      );
    }

    const factory = isImplemented(name) ? FACTORIES[name] : undefined;
    if (factory === undefined) {
      throw new Error(
        `unknown indexer "${name}"; implemented: ${IMPLEMENTED_IDS.join(', ')}; research-only: ${RESEARCH_ONLY.map(
          (entry) => entry.id,
        ).join(', ')}`,
      );
    }
    adapters.push(factory(options));
  }

  return adapters;
}

function isImplemented(name: string): name is ImplementedIndexerId {
  return (IMPLEMENTED_IDS as readonly string[]).includes(name);
}
