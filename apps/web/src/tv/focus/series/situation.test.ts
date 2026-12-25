import { describe, expect, it } from 'vitest';
import { MONITOR_CHIP_KEY, monitorToggle, toggledTracking } from './situation';

/**
 * Spec 69: the single monitoring toggle replaces the three situation chips. The state is derived
 * only from `monitored`; the canonical pair written on every toggle is `{true,true}` (on) or
 * `{false,false}` (off), including when the series arrived with a legacy mixed pair.
 */

const pairs = [
  { monitored: true, autoDownload: true },
  { monitored: true, autoDownload: false },
  { monitored: false, autoDownload: false },
  { monitored: false, autoDownload: true },
] as const;

describe('monitorToggle', () => {
  it('uses the single monitor chip key', () => {
    expect(MONITOR_CHIP_KEY).toBe('situation:monitor');
    expect(monitorToggle({ monitored: true, autoDownload: true }).key).toBe('situation:monitor');
    expect(monitorToggle({ monitored: false, autoDownload: false }).key).toBe('situation:monitor');
  });

  it.each([
    [
      { monitored: true, autoDownload: true },
      true,
      'Monitorando',
      'para de monitorar os novos episódios',
      { monitored: true, autoDownload: true },
    ],
    [
      { monitored: true, autoDownload: false },
      true,
      'Monitorando',
      'para de monitorar os novos episódios',
      { monitored: true, autoDownload: true },
    ],
    [
      { monitored: false, autoDownload: false },
      false,
      'Monitorar',
      'monitora os novos episódios e baixa sozinho',
      { monitored: false, autoDownload: false },
    ],
    [
      { monitored: false, autoDownload: true },
      false,
      'Monitorar',
      'monitora os novos episódios e baixa sozinho',
      { monitored: false, autoDownload: false },
    ],
  ] as const)(
    'derives %o as %s / %s with its canonical flags',
    (tracking, active, label, description, flags) => {
      const toggle = monitorToggle(tracking);
      expect(toggle).toEqual({
        key: 'situation:monitor',
        label,
        active,
        description,
        flags,
      });
    },
  );

  it('never carries the removed Automático or Pausada vocabulary', () => {
    const rendered = pairs.map((pair) => JSON.stringify(monitorToggle(pair))).join(' ');
    expect(rendered).not.toContain('Automático');
    expect(rendered).not.toContain('Pausada');
  });

  it('is deterministic: repeated calls answer the same object', () => {
    for (const pair of pairs) {
      expect(monitorToggle(pair)).toEqual(monitorToggle(pair));
    }
  });
});

describe('toggledTracking', () => {
  it.each([
    [
      { monitored: true, autoDownload: true },
      { monitored: false, autoDownload: false },
    ],
    [
      { monitored: true, autoDownload: false },
      { monitored: false, autoDownload: false },
    ],
    [
      { monitored: false, autoDownload: false },
      { monitored: true, autoDownload: true },
    ],
    [
      { monitored: false, autoDownload: true },
      { monitored: true, autoDownload: true },
    ],
  ] as const)('inverts %o into %o', (tracking, next) => {
    expect(toggledTracking(tracking)).toEqual(next);
  });

  it('round-trips the canonical pair and is deterministic', () => {
    const on = { monitored: true, autoDownload: true };
    const off = toggledTracking(on);
    expect(off).toEqual({ monitored: false, autoDownload: false });
    expect(toggledTracking(off)).toEqual(on);
    expect(toggledTracking(on)).toEqual(toggledTracking(on));
  });
});
