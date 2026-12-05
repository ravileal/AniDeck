import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ToastProvider } from '@ravileal/ui';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EpisodeDTO } from '../../api/types';
import { EpisodeOptionsModal } from '../components/EpisodeOptionsModal';
import { EpisodeActionsCell } from './EpisodeActionsCell';
import { EpisodeLeadControl } from './EpisodeLeadControl';
import { downloadRef, episodeFactory as episode } from '../../test/episodeRowHarness';

/**
 * The two surfaces a row opens: the failure explanation and the release picker ("menu") behind the
 * download control. Both must open on the press, close by their own way out, and hand the keyboard
 * back to the control that opened them — a dialog that drops focus on `<body>` leaves a keyboard
 * user at the top of the page after every read.
 */

vi.mock('../../api/playback', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/playback')>();
  return { ...actual, getPlayback: vi.fn().mockResolvedValue({ enabled: true }) };
});

vi.mock('../../api/releases', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/releases')>();
  return {
    ...actual,
    fetchEpisodeOptions: vi.fn().mockResolvedValue({ releases: [], searched: false }),
  };
});

afterEach(cleanup);

const failed = (): EpisodeDTO =>
  episode({
    status: 'failed',
    download: downloadRef({ state: 'failed', phase: 'failed', lastError: 'no_healthy_peers' }),
  });

/** The failure trigger lives in the action cell; this harness mounts the same slot it uses. */
function FailureSlot({ target }: { target: EpisodeDTO }): ReactElement {
  return (
    <EpisodeActionsCell
      episode={target}
      code="E02"
      finished={false}
      seriesTitle="Yagate Kimi ni Naru"
      disabled={false}
      busy={false}
      onGrab={() => undefined}
      onCancel={() => undefined}
      onRetry={() => undefined}
      onDeleteFile={() => undefined}
      onArmDelete={() => undefined}
      onMonitor={() => undefined}
      onWatched={() => undefined}
      onRetryPrepare={() => undefined}
      onJumpQueue={() => undefined}
      onRemoveFromQueue={() => undefined}
    />
  );
}

/** The row's picker: the control opens the modal the page lays out beside it. */
function PickerHarness({ target }: { target: EpisodeDTO }): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <ToastProvider>
      <EpisodeLeadControl
        episode={target}
        code="E02"
        transfer={null}
        percent={null}
        disabled={false}
        onOpen={() => setOpen(true)}
        onRemoveFromQueue={() => undefined}
      />
      <EpisodeOptionsModal
        open={open}
        seriesId={target.seriesId}
        season={target.season}
        episode={target.number}
        label="E02"
        onClose={() => setOpen(false)}
        onGrabbed={() => undefined}
      />
    </ToastProvider>
  );
}

describe('the failure explanation', () => {
  it('opens on the info press, closes on Fechar and returns the focus to the trigger', async () => {
    render(<FailureSlot target={failed()} />);
    const trigger = screen.getByRole('button', { name: 'Por que E02 falhou' });
    trigger.focus();

    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Falha em E02' });
    expect(within(dialog).getByText(/Nenhum par saudável/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('Escape closes it as well, and the focus comes back', async () => {
    render(<FailureSlot target={failed()} />);
    const trigger = screen.getByRole('button', { name: 'Por que E02 falhou' });
    trigger.focus();

    fireEvent.click(trigger);
    await screen.findByRole('dialog', { name: 'Falha em E02' });
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

describe('the release picker behind the download control', () => {
  it('opens on the download press and closes with the focus back on the control', async () => {
    render(<PickerHarness target={episode({ status: 'ready' })} />);
    const control = screen.getByRole('button', { name: 'Opções de download de E02' });
    control.focus();

    fireEvent.click(control);
    const dialog = await screen.findByRole('dialog', { name: 'E02 · Opções de download' });
    expect(within(dialog).getByText('Nenhum lançamento aprovado para E02.')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(control));
  });

  it('the control names what the press opens, on hover and to a screen reader', () => {
    render(<PickerHarness target={episode({ status: 'ready' })} />);
    const control = screen.getByRole('button', { name: 'Opções de download de E02' });

    expect(control.getAttribute('title')).toBe('Opções de download de E02');
  });
});
