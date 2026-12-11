import type { ResultSetHeader } from 'mysql2/promise';
import type { Queryable } from '../db/pool.js';
import type { MerchantCustomer } from '../domain/merchant.js';
import type { IMerchantCustomerRepository } from './types.js';

export class MerchantCustomerRepository implements IMerchantCustomerRepository {
  constructor(private readonly db: Queryable) {}

  async upsert(merchantId: number, externalCustomerId: string): Promise<MerchantCustomer> {
    // LAST_INSERT_ID(id) makes insertId return the existing row's id on a duplicate.
    const [result] = await this.db.execute<ResultSetHeader>(
      `INSERT INTO merchant_customers (merchant_id, external_customer_id) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
      [merchantId, externalCustomerId],
    );
    return { id: result.insertId, merchantId, externalCustomerId };
  }

  async lock(merchantCustomerId: number): Promise<void> {
    await this.db.execute('SELECT id FROM merchant_customers WHERE id = ? FOR UPDATE', [
      merchantCustomerId,
    ]);
  }
}
