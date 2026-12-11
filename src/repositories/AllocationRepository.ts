import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { isDuplicateKeyError, type Queryable } from '../db/pool.js';
import { Allocation, AllocationStatus } from '../domain/allocation.js';
import { DuplicateAccountNumberError, DuplicateIdempotencyKeyError } from './errors.js';
import type { IAllocationRepository, NewAllocation } from './types.js';

const COLUMNS = `id, public_id, merchant_id, merchant_customer_id, account_number, bank_code, status,
  idempotency_key, request_fingerprint, failure_code, lease_expires_at, attempts`;

export class AllocationRepository implements IAllocationRepository {
  constructor(private readonly db: Queryable) {}

  async findByIdempotencyKeyForUpdate(
    merchantId: number,
    idempotencyKey: string,
  ): Promise<Allocation | null> {
    const [rows] = await this.db.execute<RowDataPacket[]>(
      `SELECT ${COLUMNS} FROM account_number_allocations
       WHERE merchant_id = ? AND idempotency_key = ? FOR UPDATE`,
      [merchantId, idempotencyKey],
    );
    return rows[0] ? toAllocation(rows[0]) : null;
  }

  async insert(allocation: NewAllocation): Promise<Allocation> {
    try {
      const [result] = await this.db.execute<ResultSetHeader>(
        `INSERT INTO account_number_allocations
           (public_id, merchant_id, merchant_customer_id, account_number, bank_code,
            idempotency_key, request_fingerprint, lease_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          allocation.publicId,
          allocation.merchantId,
          allocation.merchantCustomerId,
          allocation.accountNumber,
          allocation.bankCode,
          allocation.idempotencyKey,
          allocation.requestFingerprint,
          allocation.leaseExpiresAt,
        ],
      );
      return new Allocation({
        ...allocation,
        id: result.insertId,
        status: AllocationStatus.Pending,
        failureCode: null,
        attempts: 1,
      });
    } catch (error) {
      if (isDuplicateKeyError(error, 'uq_allocations_idempotency')) {
        throw new DuplicateIdempotencyKeyError();
      }
      if (isDuplicateKeyError(error, 'uq_allocations_account_number')) {
        throw new DuplicateAccountNumberError();
      }
      throw error;
    }
  }

  async renewLease(allocationId: number, leaseExpiresAt: Date): Promise<Allocation> {
    await this.db.execute(
      `UPDATE account_number_allocations
       SET lease_expires_at = ?, attempts = attempts + 1
       WHERE id = ?`,
      [leaseExpiresAt, allocationId],
    );
    const [rows] = await this.db.execute<RowDataPacket[]>(
      `SELECT ${COLUMNS} FROM account_number_allocations WHERE id = ?`,
      [allocationId],
    );
    if (!rows[0]) throw new Error(`Allocation ${allocationId} disappeared`);
    return toAllocation(rows[0]);
  }

  async markConfirmed(allocationId: number): Promise<boolean> {
    return this.transitionFromPending(allocationId, AllocationStatus.Confirmed, null);
  }

  async markFailed(allocationId: number, failureCode: string): Promise<boolean> {
    return this.transitionFromPending(allocationId, AllocationStatus.Failed, failureCode);
  }

  async releaseLease(allocationId: number, now: Date): Promise<void> {
    await this.db.execute(
      `UPDATE account_number_allocations SET lease_expires_at = ?
       WHERE id = ? AND status = 'PENDING'`,
      [now, allocationId],
    );
  }

  async countUnusedForCustomer(merchantCustomerId: number): Promise<number> {
    const [rows] = await this.db.execute<RowDataPacket[]>(
      `SELECT COUNT(*) AS unused
       FROM account_number_allocations a
       LEFT JOIN virtual_accounts va ON va.allocation_id = a.id
       WHERE a.merchant_customer_id = ?
         AND (a.status = 'PENDING' OR (a.status = 'CONFIRMED' AND va.status = 'ISSUED'))`,
      [merchantCustomerId],
    );
    return Number(rows[0]?.unused ?? 0);
  }

  private async transitionFromPending(
    allocationId: number,
    status: AllocationStatus,
    failureCode: string | null,
  ): Promise<boolean> {
    const [result] = await this.db.execute<ResultSetHeader>(
      `UPDATE account_number_allocations SET status = ?, failure_code = ?
       WHERE id = ? AND status = 'PENDING'`,
      [status, failureCode, allocationId],
    );
    return result.affectedRows === 1;
  }
}

function toAllocation(row: RowDataPacket): Allocation {
  return new Allocation({
    id: Number(row.id),
    publicId: row.public_id,
    merchantId: Number(row.merchant_id),
    merchantCustomerId: Number(row.merchant_customer_id),
    accountNumber: row.account_number,
    bankCode: row.bank_code,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    requestFingerprint: row.request_fingerprint,
    failureCode: row.failure_code,
    leaseExpiresAt: row.lease_expires_at,
    attempts: Number(row.attempts),
  });
}
