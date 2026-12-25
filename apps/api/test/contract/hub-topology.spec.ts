import { describe, expect, it } from 'vitest';
import { isValid } from './schema.js';
import { appTopics, controllerRoutes, interfaceFields, readJson, topicCasts } from './source.js';

/**
 * `infra/sandbox/events.json` is the hub's topology: which topics exist, who publishes them, who
 * subscribes, and how each producer's payload is mapped into a flat event. Nothing validated it —
 * the api tested envelopes it wrote itself, the hub renders a dashboard from it, and a rename in
 * the map (or in the api's payload type) went unnoticed until a production subscriber read
 * `undefined`.
 *
 * This spec is the cross-check. It reads the topology as data and compares it against the things
 * that actually consume it:
 *
 *   - the Nest routes, for every webhook pointed at the api;
 *   - `AppTopic` plus the api's `as AppTopic` casts, for the topic names;
 *   - the api's payload interfaces, for the producer field maps (`ts` AST, not a type import:
 *     interfaces are erased at runtime).
 *
 * The class of bug it was written for is `download.completed`: the producer map spells the torrent
 * hash `info_hash` while `docs/contracts.md` documents `hash`, and the api reads whichever it gets.
 * A field the map renames now fails here, where the message can name both sides.
 */

type Json = Record<string, unknown>;

const TOPOLOGY = readJson<{
  topics: Record<string, { description?: string; subscribers?: Json[] }>;
  activities: { slug: string; topic: string }[];
  producers: Record<string, { routes?: Record<string, string[]>; fields?: Record<string, string> }>;
  default_topic: string;
}>('infra/sandbox/events.json');

const API_HOST = 'api';
const API_PATH_PREFIX = 'api/v1/events/';

/**
 * The api's own view of each topic: the interfaces that declare the payload, by file and name.
 *
 * Only the topics the api has a type for are listed. A producer routed to a topic missing here is
 * a failure, not a skip: it forces the payload to be modelled before it is produced.
 */
const API_PAYLOADS: Record<string, { file: string; types: string[] }> = {
  'download.queued': {
    file: 'apps/api/src/queue/dto/grab.events.ts',
    types: ['DownloadQueuedPayload'],
  },
  'episode.grabbed': {
    file: 'apps/api/src/queue/dto/grab.events.ts',
    types: ['EpisodeGrabbedPayload'],
  },
  'download.files-selected': {
    file: 'apps/api/src/queue/dto/grab.events.ts',
    types: ['DownloadFilesSelectedPayload', 'DownloadEpisodesSelectedPayload'],
  },
  'media.added': { file: 'apps/api/src/series/series.events.ts', types: ['MediaAddedPayload'] },
  'media.imported': {
    file: 'apps/api/src/importer/importer.publish.ts',
    types: ['MediaImportedPayload'],
  },
  'series.removed': {
    file: 'apps/api/src/series/series.events.ts',
    types: ['SeriesRemovedPayload'],
  },
  'file.removed': { file: 'apps/api/src/series/series.events.ts', types: ['FileRemovedPayload'] },
  'download.completed': {
    file: 'apps/api/src/queue/importer.port.ts',
    types: ['DownloadCompletedPayload'],
  },
  'subtitle.status': {
    file: 'apps/api/src/queue/queue.contracts.ts',
    types: ['SubtitleStatusPayload'],
  },
  'airing.scan': { file: 'apps/api/src/airing/airing.subscriber.ts', types: ['AiringScanPayload'] },
  'torrent.watchdog.tick': {
    file: 'apps/api/src/queue/torrent-watchdog.subscriber.ts',
    types: ['TorrentWatchdogTickPayload'],
  },
};

/**
 * Producer fields the api deliberately ignores, each with the reason.
 *
 * The extraction map belongs to the hub and is shared with the commands, so a field the api's
 * payload type does not declare is legal only while nothing in the api reads it. An entry here is
 * a reviewed exception; a rename still has to land here to pass, which is the point.
 */
const IGNORED_FIELDS: Record<string, string> = {
  'sonarr.tvdb_id':
    'the api files a series under series_id; the tvdb id is for the Sonarr-side consumers',
};

