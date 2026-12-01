/**
 * Run `worker` over `items` with at most `limit` in flight, preserving nothing about order.
 *
 * The description batch is the only caller today; it lives here so the batch's page-read policy
 * and this loop stay separately readable.
 */
export async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const size = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  const runners = Array.from({ length: size }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) return;
      await worker(item);
    }
  });
  await Promise.all(runners);
}
