import type { RowDataPacket } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appFor,
  createMerchantWithKey,
  startTestEnvironment,
  type TestEnvironment,
} from '../support/testEnvironment.js';

let env: TestEnvironment;
let app: ReturnType<typeof appFor>;
let apiKey: string;
let keyCounter = 0;

beforeAll(async () => {
  env = await startTestEnvironment();
  app = appFor(env, undefined, {
    ...env.config,
    provisioning: { ...env.config.provisioning, maxUnusedAccountsPerCustomer: 1 },
  });
  apiKey = (await createMerchantWithKey(env.pool, 'Limited')).apiKey;
});

afterAll(async () => {
  await env?.stop();
});

function post(customerId: string) {
  return request(app)
    .post('/api/v1/virtual-accounts')
    .set('Authorization', `Bearer ${apiKey}`)
    .set('Idempotency-Key', `limit-${++keyCounter}`)
    .send({ customerId });
}

describe('unused virtual account limit (1 per customer)', () => {
  it('returns 409 for a second unused account and does not draw a number', async () => {
    expect((await post('cust-limit')).status).toBe(201);

    const second = await post('cust-limit');
    expect(second.status).toBe(409);
    expect(second.body.error).toMatchObject({
      code: 'UNUSED_ACCOUNT_LIMIT_REACHED',
      details: { limit: 1 },
    });

    const [rows] = await env.pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM account_number_allocations a
       JOIN merchant_customers c ON c.id = a.merchant_customer_id
       WHERE c.external_customer_id = 'cust-limit'`,
    );
    expect(Number(rows[0]?.n)).toBe(1);
  });

  it('allows a new account once the existing one is funded', async () => {
    const first = await post('cust-funded');
    await env.pool.execute("UPDATE virtual_accounts SET status = 'FUNDED' WHERE public_id = ?", [
      first.body.id,
    ]);
    expect((await post('cust-funded')).status).toBe(201);
  });

  it('lets exactly one of many concurrent requests for one customer through', async () => {
    const responses = await Promise.all(Array.from({ length: 10 }, () => post('cust-race')));
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(9);
  });
});
