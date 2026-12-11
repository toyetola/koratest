import { pino } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { MerchantNotFoundError } from '../../src/domain/errors.js';
import { ApiKeyAuthenticator, hashApiKey } from '../../src/services/auth/ApiKeyAuthenticator.js';
import { ApiKeyRotationService } from '../../src/services/auth/ApiKeyRotationService.js';
import { InMemoryUnitOfWork } from '../support/inMemoryRepositories.js';

const GRACE_HOURS = 24;
const HOUR_MS = 60 * 60 * 1000;
const MERCHANT_PUBLIC_ID = '01MERCHANT0000000000000000';
const ORIGINAL_KEY = 'sk_live_original-key';

function setup() {
  let now = new Date('2026-01-01T00:00:00Z');
  const clock = { now: () => now };
  const unitOfWork = new InMemoryUnitOfWork();
  const service = new ApiKeyRotationService({
    unitOfWork,
    clock,
    logger: pino({ level: 'silent' }),
    graceHours: GRACE_HOURS,
  });
  const authenticator = new ApiKeyAuthenticator(unitOfWork.reader.merchants, clock);
  const works = async (apiKey: string) =>
    (await authenticator.authenticate(`Bearer ${apiKey}`)) !== null;
  const advanceHours = (hours: number) => {
    now = new Date(now.getTime() + hours * HOUR_MS);
  };
  return { service, store: unitOfWork.store, unitOfWork, works, advanceHours, now: () => now };
}

describe('ApiKeyRotationService', () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(async () => {
    ctx = setup();
    const merchant = await ctx.unitOfWork.reader.merchants.create(MERCHANT_PUBLIC_ID, 'Acme');
    await ctx.unitOfWork.reader.merchants.addApiKey(
      merchant.id,
      hashApiKey(ORIGINAL_KEY),
      'sk_live_orig',
    );
  });

  it('keeps the old key working until the grace period ends, then stops it', async () => {
    const { apiKey, previousKeysValidUntil } = await ctx.service.rotate(MERCHANT_PUBLIC_ID, {
      immediate: false,
    });

    expect(previousKeysValidUntil.getTime() - ctx.now().getTime()).toBe(GRACE_HOURS * HOUR_MS);
    expect(ctx.store.apiKeys[0]).toMatchObject({
      revokedAt: null,
      expiresAt: previousKeysValidUntil,
    });
    expect(await ctx.works(ORIGINAL_KEY)).toBe(true);
    expect(await ctx.works(apiKey)).toBe(true);

    ctx.advanceHours(GRACE_HOURS);
    expect(await ctx.works(ORIGINAL_KEY)).toBe(false);
    expect(await ctx.works(apiKey)).toBe(true);
  });

  it('revokes the old key at once with immediate', async () => {
    const { apiKey, previousKeysValidUntil } = await ctx.service.rotate(MERCHANT_PUBLIC_ID, {
      immediate: true,
    });

    expect(previousKeysValidUntil).toEqual(ctx.now());
    expect(ctx.store.apiKeys[0]?.revokedAt).toEqual(ctx.now());
    expect(await ctx.works(ORIGINAL_KEY)).toBe(false);
    expect(await ctx.works(apiKey)).toBe(true);
  });

  it('never extends an older key when rotating again inside the grace period', async () => {
    const first = await ctx.service.rotate(MERCHANT_PUBLIC_ID, { immediate: false });
    ctx.advanceHours(1);
    const second = await ctx.service.rotate(MERCHANT_PUBLIC_ID, { immediate: false });

    expect(ctx.store.apiKeys[0]?.expiresAt).toEqual(first.previousKeysValidUntil);
    expect(ctx.store.apiKeys[1]?.expiresAt).toEqual(second.previousKeysValidUntil);
    expect(ctx.store.apiKeys[2]?.expiresAt).toBeNull();
  });

  it('issues a different key every time', async () => {
    const a = await ctx.service.rotate(MERCHANT_PUBLIC_ID, { immediate: false });
    const b = await ctx.service.rotate(MERCHANT_PUBLIC_ID, { immediate: false });
    expect(a.apiKey).not.toBe(b.apiKey);
    expect(a.apiKey).toMatch(/^sk_live_/);
  });

  it('fails for an unknown merchant without touching any keys', async () => {
    await expect(
      ctx.service.rotate('01UNKNOWN00000000000000000', { immediate: true }),
    ).rejects.toBeInstanceOf(MerchantNotFoundError);
    expect(ctx.store.apiKeys).toHaveLength(1);
    expect(ctx.store.apiKeys[0]).toMatchObject({ revokedAt: null, expiresAt: null });
  });
});
