import {
  AmbiguousApiKeyPrefixError,
  ApiKeyNotFoundError,
  MerchantNotFoundError,
} from '../../domain/errors.js';
import type { ApiKeySummary } from '../../domain/merchant.js';
import type { Logger } from '../../logging/logger.js';
import type { IUnitOfWork } from '../../repositories/types.js';
import type { Clock } from '../clock.js';

export interface RevocationResult {
  revoked: ApiKeySummary;
  /** Keys that still authenticate. 0 means the merchant can no longer call the API. */
  remainingUsableKeys: number;
}

export interface ApiKeyRevocationServiceDeps {
  unitOfWork: IUnitOfWork;
  clock: Clock;
  logger: Logger;
}

/** Revokes one specific key, leaving the merchant's other keys working. Issues no new key. */
export class ApiKeyRevocationService {
  constructor(private readonly deps: ApiKeyRevocationServiceDeps) {}

  async listKeys(merchantPublicId: string): Promise<ApiKeySummary[]> {
    return this.deps.unitOfWork.transaction(async ({ merchants }) => {
      const merchant = await merchants.findByPublicIdForUpdate(merchantPublicId);
      if (!merchant) throw new MerchantNotFoundError();
      return merchants.listApiKeys(merchant.id);
    });
  }

  async revoke(
    merchantPublicId: string,
    keyPrefix: string,
    reason: string | null,
  ): Promise<RevocationResult> {
    const now = this.deps.clock.now();
    const result = await this.deps.unitOfWork.transaction(async ({ merchants }) => {
      const merchant = await merchants.findByPublicIdForUpdate(merchantPublicId);
      if (!merchant) throw new MerchantNotFoundError();

      const keys = await merchants.listApiKeys(merchant.id);
      const matches = keys.filter((key) => key.revokedAt === null && key.prefix === keyPrefix);
      if (matches.length === 0) throw new ApiKeyNotFoundError();
      if (matches.length > 1) throw new AmbiguousApiKeyPrefixError(matches.length);

      const target = matches[0]!;
      await merchants.revokeApiKey(target.id, now, reason);
      const remainingUsableKeys = keys.filter(
        (key) => key.id !== target.id && isUsable(key, now),
      ).length;
      return {
        revoked: { ...target, revokedAt: now, revocationReason: reason },
        remainingUsableKeys,
      };
    });

    this.deps.logger.info({
      event: 'api_key.revoked',
      merchantId: merchantPublicId,
      keyId: result.revoked.id,
      remainingUsableKeys: result.remainingUsableKeys,
    });
    return result;
  }
}

function isUsable(key: ApiKeySummary, now: Date): boolean {
  if (key.revokedAt !== null) return false;
  return key.expiresAt === null || key.expiresAt.getTime() > now.getTime();
}
