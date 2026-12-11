import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RowDataPacket } from 'mysql2/promise';
import { DatabaseUnitOfWork } from '../../src/repositories/DatabaseUnitOfWork.js';
import { hashApiKey } from '../../src/services/auth/ApiKeyAuthenticator.js';
import { ApiKeyRevocationService } from '../../src/services/auth/ApiKeyRevocationService.js';
import { ApiKeyRotationService } from '../../src/services/auth/ApiKeyRotationService.js';
import { systemClock } from '../../src/services/clock.js';
import {
  appFor,
  createMerchantWithKey,
  startTestEnvironment,
  type TestEnvironment,
} from '../support/testEnvironment.js';

let env: TestEnvironment;
let app: ReturnType<typeof appFor>;
let rotation: ApiKeyRotationService;
let revocation: ApiKeyRevocationService;
let keyCounter = 0;

beforeAll(async () => {
  env = await startTestEnvironment();
  app = appFor(env);
  rotation = new ApiKeyRotationService({
    unitOfWork: new DatabaseUnitOfWork(env.pool),
    clock: systemClock,
    logger: pino({ level: 'silent' }),
    graceHours: 24,
  });
  revocation = new ApiKeyRevocationService({
    unitOfWork: new DatabaseUnitOfWork(env.pool),
    clock: systemClock,
    logger: pino({ level: 'silent' }),
  });
});

afterAll(async () => {
  await env?.stop();
});

function provision(apiKey: string) {
  return request(app)
    .post('/api/v1/virtual-accounts')
    .set('Authorization', `Bearer ${apiKey}`)
    .set('Idempotency-Key', `rotation-${++keyCounter}`)
    .send({ customerId: 'cust-rotation' });
}

/** Simulates the grace period running out without waiting 24 hours. */
async function expireNow(apiKey: string) {
  await env.pool.execute(
    'UPDATE merchant_api_keys SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE key_hash = ?',
    [hashApiKey(apiKey)],
  );
}

describe('API key rotation', () => {
  it('accepts both keys during the grace period and only the new one after it', async () => {
    const { merchant, apiKey: oldKey } = await createMerchantWithKey(env.pool, 'Rotating');
    const { apiKey: newKey } = await rotation.rotate(merchant.publicId, { immediate: false });

    expect((await provision(oldKey)).status).toBe(201);
    expect((await provision(newKey)).status).toBe(201);

    await expireNow(oldKey);
    expect((await provision(oldKey)).status).toBe(401);
    expect((await provision(newKey)).status).toBe(201);
  });

  it('rejects the old key straight away with immediate rotation', async () => {
    const { merchant, apiKey: oldKey } = await createMerchantWithKey(env.pool, 'Leaked');
    const { apiKey: newKey } = await rotation.rotate(merchant.publicId, { immediate: true });

    expect((await provision(oldKey)).status).toBe(401);
    expect((await provision(newKey)).status).toBe(201);
  });

  it('does not affect other merchants', async () => {
    const { merchant } = await createMerchantWithKey(env.pool, 'Rotator');
    const { apiKey: bystanderKey } = await createMerchantWithKey(env.pool, 'Bystander');

    await rotation.rotate(merchant.publicId, { immediate: true });
    expect((await provision(bystanderKey)).status).toBe(201);
  });
});

describe('revoking a single API key', () => {
  it('stops only that key and records why', async () => {
    const { merchant, apiKey: keyA } = await createMerchantWithKey(env.pool, 'Two keys');
    const { apiKey: keyB } = await rotation.rotate(merchant.publicId, { immediate: false });

    const result = await revocation.revoke(merchant.publicId, keyA.slice(0, 12), 'leaked');
    expect(result.remainingUsableKeys).toBe(1);

    expect((await provision(keyA)).status).toBe(401);
    expect((await provision(keyB)).status).toBe(201);

    const [rows] = await env.pool.query<RowDataPacket[]>(
      'SELECT revocation_reason FROM merchant_api_keys WHERE key_hash = ?',
      [hashApiKey(keyA)],
    );
    expect(rows[0]?.revocation_reason).toBe('leaked');
  });
});
