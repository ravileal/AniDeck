import { useCallback, useState } from 'react';
import type { EpisodeDTO } from '../../api/types';
import { rowKey } from './rows';

/**
 * `season:number` of the one row with an action in flight (T20.1). Siblings stay disabled while it
 * is set, so two verbs never race on the same season read.
 */
export interface RowBusy {
  key: string | null;
  /** Marks the row busy; called before the request goes out. */
  begin: (row: EpisodeDTO) => void;
  /** Clears the mark; called when the request settles, success or failure. */
  end: () => void;
}

export function useRowBusy(): RowBusy {
  const [key, setKey] = useState<string | null>(null);
  const begin = useCallback((row: EpisodeDTO): void => setKey(rowKey(row)), []);
  const end = useCallback((): void => setKey(null), []);
  return { key, begin, end };
}
