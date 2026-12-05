import { expect, test } from '@playwright/test';

/**
 * Clicking **Furar fila** is the write the owner asked for: the episode leaves the
 * waiting state and the api calls `queue-move-top` on the real client. The shell
 * (`scripts/e2e-queue.sh`) reads the client's RPC before and after this spec, so the
 * position change is proven there; here the proof is the round-trip through the UI.
 *
 * Gated by QUEUE_E2E_JUMP_EPISODE because the fixture is owned by the script: it
 * names the episode the client has waiting (status 3) and that may be jumped.
 *
 * After the jump the row is no longer "waiting" (it carries `jumpedAt`): the tag
 * stays, but "Furar fila" disappears and the release picker comes back — clicking
 * again is impossible, which is the UI half of the idempotency.
 */

const seriesId = process.env.QUEUE_E2E_SERIES_ID ?? '1';
const episode = process.env.QUEUE_E2E_JUMP_EPISODE ?? '';

test('clicking "Furar fila" moves the waiting download and returns the row to normal', async ({
  page,
}) => {
  // No skip: this spec is only meaningful inside the shell's fixture, and a run that
  // was not given the waiting episode must say so instead of reporting a green skip.
  expect(
    episode,
    'QUEUE_E2E_JUMP_EPISODE must name the waiting episode, found an empty value',
  ).toMatch(/^[0-9]+$/);

  const code = `E${episode.padStart(2, '0')}`;
  await page.goto(`/series/${seriesId}`);

  const table = page.getByRole('table', { name: 'Episódios' });
  await expect(table).toBeVisible({ timeout: 60_000 });

  const row = page.getByRole('row').filter({ hasText: code });
  const jump = row.getByRole('button', { name: `Furar fila de ${code}` });
  await expect(jump, `episode ${episode} starts waiting with the jump verb`).toBeVisible({
    timeout: 20_000,
  });

  await jump.click();

  // The api answered and the list reloaded: the jumped row is a normal download again.
  await expect(jump, `episode ${episode} is no longer jumpable after the jump`).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(
    row.getByRole('button', { name: new RegExp(`^Opções de download de ${code}`) }),
    `episode ${episode} gets its release picker back`,
  ).toBeVisible();
  await expect(
    row.getByRole('button', { name: `Remover da fila de ${code}` }),
    `episode ${episode} no longer offers "Remover da fila"`,
  ).toHaveCount(0);
});
