import { createContext, useContext } from 'react';

const TvReadyContext = createContext<() => void>(() => {});

export function useTvReady(): () => void {
  return useContext(TvReadyContext);
}

export { TvReadyContext };