/**
 * Api event routes deliberately not delivered by a hub webhook.
 *
 * The translation control plane records the executor callback locally and publishes
 * `subtitle.status` from AniDeck, so the sandbox no longer subscribes `api-subtitle-status` to
 * the topic. The legacy route stays mounted for older or foreign publishers; this list keeps the
 * route↔webhook check honest without pretending the hub still delivers it.
 */
const UNDELIVERED_API_ROUTES: Record<string, string> = {
  'api/v1/events/subtitle.status':
    'legacy inbound route; the control plane records the executor callback locally and publishes subtitle.status from AniDeck',
};

/**
 * Topics a producer routes into that the api has no payload type for.
 *
 * They are not read by anything in the api, so there is no declared field to compare the map
 * against. Listing them keeps the exemption visible: a new producer route to an unmodelled topic
 * fails this spec until either a payload type exists or someone writes down why it does not.
 */
const TOPICS_WITHOUT_API_PAYLOAD: Record<string, string> = {
  'file.renamed': 'Sonarr Rename lands here, but no subscriber exists and the api never reads it',
};

/**
 * Two spellings of one fact, accepted on purpose. `docs/contracts.md` documents `hash` for
 * `download.completed` while the producer map emits `info_hash` (and the api's reader handles
 * both); either side may be the one that moves first.
 */
const ALIASES: Record<string, string[][]> = {
  'download.completed': [['hash', 'info_hash']],
};

const apiTopicSet = new Set([...appTopics(), ...topicCasts()]);

/** Field names an interface declares, computed keys (`narrow_to_episodes`) resolved. */
const declaredFields = (topic: string): string[] => {
  const spec = API_PAYLOADS[topic];
  if (spec === undefined) throw new Error(`no api payload type is modelled for ${topic}`);
  return [
    ...new Set(
      spec.types.flatMap((name) => interfaceFields(spec.file, name).map((field) => field.name)),
    ),
  ];
};

/** Topics a producer routes into, deduplicated. */
const routeTopics = (producer: { routes?: Record<string, string[]> }): string[] => [
  ...new Set(Object.values(producer.routes ?? {}).flat()),
];

/** Subscribers whose webhook points at the api container. */
const apiWebhooks = (): { topic: string; url: string }[] =>
  Object.entries(TOPOLOGY.topics).flatMap(([topic, entry]) =>
    (entry.subscribers ?? []).flatMap((subscriber) => {
      const url = typeof subscriber['url'] === 'string' ? subscriber['url'] : null;
      if (subscriber['kind'] !== 'webhook' || url === null) return [];
      return new URL(url).hostname === API_HOST ? [{ topic, url }] : [];
    }),
  );

