import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Queryable } from '../db/pool.js';
import type { ApiKeySummary, AuthenticatedMerchant } from '../domain/merchant.js';
import type { IMerchantRepository } from './types.js';

export class MerchantRepository implements IMerchantRepository {
  constructor(private readonly db: Queryable) {}

  async findActiveByApiKeyHash(keyHash: string, now: Date): Promise<AuthenticatedMerchant | null> {
    const [rows] = await this.db.execute<RowDataPacket[]>(
      `SELECT m.id, m.public_id
       FROM merchant_api_keys k
       JOIN merchants m ON m.id = k.merchant_id
       WHERE k.key_hash = ?
         AND k.revoked_at IS NULL
         AND (k.expires_at IS NULL OR k.expires_at > ?)
         AND m.status = 'ACTIVE'`,
      [keyHash, now],
    );
    return toMerchant(rows[0]);
  }

  async findByPublicIdForUpdate(publicId: string): Promise<AuthenticatedMerchant | null> {
    const [rows] = await this.db.execute<RowDataPacket[]>(
      'SELECT id, public_id FROM merchants WHERE public_id = ? FOR UPDATE',
      [publicId],
    );
    return toMerchant(rows[0]);
  }

  async create(publicId: string, name: string): Promise<AuthenticatedMerchant> {
    const [result] = await this.db.execute<ResultSetHeader>(
      'INSERT INTO merchants (public_id, name) VALUES (?, ?)',
      [publicId, name],
    );
    return { id: result.insertId, publicId };
  }

  async addApiKey(merchantId: number, keyHash: string, keyPrefix: string): Promise<void> {
    await this.db.execute(
      'INSERT INTO merchant_api_keys (merchant_id, key_hash, key_prefix) VALUES (?, ?, ?)',
      [merchantId, keyHash, keyPrefix],
    );
  }

  async expireActiveApiKeys(merchantId: number, expiresAt: Date): Promise<void> {
    // The expires_at guard means a second rotation inside a grace period never extends an
    // older key's life.
    await this.db.execute(
      `UPDATE merchant_api_keys SET expires_at = ?
       WHERE merchant_id = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
      [expiresAt, merchantId, expiresAt],
    );
  }

  async listApiKeys(merchantId: number): Promise<ApiKeySummary[]> {
    const [rows] = await this.db.execute<RowDataPacket[]>(
      `SELECT id, key_prefix, created_at, expires_at, revoked_at, revocation_reason
       FROM merchant_api_keys WHERE merchant_id = ? ORDER BY created_at DESC, id DESC`,
      [merchantId],
    );
    return rows.map(toApiKeySummary);
  }

  async revokeApiKey(keyId: number, now: Date, reason: string | null): Promise<void> {
    await this.db.execute(
      `UPDATE merchant_api_keys SET revoked_at = ?, revocation_reason = ?
       WHERE id = ? AND revoked_at IS NULL`,
      [now, reason, keyId],
    );
  }

  async revokeActiveApiKeys(merchantId: number, now: Date): Promise<void> {
    await this.db.execute(
      'UPDATE merchant_api_keys SET revoked_at = ? WHERE merchant_id = ? AND revoked_at IS NULL',
      [now, merchantId],
    );
  }
}

function toApiKeySummary(row: RowDataPacket): ApiKeySummary {
  return {
    id: Number(row.id),
    prefix: row.key_prefix,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revocationReason: row.revocation_reason,
  };
}

function toMerchant(row: RowDataPacket | undefined): AuthenticatedMerchant | null {
  return row ? { id: Number(row.id), publicId: row.public_id } : null;
}
