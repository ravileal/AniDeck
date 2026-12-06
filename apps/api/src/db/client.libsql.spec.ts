import { describe, expect, it } from 'vitest';
import { createKnexClient } from './client.js';

describe('libsql client smoke', () => {
  it('opens in-memory and runs a query', async () => {
    const db = createKnexClient(':memory:', { client: 'libsql' });
    const rows = await db.raw('select 1 as ok');
    expect(rows).toBeTruthy();
    await db.destroy();
  });
});
