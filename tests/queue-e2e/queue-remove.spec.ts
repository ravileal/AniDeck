import { expect, test } from '@playwright/test';

/**
 * "Remover da fila" is the existing cancel: it must take ONLY that torrent out of
 * the client. The shell calls this spec after it freed the single download slot, so
 * the state is: one episode downloading (status 4, E03), one still waiting (status 3,
 * E02) and one stopped (E01).
 *
 * Gated by QUEUE_E2E_REMOVE=1 because the script owns the fixture and runs this at
 * exactly that point; the client-side proof (E02 gone, E03 still status 4 with its
 * progress, E01 untouched) happens in the shell through the real RPC.
 */

const seriesId = process.env.QUEUE_E2E_SERIES_ID ?? '1';
const waitingEpisode = process.env.QUEUE_E2E_REMOVE_EPISODE ?? '2';
const runningEpisode = process.env.QUEUE_E2E_REMOVE_RUNNING ?? '3';

const rowOf = (page: import('@playwright/test').Page, number: string) => {
  const code = `E${number.padStart(2, '0')}`;
  return page.getByRole('row').filter({ hasText: code });
};

test('"Remover da fila" drops the waiting episode and leaves the running one alone', async ({
  page,
}) => {
  // No skip: the shell drives this spec at the exact point where one episode is waiting
  // and another is running, so a run without that fixture must fail loudly.
  expect(
    process.env.QUEUE_E2E_REMOVE,
    'the shell drives the removal at the right point: set QUEUE_E2E_REMOVE=1',
  ).toBe('1');
  expect(waitingEpisode, 'QUEUE_E2E_REMOVE_EPISODE must name the waiting episode').toMatch(
    /^[0-9]+$/,
  );
  expect(runningEpisode, 'QUEUE_E2E_REMOVE_RUNNING must name the downloading episode').toMatch(
    /^[0-9]+$/,
  );
  expect(waitingEpisode, 'the waiting and the running episode cannot be the same one').not.toBe(
    runningEpisode,
  );
  const waitingCode = `E${waitingEpisode.padStart(2, '0')}`;
  const runningCode = `E${runningEpisode.padStart(2, '0')}`;

  await page.goto(`/series/${seriesId}`);
  const table = page.getByRole('table', { name: 'Episódios' });
  await expect(table).toBeVisible({ timeout: 30_000 });

  const waitingRow = rowOf(page, waitingEpisode);
  const runningRow = rowOf(page, runningEpisode);

  const remove = waitingRow.getByRole('button', { name: `Remover da fila de ${waitingCode}` });
  await expect(remove, `${waitingCode} starts waiting`).toBeVisible({ timeout: 20_000 });
  await expect(
    waitingRow.getByRole('button', { name: `Furar fila de ${waitingCode}` }),
    `${waitingCode} also offers the jump`,
  ).toBeVisible();
  // The running episode has none of the waiting verbs: only its normal cancel icon.
  await expect(
    runningRow.getByRole('button', { name: `Cancelar o download de ${runningCode}` }),
    `${runningCode} is the one downloading`,
  ).toBeVisible();
  await expect(
    runningRow.getByRole('button', { name: `Remover da fila de ${runningCode}` }),
    `${runningCode} offers no "Remover da fila"`,
  ).toHaveCount(0);

  await remove.click();

  // The api cancelled the row and the list reloaded: the waiting verbs are gone.
  await expect(remove, `${waitingCode} left the queue`).toHaveCount(0, { timeout: 30_000 });
  await expect(
    waitingRow.getByRole('button', { name: `Furar fila de ${waitingCode}` }),
    `${waitingCode} is no longer jumpable`,
  ).toHaveCount(0);

  // The downloading episode did not change: the same normal control is still there.
  await expect(
    runningRow.getByRole('button', { name: `Cancelar o download de ${runningCode}` }),
    `${runningCode} kept downloading through the removal`,
  ).toBeVisible();
});
