import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@ravileal/ui/styles.css';
import './theme.css';
import './tv/tv.css';
import { App } from './App';

const container = document.getElementById('root');

if (!container) {
  throw new Error('Missing #root element in index.html');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
