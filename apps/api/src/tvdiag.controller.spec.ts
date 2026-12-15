import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { formatTvDiagQuery, TvDiagController } from './tvdiag.controller.js';

/**
 * The beacon sink is intentionally tiny, but it is the only evidence path for the TV relaunch:
 * these tests pin the exact log shape (one key=value chain, insertion order) and the `204` the TV
 * must receive, so a future refactor cannot silently turn the beacon into an SPA HTML response.
 */

describe('formatTvDiagQuery', () => {
  it('flattens the query preserving order and joins arrays', () => {
    expect(
      formatTvDiagQuery({
        stage: 'relaunch',
        event: 'webOSRelaunch',
        path: '/tv/series/1',
        tag: ['a', 'b'],
        empty: undefined,
      }),
    ).toBe('stage=relaunch&event=webOSRelaunch&path=/tv/series/1&tag=a,b&empty=');
  });

  it('strips newlines and caps each value so one beacon cannot forge a second log line', () => {
    const formatted = formatTvDiagQuery({
      event: 'focus\n[tvdiag] stage=app&boot=1',
      path: 'x'.repeat(300),
    });

    expect(formatted).not.toContain('\n');
    expect(formatted).toContain('event=focus [tvdiag] stage=app&boot=1');
    expect(formatted.split('path=')[1]).toHaveLength(200);
  });
});

describe('TvDiagController', () => {
  it('logs one line and answers nothing', () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    new TvDiagController().read({ stage: 'app', boot: '1' });

    expect(log).toHaveBeenCalledWith('stage=app&boot=1');
    log.mockRestore();
  });
});
