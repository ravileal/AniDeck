import type { ReactElement } from 'react';
import type { TvFocusApi } from '../useTvFocus';
import { TV_SEASON_STOP_ROWS } from './seasonStopMap';
import {
  sameWindow,
  seasonWindowLabel,
  TV_SEASON_TAB_IDS,
  TV_SEASON_TABS,
  windowKey,
} from './seasonWindows';
import type { SeasonWindow, TvSeasonTab } from './seasonWindows';

/**
 * The header: the title, the cour on screen, the three windows and — only while «passadas» is on —
 * the four past cours as a second row of chips.
 *
 * Every control is a stop of the ring with an explicit `data-card-id`, so the remote and the pointer
 * reach the same control the same way (`tab:<id>`, `past:<season:year>`).
 */
export interface SeasonHeaderProps {
  tab: TvSeasonTab;
  /** The four cours before the current one, newest first. */
  pasts: readonly SeasonWindow[];
  selected: SeasonWindow;
  ring: TvFocusApi;
  /** The screen owns the ring; while the top bar has it, no chip is painted either (v8 defect 3). */
  painted: boolean;
  onFocus: (row: number, index: number) => void;
  onSelectTab: (id: TvSeasonTab) => void;
  onSelectWindow: (window: SeasonWindow) => void;
}

export function SeasonHeader(props: SeasonHeaderProps): ReactElement {
  const { onFocus, onSelectTab, onSelectWindow, painted, pasts, ring, selected, tab } = props;

  return (
    <header className="tv-season-head">
      <div className="tv-season-titles">
        <h2 className="tv-home-heading">Lançamentos</h2>
        <p className="tv-season-subtitle">
          {`${seasonWindowLabel(selected)} · todos os animes da temporada, estejam na biblioteca ou não`}
        </p>
      </div>
      <div className="tv-season-windows">
        <div className="tv-season-tabs" role="group" aria-label="Temporada">
          {TV_SEASON_TAB_IDS.map((id, index) => (
            <button
              key={id}
              type="button"
              className="tv-season-tab"
              data-tv-card
              data-card-id={`tab:${id}`}
              data-active={tab === id ? 'true' : 'false'}
              data-focused={
                painted && ring.isFocused(TV_SEASON_STOP_ROWS.tabs, index) ? 'true' : 'false'
              }
              aria-pressed={tab === id}
              ref={ring.registerCard(TV_SEASON_STOP_ROWS.tabs, index)}
              onPointerDown={() => onFocus(TV_SEASON_STOP_ROWS.tabs, index)}
              onClick={() => {
                onFocus(TV_SEASON_STOP_ROWS.tabs, index);
                onSelectTab(id);
              }}
            >
              {TV_SEASON_TABS[id]}
            </button>
          ))}
        </div>

        {tab === 'past' ? (
          <div
            className="tv-season-tabs tv-season-pasts"
            role="group"
            aria-label="Temporadas passadas"
          >
            {pasts.map((window, index) => (
              <button
                key={windowKey(window)}
                type="button"
                className="tv-season-tab"
                data-tv-card
                data-card-id={`past:${windowKey(window)}`}
                data-active={sameWindow(window, selected) ? 'true' : 'false'}
                data-focused={
                  painted && ring.isFocused(TV_SEASON_STOP_ROWS.past, index) ? 'true' : 'false'
                }
                aria-pressed={sameWindow(window, selected)}
                ref={ring.registerCard(TV_SEASON_STOP_ROWS.past, index)}
                onPointerDown={() => onFocus(TV_SEASON_STOP_ROWS.past, index)}
                onClick={() => {
                  onFocus(TV_SEASON_STOP_ROWS.past, index);
                  onSelectWindow(window);
                }}
              >
                {seasonWindowLabel(window)}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </header>
  );
}
