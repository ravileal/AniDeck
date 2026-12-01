/** One row of `settings`: a stable text key and its TEXT value (JSON when structured). */
export interface SettingsRow {
  key: string;
  value: string;
  updated_at: string;
}