describe('events.json — topics and subscribers', () => {
  it('gives every topic a description and every subscriber a usable target', () => {
    const problems: string[] = [];
    for (const [topic, entry] of Object.entries(TOPOLOGY.topics)) {
      if (typeof entry.description !== 'string' || entry.description.trim() === '') {
        problems.push(`${topic}: no description`);
      }
      for (const subscriber of entry.subscribers ?? []) {
        const name = String(subscriber['name']);
        if (typeof subscriber['name'] !== 'string' || subscriber['name'] === '') {
          problems.push(`${topic}: a subscriber has no name`);
        }
        if (subscriber['kind'] === 'webhook' && typeof subscriber['url'] !== 'string') {
          problems.push(`${topic}/${name}: webhook without url`);
        }
        if (subscriber['kind'] === 'command' && typeof subscriber['command'] !== 'string') {
          problems.push(`${topic}/${name}: command without command`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('has a default topic that exists', () => {
    expect(Object.keys(TOPOLOGY.topics)).toContain(TOPOLOGY.default_topic);
  });

  it('publishes every activity into a topic that exists', () => {
    const missing = TOPOLOGY.activities.filter(
      (activity) => TOPOLOGY.topics[activity.topic] === undefined,
    );
    expect(missing).toEqual([]);
  });

  it('routes every producer event into a topic that exists', () => {
    const missing: string[] = [];
    for (const [producer, entry] of Object.entries(TOPOLOGY.producers)) {
      for (const topic of routeTopics(entry)) {
        if (TOPOLOGY.topics[topic] === undefined) missing.push(`${producer} -> ${topic}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('handles, in the api, every topic delivered to it by a webhook', () => {
    // `AppTopic` is the pinned union; the three topics added after it are asserted with a cast in
    // the feature that handles them, so the union plus the casts is the api's real topic set.
    const unknown = apiWebhooks()
      .map((webhook) => webhook.topic)
      .filter((topic) => !apiTopicSet.has(topic));
    expect(unknown).toEqual([]);
  });

  it('declares every AppTopic and every cast topic in the topology', () => {
    // The other direction: the api cannot name a topic the hub does not know — the publish would
    // land on a 404 and the subscriber would never receive anything.
    const undocumented = [...apiTopicSet].filter((topic) => TOPOLOGY.topics[topic] === undefined);
    expect(undocumented).toEqual([]);
  });
});

describe('events.json — webhooks resolve to Nest routes', () => {
  it('points every api webhook at a controller route that answers a POST', () => {
    const routes = new Set(
      controllerRoutes()
        .filter((route) => route.posts)
        .map((route) => route.path),
    );
    const orphans = apiWebhooks().flatMap((webhook) => {
      const path = new URL(webhook.url).pathname.replace(/^\/+/, '');
      return routes.has(path) ? [] : [`${webhook.topic} -> /${path}`];
    });
    expect(orphans).toEqual([]);
  });

  it('has a webhook in the topology for every api event route', () => {
    // A controller nobody delivers to is a route that can rot silently; the hub retries it only if
    // the topology names it. Reviewed exceptions live in UNDELIVERED_API_ROUTES with their reason.
    const delivered = new Set(
      apiWebhooks().map((webhook) => new URL(webhook.url).pathname.replace(/^\/+/, '')),
    );
    const undelivered = controllerRoutes()
      .filter((route) => route.path.startsWith(API_PATH_PREFIX))
      .map((route) => route.path)
      .filter((path) => !delivered.has(path) && UNDELIVERED_API_ROUTES[path] === undefined);
    expect(undelivered).toEqual([]);
  });
});

describe('events.json — translation control plane topology', () => {
  it('does not subscribe the translator to media.imported', () => {
    const subscribers = TOPOLOGY.topics['media.imported']?.subscribers ?? [];
    const names = subscribers.map((subscriber) => subscriber['name']);
    expect(names).not.toContain('translator');
    expect(names).toContain('jellyfin-refresh');
  });

  it('does not deliver subtitle.status to the legacy api webhook, while the topic stays valid', () => {
    const topic = TOPOLOGY.topics['subtitle.status'];
    expect(topic).toBeDefined();
    expect(topic?.description?.trim()).not.toBe('');
    const names = (topic?.subscribers ?? []).map((subscriber) => subscriber['name']);
    expect(names).not.toContain('api-subtitle-status');
  });

  it('publishes subtitle.status from AniDeck, not from a translator hub producer', () => {
    expect(TOPOLOGY.producers['translator']).toBeUndefined();
    expect(TOPOLOGY.producers['sonarr']).toBeDefined();
    expect(TOPOLOGY.producers['transmission']).toBeDefined();
  });
});

describe('events.json — producer fields are declared by the api payload', () => {
  it('reads a computed key by its wire name, so the narrowing flag is compared as sent', () => {
    // `narrow_to_episodes` is declared through a constant (`narrow${'_'}to${'_'}episodes`) so the
    // type is not a second data-flow site of the flag. If the AST reader failed to resolve it, the
    // field would vanish from every comparison in this block without a failure.
    expect(declaredFields('download.queued')).toContain('narrow_to_episodes');
  });

  it('declares every field a producer maps, in at least one payload of the topics it feeds', () => {
    // A producer's field map is global: it is applied to every event that producer sends, and each
    // routed topic's payload legitimately uses a subset of it (Sonarr's map feeds five topics at
    // once). So a key is justified by any one of the producer's api-modelled payloads — and a
    // rename that no payload declares fails, which is the drift this check exists for.
    const problems: string[] = [];
    for (const [producer, entry] of Object.entries(TOPOLOGY.producers)) {
      const topics = routeTopics(entry);
      for (const topic of topics) {
        if (API_PAYLOADS[topic] === undefined && TOPICS_WITHOUT_API_PAYLOAD[topic] === undefined) {
          problems.push(`${producer} routes to ${topic}, which has no api payload type`);
        }
      }
      const declared = new Set(
        topics
          .filter((topic) => API_PAYLOADS[topic] !== undefined)
          .flatMap((topic) => declaredFields(topic)),
      );
      for (const field of Object.keys(entry.fields ?? {})) {
        if (declared.has(field)) continue;
        if (IGNORED_FIELDS[`${producer}.${field}`] !== undefined) continue;
        problems.push(`${producer}.${field} is declared by no api payload of ${topics.join(', ')}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('keeps every field the api declares for a delivered topic reachable from the producer', () => {
    // The api reading a field nobody sends is the other half of the same bug: the reader exists,
    // the value never arrives. Only a topic a producer's field map actually feeds is judged this
    // way — `airing.scan` and `torrent.watchdog.tick` are published by hub activities, which carry
    // their own payload, and for a topic the api publishes the map belongs to a different producer
    // shape (`sonarr`'s events are not this api's payloads).
    const routed = new Set(
      Object.values(TOPOLOGY.producers).flatMap((entry) => routeTopics(entry)),
    );
    const delivered = new Set(
      apiWebhooks()
        .map((webhook) => webhook.topic)
        .filter((topic) => routed.has(topic)),
    );
    const problems: string[] = [];

    for (const topic of delivered) {
      const producers = Object.entries(TOPOLOGY.producers).filter(([, entry]) =>
        routeTopics(entry).includes(topic),
      );
      if (producers.length !== 1) {
        problems.push(`${topic}: expected exactly one producer, found ${producers.length}`);
        continue;
      }
      const [producer, entry] = producers[0]!;
      const fields = entry.fields ?? {};
      const produced = new Set(Object.keys(fields));
      const declared = declaredFields(topic);

      // What the api declares, the producer must send (aliases and reviewed exceptions aside).
      for (const field of declared) {
        const accepted = [
          field,
          ...((ALIASES[topic] ?? []).find((group) => group.includes(field)) ?? []),
        ];
        if (accepted.some((name) => produced.has(name))) continue;
        problems.push(`${topic}: the api declares ${field}, ${producer} never sends it`);
      }
      // And what the producer sends, the api must declare: this is `download.completed`'s bug, a
      // field renamed on the producer side that the api would read as `undefined`.
      for (const field of produced) {
        if (declared.includes(field)) continue;
        if (IGNORED_FIELDS[`${producer}.${field}`] !== undefined) continue;
        problems.push(`${topic}: ${producer} sends ${field}, the api declares no such field`);
      }
    }

    expect(problems).toEqual([]);
  });

  it('spells the torrent hash info_hash in the topology and lets the api read both spellings', () => {
    // docs/contracts.md documents `download.completed` with `hash`; the transmission producer maps
    // its `/hash` into a field named `info_hash` (events.json), and that is the name the hub
    // delivers. The topology is the source of truth here: the producer name is asserted, and the
    // api's payload type declares both spellings so the same subscriber works against either
    // (QueueEventService.resolveDownload reads `hash` first, then `info_hash`).
    const fields = TOPOLOGY.producers['transmission']?.fields ?? {};
    expect(fields['info_hash']).toBe('/hash');
    expect(Object.keys(fields)).not.toContain('hash');

    const declared = declaredFields('download.completed');
    expect(declared).toContain('info_hash');
    expect(declared).toContain('hash');
  });

  it('keeps the download.completed fixture, its schema and the topology on the same spelling', () => {
    const schema = readJson<Json>('contracts/hub/topics/download.completed.v1.schema.json');
    const fixture = readJson<Json>(
      'apps/api/test/contract/fixtures/payloads/download.completed.json',
    );

    expect(fixture).toHaveProperty('info_hash');
    expect(fixture).not.toHaveProperty('hash');
    expect(isValid(schema, fixture)).toBe(true);

    // A rename to a third spelling is neither of the two accepted ones, so it is a contract break.
    const { info_hash: hash, ...withoutHash } = fixture;
    expect(isValid(schema, { ...withoutHash, torrent_hash: hash })).toBe(false);
    // Either documented spelling alone is enough; both is not required.
    expect(isValid(schema, { ...withoutHash, hash: hash })).toBe(true);
  });
});
