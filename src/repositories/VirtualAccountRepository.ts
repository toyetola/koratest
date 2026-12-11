import type { RowDataPacket } from 'mysql2/promise';
import type { Queryable } from '../db/pool.js';
import type { VirtualAccount } from '../domain/virtualAccount.js';
import type {
  IVirtualAccountRepository,
  ListedVirtualAccount,
  NewVirtualAccount,
  VirtualAccountListQuery,
} from './types.js';

const SELECT_ACCOUNT = `
  SELECT va.id, va.public_id, va.merchant_id, va.account_number, va.bank_code, va.status, va.created_at,
         mc.external_customer_id
  FROM virtual_accounts va
  JOIN merchant_customers mc ON mc.id = va.merchant_customer_id`;

export class VirtualAccountRepository implements IVirtualAccountRepository {
  constructor(private readonly db: Queryable) {}

  async insert({ publicId, allocation, partnerReference }: NewVirtualAccount): Promise<void> {
    const { props } = allocation;
    await this.db.execute(
      `INSERT INTO virtual_accounts
         (public_id, merchant_id, merchant_customer_id, allocation_id, account_number, bank_code,
          partner_reference)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        publicId,
        props.merchantId,
        props.merchantCustomerId,
        props.id,
        props.accountNumber,
        props.bankCode,
        partnerReference,
      ],
    );
  }

  async findByAllocationId(allocationId: number): Promise<VirtualAccount | null> {
    const [rows] = await this.db.execute<RowDataPacket[]>(
      `${SELECT_ACCOUNT} WHERE va.allocation_id = ?`,
      [allocationId],
    );
    return rows[0] ? toVirtualAccount(rows[0]) : null;
  }

  async list(query: VirtualAccountListQuery): Promise<ListedVirtualAccount[]> {
    const conditions = ['va.merchant_id = ?'];
    const params: unknown[] = [query.merchantId];
    if (query.statuses?.length) {
      conditions.push(`va.status IN (${query.statuses.map(() => '?').join(', ')})`);
      params.push(...query.statuses);
    }
    if (query.customerId) {
      conditions.push('mc.external_customer_id = ?');
      params.push(query.customerId);
    }
    if (query.accountNumber) {
      conditions.push('va.account_number = ?');
      params.push(query.accountNumber);
    }
    if (query.createdFrom) {
      conditions.push('va.created_at >= ?');
      params.push(query.createdFrom);
    }
    if (query.createdTo) {
      conditions.push('va.created_at < ?');
      params.push(query.createdTo);
    }
    if (query.after) {
      conditions.push('(va.created_at < ? OR (va.created_at = ? AND va.id < ?))');
      params.push(query.after.createdAt, query.after.createdAt, query.after.rowId);
    }
    // query() rather than execute(): prepared statements reject a placeholder for LIMIT.
    // The limit is a validated integer and every value above is still a bound parameter.
    const [rows] = await this.db.query<RowDataPacket[]>(
      `${SELECT_ACCOUNT} WHERE ${conditions.join(' AND ')}
       ORDER BY va.created_at DESC, va.id DESC LIMIT ?`,
      [...params, query.limit],
    );
    return rows.map((row) => ({
      account: toVirtualAccount(row),
      cursor: { createdAt: row.created_at, rowId: Number(row.id) },
    }));
  }

  async findByPublicId(merchantId: number, publicId: string): Promise<VirtualAccount | null> {
    const [rows] = await this.db.execute<RowDataPacket[]>(
      `${SELECT_ACCOUNT} WHERE va.public_id = ? AND va.merchant_id = ?`,
      [publicId, merchantId],
    );
    return rows[0] ? toVirtualAccount(rows[0]) : null;
  }
}

function toVirtualAccount(row: RowDataPacket): VirtualAccount {
  return {
    id: row.public_id,
    merchantId: Number(row.merchant_id),
    customerId: row.external_customer_id,
    accountNumber: row.account_number,
    bankCode: row.bank_code,
    status: row.status,
    createdAt: row.created_at,
  };
}
