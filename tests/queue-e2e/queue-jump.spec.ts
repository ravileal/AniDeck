import { expect, test } from '@playwright/test';

/**
 * The browser half of the disposable queue E2E (`scripts/e2e-queue.sh`).
 *
 * Asserts both halves of the owner's rule for a download the REAL Transmission
 * is holding in its queue (status 3, bytes left):
 *
 *  - the row prints **Fila de download** and offers **Furar fila** / **Remover da
 *    fila** — the two verbs a waiting download owns;
 *  - the episode the same client is downloading (status 4) prints neither the tag
 *    nor those verbs, and keeps its normal controls (the release picker and the
 *    cancel icon).
 *
 * The two sets arrive as environment variables because the script owns the
 * fixture and knows which number it added first:
 *
 *   QUEUE_E2E_SERIES_ID    the fixture series id (default 1)
 *   QUEUE_E2E_WAITING      comma-separated episode numbers the client has queued (2,3)
 *   QUEUE_E2E_DOWNLOADING  comma-separated episode numbers the client is running (1)
 *
 * The same file runs against the commit before the feature (the script's "bite"),
 * where the queued rows are classified as stopped and this spec fails — the proof
 * the assertion is not vacuous.
 */

const seriesId = process.env.QUEUE_E2E_SERIES_ID ?? '1';
const waiting = (process.env.QUEUE_E2E_WAITING ?? '2,3')
  .split(',')
  .map((value) => value.trim())
  .filter((value) => value !== '');
const downloading = (process.env.QUEUE_E2E_DOWNLOADING ?? '1')
  .split(',')
  .map((value) => value.trim())
  .filter((value) => value !== '');

/** The tag the feature adds to a download the client is holding in its queue. */
const TAG = 'Fila de download';

/** The row of one episode: the table's `<tr>` naming `E0N` (the number cell is plain text). */
const rowOf = (page: import('@playwright/test').Page, number: string) => {
  const code = `E${number.padStart(2, '0')}`;
  return page.getByRole('row').filter({ hasText: code });
};

/**
 * The bite depends on this sentence: the script's checker accepts exactly one failure
 * against the pre-feature commit, and that failure must be this expectation (not a
 * timeout, not a TypeError). Changing the wording means changing the checker too.
 */
const tagExpectation = (number: string) =>
  `episode ${number} must wear the "${TAG}" tag: this build classifies no download as waiting`;

test('waiting downloads wear the queue tag and verbs, the running one does not', async ({
  page,
}) => {
  // Never index these lists in the dark: an empty one is a broken fixture, and it has to
  // say so instead of looping zero times (a vacuous pass) or throwing on `undefined`.
  expect(
    waiting.length,
    'expected at least one queue-tagged episode in QUEUE_E2E_WAITING, found none',
  ).toBeGreaterThan(0);
  expect(
    downloading.length,
    'expected at least one running episode in QUEUE_E2E_DOWNLOADING, found none',
  ).toBeGreaterThan(0);

  await page.goto(`/series/${seriesId}`);

  const table = page.getByRole('table', { name: 'Episódios' });
  await expect(table).toBeVisible({ timeout: 60_000 });
  expect(
    await table.getByRole('row').count(),
    'expected at least one queue-tagged episode, found none in the episodes table',
  ).toBeGreaterThan(1);

  for (const number of waiting) {
    const code = `E${number.padStart(2, '0')}`;
    const row = rowOf(page, number);
    await expect(row, `episode ${number} row`).toBeVisible();
    await expect(row.getByText(TAG), tagExpectation(number)).toBeVisible({
      timeout: 20_000,
    });
    // "Fila de download" replaces the download sentence, it never sits beside "Baixando".
    await expect(
      row.getByText('Baixando'),
      `episode ${number} is not claimed as moving`,
    ).toHaveCount(0);
    // The two verbs only a waiting row owns, and the lead control that removes it.
    await expect(
      row.getByRole('button', { name: `Furar fila de ${code}` }),
      `episode ${number} offers "Furar fila"`,
    ).toBeVisible();
    await expect(
      row.getByRole('button', { name: `Remover da fila de ${code}` }),
      `episode ${number} offers "Remover da fila"`,
    ).toBeVisible();
  }

  for (const number of downloading) {
    const code = `E${number.padStart(2, '0')}`;
    const row = rowOf(page, number);
    await expect(row, `episode ${number} row`).toBeVisible();
    await expect(
      row.getByText('Fila de download'),
      `episode ${number} downloads and is not tagged as queued`,
    ).toHaveCount(0);
    await expect(
      row.getByRole('button', { name: `Furar fila de ${code}` }),
      `episode ${number} cannot jump: it is already running`,
    ).toHaveCount(0);
    await expect(
      row.getByRole('button', { name: `Remover da fila de ${code}` }),
      `episode ${number} cannot be removed from the queue: it is already running`,
    ).toHaveCount(0);
    // The normal controls are back: the release picker (name carries the share) and the cancel icon.
    await expect(
      row.getByRole('button', { name: new RegExp(`^Opções de download de ${code}`) }),
      `episode ${number} keeps its release picker`,
    ).toBeVisible();
    await expect(
      row.getByRole('button', { name: `Cancelar o download de ${code}` }),
      `episode ${number} keeps its cancel icon`,
    ).toBeVisible();
  }
});
