/**
 * Wire shapes of the pack-file selection routes (task T9.20, docs/contracts.md).
 *
 * `TorrentFileDTO` is the live view of one Transmission file; `QueueFilesResultDTO` echoes the
 * selection the api published so the UI can toast the exact count.
 */

export interface TorrentFileDto {
  index: number;
  name: string;
  size: number;
  bytesCompleted: number;
  wanted: boolean;
}

export interface QueueFilesResultDto {
  downloadId: string;
  files: number[];
}
