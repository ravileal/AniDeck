/**
 * The situation chips: what the tracker is doing for this series, written as the desktop's two
 * flags (S2, pedido 3).
 *
 * There is no `status` field on the api: `PATCH /api/v1/series/:id` takes two booleans
 * (`monitored`/`autoDownload`, `UpdateSeriesDto`), which is exactly what the desktop's own toggles
 * send. A chip therefore writes the *pair*, and the active chip is derived from the flags the api
 * answered — so the screen cannot claim a situation the api does not have.
 */

/** How much the tracker is doing for this series, as the desktop's two flags describe it. */
export type SeriesSituation = 'downloading' | 'monitoring' | 'paused';

export interface SituationChip {
  id: SeriesSituation;
  label: string;
  /** What pressing it will do, in one line under the chips. */
  description: string;
  flags: { monitored: boolean; autoDownload: boolean };
}

/**
 * The three situations, spelled as the desktop's `monitored`/`autoDownload` pairs.
 *
 * The first chip says **Automático**, not "Baixando": on a series page the viewer is choosing what
 * the tracker does from now on, not narrating the one download that happens to be in flight. The id
 * stays `downloading` because it is what `situationOf` derives from the flags and what the markup
 * keys on — the words changed, the pair did not.
 */
export const SERIES_SITUATIONS: readonly SituationChip[] = Object.freeze([
  {
    id: 'downloading',
    label: 'Automático',
    description: 'baixa os episódios que faltam e acompanha os novos',
    flags: { monitored: true, autoDownload: true },
  },
  {
    id: 'monitoring',
    label: 'Monitorando',
    description: 'acompanha os novos episódios sem baixar sozinho',
    flags: { monitored: true, autoDownload: false },
  },
  {
    id: 'paused',
    label: 'Pausada',
    description: 'não baixa nem acompanha nada',
    flags: { monitored: false, autoDownload: false },
  },
] as const);

export const situationOf = (flags: {
  monitored: boolean;
  autoDownload: boolean;
}): SeriesSituation => {
  if (!flags.monitored && !flags.autoDownload) return 'paused';
  if (flags.monitored && flags.autoDownload) return 'downloading';
  return 'monitoring';
};

export const situationFlags = (
  id: SeriesSituation,
): { monitored: boolean; autoDownload: boolean } =>
  SERIES_SITUATIONS.find((chip) => chip.id === id)?.flags ?? {
    monitored: false,
    autoDownload: false,
  };
