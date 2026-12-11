import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  AmbiguousApiKeyPrefixError,
  ApiKeyNotFoundError,
  MerchantNotFoundError,
} from '../../src/domain/errors.js';
import { ApiKeyAuthenticator, hashApiKey } from '../../src/services/auth/ApiKeyAuthenticator.js';
import { ApiKeyRevocationService } from '../../src/services/auth/ApiKeyRevocationService.js';
import { InMemoryUnitOfWork } from '../support/inMemoryRepositories.js';

const MERCHANT = '01MERCHANT0000000000000000';
const KEY_A = 'sk_live_AAAA-first-key';
const KEY_B = 'sk_live_BBBB-second-key';
const now = new Date('2026-01-01T00:00:00Z');

function setup() {
  const clock = { now: () => now };
  const unitOfWork = new InMemoryUnitOfWork();
  const service = new ApiKeyRevocationService({
    unitOfWork,
    clock,
    logger: pino({ level: 'silent' }),
  });
  const authenticator = new ApiKeyAuthenticator(unitOfWork.reader.merchants, clock);
  const works = async (apiKey: string) =>
    (await authenticator.authenticate(`Bearer ${apiKey}`)) !== null;
  return { service, unitOfWork, store: unitOfWork.store, works };
}

async function addKey(ctx: ReturnType<typeof setup>, merchantId: number, apiKey: string) {
  await ctx.unitOfWork.reader.merchants.addApiKey(
    merchantId,
    hashApiKey(apiKey),
    apiKey.slice(0, 12),
  );
}

describe('ApiKeyRevocationService', () => {
  let ctx: ReturnType<typeof setup>;
  let merchantId: number;

  beforeEach(async () => {
    ctx = setup();
    merchantId = (await ctx.unitOfWork.reader.merchants.create(MERCHANT, 'Acme')).id;
    await addKey(ctx, merchantId, KEY_A);
    await addKey(ctx, merchantId, KEY_B);
  });

  it('revokes only the named key and leaves the others working', async () => {
    const result = await ctx.service.revoke(MERCHANT, 'sk_live_AAAA', 'leaked in logs');

    expect(result.revoked).toMatchObject({
      prefix: 'sk_live_AAAA',
      revokedAt: now,
      revocationReason: 'leaked in logs',
    });
    expect(result.remainingUsableKeys).toBe(1);
    expect(await ctx.works(KEY_A)).toBe(false);
    expect(await ctx.works(KEY_B)).toBe(true);
    expect(ctx.store.apiKeys).toHaveLength(2);
  });

  it('reports when the merchant has no working keys left', async () => {
    await ctx.service.revoke(MERCHANT, 'sk_live_AAAA', null);
    const result = await ctx.service.revoke(MERCHANT, 'sk_live_BBBB', null);
    expect(result.remainingUsableKeys).toBe(0);
  });

  it('does not count expired keys as still working', async () => {
    ctx.store.apiKeys[1]!.expiresAt = new Date(now.getTime() - 1);
    const result = await ctx.service.revoke(MERCHANT, 'sk_live_AAAA', null);
    expect(result.remainingUsableKeys).toBe(0);
  });

  it('fails for an unknown or already revoked prefix', async () => {
    await expect(ctx.service.revoke(MERCHANT, 'sk_live_ZZZZ', null)).rejects.toBeInstanceOf(
      ApiKeyNotFoundError,
    );
    await ctx.service.revoke(MERCHANT, 'sk_live_AAAA', null);
    await expect(ctx.service.revoke(MERCHANT, 'sk_live_AAAA', null)).rejects.toBeInstanceOf(
      ApiKeyNotFoundError,
    );
  });

  it('refuses an ambiguous prefix and revokes nothing', async () => {
    await addKey(ctx, merchantId, 'sk_live_AAAA-another-key');
    await expect(ctx.service.revoke(MERCHANT, 'sk_live_AAAA', null)).rejects.toBeInstanceOf(
      AmbiguousApiKeyPrefixError,
    );
    expect(ctx.store.apiKeys.every((k) => k.revokedAt === null)).toBe(true);
  });

  it("cannot revoke another merchant's key", async () => {
    const other = await ctx.unitOfWork.reader.merchants.create('01OTHER0000000000000000000', 'B');
    await addKey(ctx, other.id, 'sk_live_CCCC-other-merchant');
    await expect(ctx.service.revoke(MERCHANT, 'sk_live_CCCC', null)).rejects.toBeInstanceOf(
      ApiKeyNotFoundError,
    );
  });

  it('fails for an unknown merchant', async () => {
    await expect(
      ctx.service.revoke('01UNKNOWN00000000000000000', 'sk_live_AAAA', null),
    ).rejects.toBeInstanceOf(MerchantNotFoundError);
  });

  it('lists keys newest first without exposing the key or its hash', async () => {
    const keys = await ctx.service.listKeys(MERCHANT);
    expect(keys.map((k) => k.prefix)).toEqual(['sk_live_BBBB', 'sk_live_AAAA']);
    expect(Object.keys(keys[0]!)).not.toContain('keyHash');
  });
});
