/**
 * The torrent list the client holds, as the queue reconcile reads it (T-orphan).
 *
 * Kept out of `transmission.protocol.ts` on purpose: that file is the vocabulary of the file
 * listing, and this is a different question with a different failure mode — `[]` here is a real
 * answer ("the client holds nothing"), which is exactly what makes an absent torrent a verdict.
 */

/** The `torrent-get` answer of a pass that only asks which torrents the client holds. */
export interface TorrentHashesArguments {
  torrents?: { hashString?: string }[];
}

/**
 * Every `hashString` in the answer, trimmed, lower-cased and duplicate-free.
 *
 * An entry without a usable hash is dropped: the caller reads absence only from a hash it did not
 * receive, never from a field the client renamed.
 */
export const readTorrentHashes = (args: TorrentHashesArguments): string[] => {
  const hashes = (args.torrents ?? []).map((torrent) =>
    (torrent.hashString ?? '').trim().toLowerCase(),
  );
  return [...new Set(hashes.filter((hash) => hash !== ''))];
};
