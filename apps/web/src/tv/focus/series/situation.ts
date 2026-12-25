/**
 * The series monitor toggle: whether the tracker follows this series, written as the desktop's two
 * flags (S2, pedido 3; spec 69).
 *
 * There is no `status` field on the api: `PATCH /api/v1/series/:id` takes two booleans
 * (`monitored`/`autoDownload`, `UpdateSeriesDto`), which is exactly what the desktop's own toggles
 * send. The toggle therefore writes the canonical pair and derives its active state only from
 * `monitored` — so the screen cannot claim a situation the api does not have.
 */

export interface MonitorToggle {
  key: typeof MONITOR_CHIP_KEY;
  label: string;
  active: boolean;
  /** What pressing it will do, in one line under the toggle. */
  description: string;
  flags: { monitored: boolean; autoDownload: boolean };
}

export const MONITOR_CHIP_KEY = 'situation:monitor';

const ON: MonitorToggle = {
  key: MONITOR_CHIP_KEY,
  label: 'Monitorando',
  active: true,
  description: 'para de monitorar os novos episódios',
  flags: { monitored: true, autoDownload: true },
};

const OFF: MonitorToggle = {
  key: MONITOR_CHIP_KEY,
  label: 'Monitorar',
  active: false,
  description: 'monitora os novos episódios e baixa sozinho',
  flags: { monitored: false, autoDownload: false },
};

/**
 * The single toggle, in the canonical pairs: on (`Monitorando`) writes `{true,true}`, off
 * (`Monitorar`) writes `{false,false}`. Legacy mixed pairs follow `monitored` alone.
 */
export const monitorToggle = (tracking: {
  monitored: boolean;
  autoDownload: boolean;
}): MonitorToggle => {
  const toggle = tracking.monitored ? ON : OFF;
  return { ...toggle, flags: { ...toggle.flags } };
};

/** The pair the next toggle writes: on → off, off → on. */
export const toggledTracking = (tracking: {
  monitored: boolean;
  autoDownload: boolean;
}): { monitored: boolean; autoDownload: boolean } =>
  tracking.monitored ? { ...OFF.flags } : { ...ON.flags };
