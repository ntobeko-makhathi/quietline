import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {createDelivery} from './delivery.mjs';

export function openPostgresDelivery(config) {
  const pool = new pg.Pool(config);
  return {
    delivery: createDelivery({
      async transaction(callback) {
        const client = await pool.connect();
        let discard = false;
        try {
          await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
          const result = await callback(client);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          try {
            await client.query('ROLLBACK');
          } catch {
            discard = true;
          }
          throw error;
        } finally {
          client.release(discard);
        }
      },
    }),
    async migrate() {
      await pool.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    },
    close: () => pool.end(),
  };
}
