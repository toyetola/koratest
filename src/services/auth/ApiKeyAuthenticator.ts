import { createHash, randomBytes } from 'node:crypto';
import type { AuthenticatedMerchant } from '../../domain/merchant.js';
import type { IMerchantRepository } from '../../repositories/types.js';
import type { Clock } from '../clock.js';

/** One implementation per auth scheme (API key today, OAuth2 client credentials later). */
export interface Authenticator {
  /** Returns null when the credentials are missing, unknown, revoked or the merchant is suspended. */
  authenticate(authorizationHeader: string | undefined): Promise<AuthenticatedMerchant | null>;
}

const API_KEY_PREFIX = 'sk_live_';
const API_KEY_RANDOM_BYTES = 32;
const DISPLAY_PREFIX_LENGTH = 12;
const BEARER = /^Bearer\s+(\S+)$/i;

/**
 * Keys carry 256 bits of randomness, so a fast SHA-256 hash is safe (no brute-force risk) and
 * allows an indexed lookup. bcrypt/argon2 are for low-entropy secrets such as passwords.
 */
export function hashApiKey(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex');
}

export function generateApiKey(): { apiKey: string; keyHash: string; keyPrefix: string } {
  const apiKey = API_KEY_PREFIX + randomBytes(API_KEY_RANDOM_BYTES).toString('base64url');
  return { apiKey, keyHash: hashApiKey(apiKey), keyPrefix: apiKey.slice(0, DISPLAY_PREFIX_LENGTH) };
}

export class ApiKeyAuthenticator implements Authenticator {
  constructor(
    private readonly merchants: IMerchantRepository,
    private readonly clock: Clock,
  ) {}

  async authenticate(
    authorizationHeader: string | undefined,
  ): Promise<AuthenticatedMerchant | null> {
    const apiKey = authorizationHeader?.match(BEARER)?.[1];
    if (!apiKey?.startsWith(API_KEY_PREFIX)) return null;
    return this.merchants.findActiveByApiKeyHash(hashApiKey(apiKey), this.clock.now());
  }
}
