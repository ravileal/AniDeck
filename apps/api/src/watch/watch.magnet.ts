/**
 * The magnet the player must fetch for a release (T37 F6 S3, "assistir enquanto baixa").
 *
 * The player has its own torrent client and its own contract: `POST /api/torrents` takes exactly
 * one field, `magnet`, and answers 400 unless the string starts with `magnet:?` **and** carries
 * `xt=urn:btih:` (`~/projects/torrent-play-poc/app/main.py`, `_add_torrent`). A `.torrent` URL is
 * not accepted at all, which is why the release's `torrent_url` handle — the fallback the queue
 * uses for TokyoTosho rows — cannot be handed over: it is reported, never sent.
 *
 * Three rules, in this order:
 *
 * 1. **the magnet the caller already has** (the queue row's `magnet`, which `GrabService` copied
 *    from the release) — used as is, except that a missing `dn` and missing announce URLs are
 *    filled in. A bare `magnet:?xt=urn:btih:…` only finds peers through DHT, and the media-stack
 *    executor already measured what that costs: 36 s of a dead swarm, no metadata, no file list;
 * 2. **the infohash alone** → `magnet:?xt=urn:btih:<hash>` plus `dn=<title>` and the announce URLs
 *    the tracker's own feeds publish;
 * 3. **nothing**: no magnet and no infohash means this release has no handle the player can use,
 *    and the caller answers `magnet_unavailable` instead of inventing a torrent.
 */
import { normaliseInfoHash } from '@ravileal/anime-tracker-domain';

/**
 * Announce URLs the tracker's own feeds publish, in feed order and de-duplicated.
 *
 * Taken from `fixtures/rss/tokyotosho-yagate-kimi-ni-naru.xml` — the magnets that indexer serves
 * — so nothing here is invented. They are added only to the player's magnet (the api-side magnet
 * of `download.queued` is unchanged: the executor gets the hash it already had).
 */
export const FEED_TRACKERS: readonly string[] = [
  'http://nyaa.tracker.wf:7777/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://tracker.coppersurfer.tk:6969/announce',
  'udp://exodus.desync.com:6969/announce',
];

/** Whatever the caller knows about the release the player should fetch. */
export interface MagnetSource {
  /** Magnet the release/queue row already carries, when it has one. */
  readonly magnet?: string | null;
  /** Invariant of the tracker: feeds and Transmission both send hex. */
  readonly infoHash?: string | null;
  /** Human name for `dn=`; empty when unknown, which simply omits the parameter. */
  readonly title?: string | null;
  /** The feed item's handle: a `.torrent` URL for some indexers, a page URL for others. */
  readonly guid?: string | null;
}

export interface Magnet {
  /** The string to hand the player. */
  readonly magnet: string;
  /** Which rule produced it, for the log line and the tests. */
  readonly source: 'release' | 'info_hash';
}

/**
 * Magnet for the player, or `null` when this release offers nothing the player can take.
 *
 * `tr`/`dn` are written by hand instead of through `URLSearchParams`: the latter escapes the
 * colons of `xt=urn:btih:` to `%3A`, and the player's own gate looks for the literal prefix.
 */
export const magnetForRelease = (source: MagnetSource): Magnet | null => {
  const own = usableMagnet(source.magnet);
  const title = (source.title ?? '').trim();

  if (own !== null) {
    return { magnet: withDefaults(own, title), source: 'release' };
  }

  const hash = normaliseInfoHash(source.infoHash ?? '');
  if (hash === '') return null;

  const params = [`xt=urn:btih:${encodeURIComponent(hash)}`];
  if (title !== '') params.push(`dn=${encodeURIComponent(title)}`);
  for (const tracker of FEED_TRACKERS) params.push(`tr=${encodeURIComponent(tracker)}`);

  return { magnet: `magnet:?${params.join('&')}`, source: 'info_hash' };
};

/**
 * `magnet:` URL of the release, only when it is one the player would accept.
 *
 * `null` for a missing field and for a magnet without `xt=urn:btih:` — a `magnet:?dn=…`-only
 * string is not a torrent identity, and the player answers 400 for it.
 */
export const usableMagnet = (value: string | null | undefined): string | null => {
  const magnet = (value ?? '').trim();
  if (!/^magnet:\?/i.test(magnet)) return null;
  return /xt=urn:btih:/i.test(magnet) ? magnet : null;
};

/**
 * The `.torrent` URL a release offers, when its `guid` is one (a `https://…/x.torrent` feed item).
 *
 * Never sent anywhere: the player cannot take it. It is named in the log line of a
 * `magnet_unavailable` answer, so a failing episode says what handle it *did* have.
 */
export const torrentUrlOf = (guid: string | null | undefined): string | null => {
  const url = (guid ?? '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  return /\.torrent(\?|#|$)/i.test(url) ? url : null;
};

/**
 * `magnet` with a `dn` and the feed trackers it does not carry yet.
 *
 * Only ever adds: a magnet that already names its trackers (`&tr=` from the feed) keeps every one
 * of them and gains nothing, so the answer to "what did you send?" is still the release's magnet
 * plus the two defaults it was missing.
 */
const withDefaults = (magnet: string, title: string): string => {
  const parts: string[] = [magnet];
  if (title !== '' && !/(^|[?&])dn=/i.test(magnet)) parts.push(`dn=${encodeURIComponent(title)}`);

  const present = new Set(announcesOf(magnet));
  for (const tracker of FEED_TRACKERS) {
    if (!present.has(tracker)) parts.push(`tr=${encodeURIComponent(tracker)}`);
  }
  return parts.join('&');
};

/** Announce URLs a magnet already carries, decoded and lower-cased for comparison. */
const announcesOf = (magnet: string): string[] =>
  magnet
    .split(/[&?]/)
    .filter((part) => /^tr=/i.test(part))
    .map((part) => {
      const raw = part.slice(3);
      try {
        return decodeURIComponent(raw).trim().toLowerCase();
      } catch {
        return raw.trim().toLowerCase();
      }
    });
