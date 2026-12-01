import type { SeriesDetailDTO, UpdateSeriesInput } from '../../api/types';

/**
 * The two series flags the header can flip, and the two shapes a flip needs (T9.14).
 *
 * The switches are optimistic: the screen paints the new value before the api answers and rolls it
 * back when the write fails. Both fields are booleans with the same lifecycle, so the patch and the
 * rollback are written here once instead of copied per switch — and the `PATCH` body stays exactly
 * the one field that changed, which the api (and its tests) read as the intent.
 */
export type SeriesFlag = 'monitored' | 'autoDownload';

/** The `PATCH /series/:id` body for one flag: one field, never the whole series. */
export const flagPatch = (flag: SeriesFlag, value: boolean): UpdateSeriesInput =>
  flag === 'monitored' ? { monitored: value } : { autoDownload: value };

/** The local copy with one flag replaced, typed as the full series so nothing else can drift. */
export const withSeriesFlag = (
  series: SeriesDetailDTO,
  flag: SeriesFlag,
  value: boolean,
): SeriesDetailDTO =>
  flag === 'monitored' ? { ...series, monitored: value } : { ...series, autoDownload: value };
