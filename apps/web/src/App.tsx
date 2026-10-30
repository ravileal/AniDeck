import type { ReactElement } from 'react';

/**
 * Application shell. The routing, API client and library views arrive in phase P7;
 * for now this only proves the React + Vite + TypeScript pipeline works.
 */
export function App(): ReactElement {
  return (
    <main>
      <h1>anime-tracker</h1>
      <p>Self-hosted anime library manager — skeleton only.</p>
    </main>
  );
}
