import path from 'node:path';
import type { ImportFile, UnmatchedFile } from './map.types.js';

/**
 * Which files in a torrent are video, and which of those are samples.
 *
 * A `sample` token in the name is conclusive. The size rule is relative on purpose: it only fires
 * when a genuinely large sibling exists, so a pack of small fixture files is not mistaken for an
 * all-sample torrent.
 */

/** Extensions the importer is allowed to place (plan §7 / task T6.1). */
export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  '.mkv',
  '.mp4',
  '.avi',
  '.m4v',
  '.webm',
]);

/**
 * A file at least this large is treated as the "real" content that makes smaller siblings samples.
 * The check is relative on purpose: a test/season pack made of tiny files is still importable,
 * while a 3 MB extra next to a 1 GB episode is a sample.
 */
export const SAMPLE_MIN_BYTES = 15 * 1024 * 1024;

const SAMPLE_NAME_RE = /(?:^|[^a-z0-9])sample(?:[^a-z0-9]|$)/i;

export function isVideoFile(filePath: string): boolean {
  return VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function isSampleName(filePath: string): boolean {
  return SAMPLE_NAME_RE.test(path.basename(filePath));
}

/**
 * The paths the planner treats as samples: every file whose name says so, plus the small videos
 * when a large sibling exists.
 */
export const samplePathsOf = (files: readonly ImportFile[]): Set<string> => {
  const videoFiles = files.filter((file) => isVideoFile(file.path));
  const namedSamples = new Set(
    videoFiles.filter((file) => isSampleName(file.path)).map((file) => file.path),
  );
  const remainingVideos = videoFiles.filter((file) => !namedSamples.has(file.path));
  const hasLargeSibling = remainingVideos.some((file) => file.size >= SAMPLE_MIN_BYTES);

  const samplePaths = new Set(namedSamples);
  if (!hasLargeSibling) return samplePaths;
  for (const file of remainingVideos) {
    if (file.size < SAMPLE_MIN_BYTES) samplePaths.add(file.path);
  }
  return samplePaths;
};

/** Classify the non-video and sample files into `unmatched`, warning on every sample. */
export const rejectNonVideos = (
  files: readonly ImportFile[],
  samplePaths: ReadonlySet<string>,
  unmatched: UnmatchedFile[],
  warnings: string[],
): ImportFile[] => {
  const candidates: ImportFile[] = [];
  for (const file of files) {
    if (!isVideoFile(file.path)) {
      unmatched.push({ path: file.path, reason: 'not_video' });
      continue;
    }
    if (samplePaths.has(file.path)) {
      unmatched.push({ path: file.path, reason: 'sample' });
      warnings.push(`ignored sample file: ${file.path}`);
      continue;
    }
    candidates.push(file);
  }
  return candidates;
};
