import { MerchantNotFoundError } from '../../domain/errors.js';
import type { Logger } from '../../logging/logger.js';
import type { IUnitOfWork } from '../../repositories/types.js';
import type { Clock } from '../clock.js';
import { generateApiKey } from './ApiKeyAuthenticator.js';

export interface RotateOptions {
  /** Revoke the old keys now instead of after the grace period (use when a key has leaked). */
  immediate: boolean;
}

export interface RotationResult {
  /** The new key in plain text. Shown once; only its hash is stored. */
  apiKey: string;
  /** When the merchant's previous keys stop working. */
  previousKeysValidUntil: Date;
}

export interface ApiKeyRotationServiceDeps {
  unitOfWork: IUnitOfWork;
  clock: Clock;
  logger: Logger;
  graceHours: number;
}

const MS_PER_HOUR = 60 * 60 * 1000;

/**
 * Issues a new API key and retires the old ones. By default the old keys keep working for a grace
 * period so the merchant can deploy the new key without failed requests.
 */
export class ApiKeyRotationService {
  constructor(private readonly deps: ApiKeyRotationServiceDeps) {}

  async rotate(merchantPublicId: string, options: RotateOptions): Promise<RotationResult> {
    const now = this.deps.clock.now();
    const previousKeysValidUntil = options.immediate
      ? now
      : new Date(now.getTime() + this.deps.graceHours * MS_PER_HOUR);

    const apiKey = await this.deps.unitOfWork.transaction(async ({ merchants }) => {
      const merchant = await merchants.findByPublicIdForUpdate(merchantPublicId);
      if (!merchant) throw new MerchantNotFoundError();

      if (options.immediate) {
        await merchants.revokeActiveApiKeys(merchant.id, now);
      } else {
        await merchants.expireActiveApiKeys(merchant.id, previousKeysValidUntil);
      }
      const generated = generateApiKey();
      await merchants.addApiKey(merchant.id, generated.keyHash, generated.keyPrefix);
      return generated.apiKey;
    });

    this.deps.logger.info({
      event: 'api_key.rotated',
      merchantId: merchantPublicId,
      immediate: options.immediate,
      previousKeysValidUntil: previousKeysValidUntil.toISOString(),
    });
    return { apiKey, previousKeysValidUntil };
  }
}
