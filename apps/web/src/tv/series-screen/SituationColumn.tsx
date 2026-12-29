import type { ReactElement } from 'react';
import type { TvChip } from '../tvSeriesScreen';
import { CHIP_ROW, REMOVE_ROW } from '../tvSeriesScreen';
import type { TvFocusApi } from '../useTvFocus';

/**
 * The single monitor toggle, its hint, the series' own removal and the screen's two messages (S2,
 * T44/T54; spec 69).
 *
 * The buttons are stops of the ring (`CHIP_ROW` and `REMOVE_ROW`), so they take the ring's own ref
 * and `data-focused`; the pointer's two halves — focus on press down, activate on click — are the
 * same split the season uses (T40 §1). The removal sits outside the `Situação da série` group on
 * purpose: it is not a situation.
 */
export interface SituationColumnProps {
  /** The monitor toggle, in ring order. */
  chips: readonly TvChip[];
  /** The screen's ring: these buttons are its stops. */
  ring: TvFocusApi;
  /** The sentence under the chips: removal, focused chip, or the untouched column. */
  hint: string;
  /** The season has landed; before that neither the chips nor the removal exist. */
  hasSeries: boolean;
  /** The ring is on the removal stop. */
  removeStopFocused: boolean;
  /** The screen owns the ring; with the top bar holding it, no chip is painted (v8 defect 3). */
  painted: boolean;
  /** The series' own removal is in flight. */
  removingSeries: boolean;
  /** The refusal line, in the api's words. */
  notice: string | null;
  /** What the screen just did, in the accent tone. */
  flash: string | null;
  onFocusChip: (index: number) => void;
  onActivateChip: (index: number) => void;
  onFocusRemove: () => void;
  onRemove: () => void;
}

export function SituationColumn({
  chips,
  ring,
  hint,
  hasSeries,
  painted,
  removeStopFocused,
  removingSeries,
  notice,
  flash,
  onFocusChip,
  onActivateChip,
  onFocusRemove,
  onRemove,
}: SituationColumnProps): ReactElement {
  return (
    <>
      {chips.length > 0 ? (
        <div className="tv-series-chips" role="group" aria-label="Situação da série">
          {chips.map((chip, index) => (
            <button
              type="button"
              key={chip.key}
              className="tv-series-chip"
              data-tv-card
              data-chip-id={chip.key}
              data-active={chip.active ? 'true' : 'false'}
              data-focused={painted && ring.isFocused(CHIP_ROW, index) ? 'true' : 'false'}
              tabIndex={-1}
              ref={ring.registerCard(CHIP_ROW, index)}
              onPointerDown={() => onFocusChip(index)}
              onClick={() => onActivateChip(index)}
              aria-pressed={chip.active}
              aria-label={chip.label}
            >
              <span className="tv-series-chip-label">{chip.label}</span>
            </button>
          ))}
        </div>
      ) : null}

      <p className="tv-series-chip-hint" data-tv-chip-hint>
        {hint}
      </p>

      {/* The series' own destructive verb (T44, one press since T54), the last stop of the left
          column. It sits outside the `Situação da série` group on purpose: it is not a situation. */}
      {hasSeries ? (
        <div className="tv-series-removal" data-tv-removal-surface>
          <button
            type="button"
            className="tv-series-chip tv-series-remove"
            data-tv-card
            data-tv-remove-series
            data-focused={painted && removeStopFocused ? 'true' : 'false'}
            data-removing={removingSeries ? 'true' : 'false'}
            tabIndex={-1}
            ref={ring.registerCard(REMOVE_ROW, 0)}
            onPointerDown={onFocusRemove}
            onClick={onRemove}
            aria-label="Remover da biblioteca"
          >
            {removingSeries ? 'Removendo…' : 'Remover da biblioteca'}
          </button>
        </div>
      ) : null}

      {notice === null ? null : (
        <p className="tv-series-notice" role="alert">
          {notice}
        </p>
      )}

      {flash === null ? null : (
        <p className="tv-series-flash" role="status" data-tone="success">
          {flash}
        </p>
      )}
    </>
  );
}
