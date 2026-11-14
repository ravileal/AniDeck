import { realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

/**
 * A library file, if and only if it really is one (T36, reused by T37 F5).
 *
 * `episode_files.path` is a claim; this is the check behind it. The path is canonicalised with
 * `realpath` and must land inside the canonical `LIBRARY_PATH`, and it must be a regular file. Both
 * sides of the wire repeat it — the api before it answers a playback or a thumbnail URL, the player
 * against its own `LIBRARY_ROOT` before it reads a byte — so a stale row cannot talk either of them
 * into touching something outside the library.
 *
 * `null` means "there is nothing to serve": missing file, dangling symlink, unreadable directory or
 * a path that escapes the root. It never throws, because a stale row is a data problem, not a
 * request failure.
 */
export const resolveLibraryFile = (libraryPath: string, candidate: string): string | null => {
  if (candidate.trim() === '') return null;
  try {
    const root = realpathSync(resolve(libraryPath));
    const target = realpathSync(resolve(candidate));
    const inside = target === root || target.startsWith(root + sep);
    if (!inside) return null;
    return statSync(target).isFile() ? target : null;
  } catch {
    return null;
  }
};

/**
 * The `ref` every `/hls/local/…` and `/thumb/local/…` route takes: the absolute path in base64url.
 *
 * Base64url (not base64) because the value travels in a URL path segment, and the player decodes it
 * and validates it against its own `LIBRARY_ROOT` — which is why both containers must mount the
 * library at the same path.
 */
export const libraryRef = (path: string): string => Buffer.from(path, 'utf8').toString('base64url');
