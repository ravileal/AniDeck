/**
 * When a first-level library folder is worth adopting (T36, tightened by T96).
 *
 * Adoption exists for a folder whose files the database does not know: it creates the series the
 * folder names and registers what is below it. A folder nothing can be registered from — emptied by
 * a delete, or holding only subtitles and artwork — has no such file, and adopting it would
 * recreate the deleted anime as a zero-episode ghost on the next scan. So: a folder is adoptable
 * when a series already answers it, or when it holds at least one candidate video file.
 *
 * Pure, so the rule is testable without a filesystem walk and the scan itself keeps one branch.
 */
export const isAdoptable = (hasSeries: boolean, candidateCount: number): boolean =>
  hasSeries || candidateCount > 0;
