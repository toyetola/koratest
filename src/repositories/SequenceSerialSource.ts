import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Pool } from '../db/pool.js';
import type { SerialSource } from '../domain/accountNumberGenerator.js';

/**
 * MySQL has no sequences, so we use the LAST_INSERT_ID(expr) idiom: the UPDATE increments the row
 * atomically and stores the new value in this connection's LAST_INSERT_ID. It runs as its own
 * autocommit statement (not inside the caller's transaction), so the row lock lasts one statement
 * and a rolled-back request leaves a gap instead of a reusable serial.
 *
 * Give it a DEDICATED pool. Serials are drawn while the caller holds a transaction connection; if
 * both came from one pool, a burst of requests could hold every connection while each waits for
 * one more, and the pool would deadlock.
 */
export class SequenceSerialSource implements SerialSource {
  constructor(
    private readonly pool: Pool,
    private readonly sequenceName: string,
  ) {}

  async nextSerial(): Promise<number> {
    const connection = await this.pool.getConnection();
    try {
      const [update] = await connection.execute<ResultSetHeader>(
        'UPDATE id_sequences SET next_value = LAST_INSERT_ID(next_value + 1) WHERE name = ?',
        [this.sequenceName],
      );
      if (update.affectedRows !== 1) {
        throw new Error(`Sequence "${this.sequenceName}" does not exist`);
      }
      const [rows] = await connection.query<RowDataPacket[]>('SELECT LAST_INSERT_ID() AS value');
      return Number(rows[0]?.value);
    } finally {
      connection.release();
    }
  }
}
