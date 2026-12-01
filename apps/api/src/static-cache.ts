import type { NextFunction, Response } from 'express';
import { join, sep } from 'node:path';

/**
 * `Cache-Control` policy of the static ingress (task T1.3).
 *
 * The rule is the reason a bundler hashes file names: a URL whose bytes change when the content
 * changes may be cached forever, and everything else must be revalidated on every load. Without
 * the second half a browser keeps a stale `index.html` — and therefore the old hashed bundle —
 * after a deploy; without the first every asset load pays a round trip for bytes that never change
 * under that URL.
 */

/** Every file whose URL does not change with its bytes (`index.html`, the favicon): revalidate. */
export const DOCUMENT_CACHE = 'no-cache';

/** A content-hashed asset: the URL changes whenever the bytes do. */
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

/**
 * True for a file Vite fingerprinted (everything under `<root>/assets/`). Keyed on the directory,
 * not on a hash-looking file name: the bundler owns that directory and only emits content-addressed
 * names there, so a new name always means new bytes.
 */
export const isHashedAsset = (filePath: string, root: string): boolean =>
  filePath.startsWith(`${join(root, 'assets')}${sep}`);

/** `Cache-Control` of one served file: immutable only where the URL is content-addressed. */
export const cacheControlFor = (filePath: string, root: string): string =>
  isHashedAsset(filePath, root) ? IMMUTABLE_CACHE : DOCUMENT_CACHE;

/** `setHeaders` hook for `express.static`, bound to the bundle root it is serving. */
export const setCacheHeaders =
  (root: string) =>
  (response: Response, filePath: string): void => {
    response.setHeader('Cache-Control', cacheControlFor(filePath, root));
  };

/**
 * Answers the SPA fallback with the document's revalidate policy. `root` + a relative name is the
 * form Express 5 resolves correctly; an absolute path alone is re-joined against an undefined root
 * by `send` and ends as a 404.
 */
export const sendDocument = (response: Response, root: string, next: NextFunction): void => {
  const options = { root, headers: { 'Cache-Control': DOCUMENT_CACHE } };
  response.sendFile('index.html', options, (error?: Error) => {
    if (error) next(error);
  });
};
