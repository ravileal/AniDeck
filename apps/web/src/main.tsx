import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@ravileal/ui/styles.css';
// The player UI library's stylesheet (everything under `.lp-root`); it is the player's contract,
// so it ships with the app instead of being copied into `theme.css` (T38).
import '@ravileal/liveplay-player/player-ui.css';
import './theme.css';
import './tv/tv.css';
import { installTvRelaunch } from './tv/tvRelaunch';
import { App } from './App';

// webOS hands the second launcher tap to this document (`handlesRelaunch: true`); without the
// listener the tap does nothing. The module decides per event whether the client is a TV.
installTvRelaunch();

const container = document.getElementById('root');

if (!container) {
  throw new Error('Missing #root element in index.html');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
