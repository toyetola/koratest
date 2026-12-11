import type { RowDataPacket } from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PartnerBankClient } from '../../src/adapters/partnerBank/PartnerBankClient.js';
import { SandboxPartnerBankClient } from '../../src/adapters/partnerBank/SandboxPartnerBankClient.js';
import { isValidNuban } from '../../src/domain/nuban.js';
import {
  appFor,
  createMerchantWithKey,
  startTestEnvironment,
  TEST_BANK_CODE,
  type TestEnvironment,
} from '../support/testEnvironment.js';

let env: TestEnvironment;
let app: ReturnType<typeof appFor>;
let apiKey: string;
let otherApiKey: string;

beforeAll(async () => {
  env = await startTestEnvironment();
  app = appFor(env);
  apiKey = (await createMerchantWithKey(env.pool, 'Acme')).apiKey;
  otherApiKey = (await createMerchantWithKey(env.pool, 'Other')).apiKey;
});

afterAll(async () => {
  await env?.stop();
});

let keyCounter = 0;
const newKey = () => `test-key-${++keyCounter}-${Date.now()}`;

function post(body: unknown, options: { key?: string; idempotencyKey?: string | null } = {}) {
  const req = request(app)
    .post('/api/v1/virtual-accounts')
    .set('Authorization', `Bearer ${options.key ?? apiKey}`);
  if (options.idempotencyKey !== null)
    req.set('Idempotency-Key', options.idempotencyKey ?? newKey());
  return req.send(body as object);
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const [rows] = await env.pool.query<RowDataPacket[]>(sql, params);
  return Number(rows[0]?.n);
}

describe('POST /api/v1/virtual-accounts', () => {
  it('issues a NUBAN-valid account and replays it for the same Idempotency-Key', async () => {
    const idempotencyKey = newKey();
    const first = await post({ customerId: 'cust-100' }, { idempotencyKey });

    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      status: 'ISSUED',
      customerId: 'cust-100',
      bankCode: TEST_BANK_CODE,
    });
    expect(isValidNuban(TEST_BANK_CODE, first.body.accountNumber)).toBe(true);
    expect(first.headers['x-request-id']).toBeDefined();

    const replay = await post({ customerId: 'cust-100' }, { idempotencyKey });
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual(first.body);

    const fresh = await post({ customerId: 'cust-100' });
    expect(fresh.status).toBe(201);
    expect(fresh.body.accountNumber).not.toBe(first.body.accountNumber);
  });

  it('rejects missing or bad credentials with 401', async () => {
    const none = await request(app).post('/api/v1/virtual-accounts').send({ customerId: 'c' });
    expect(none.status).toBe(401);
    const bad = await post({ customerId: 'c' }, { key: 'sk_live_not-a-real-key' });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('validates the body and the Idempotency-Key header', async () => {
    expect((await post({}, {})).status).toBe(400);
    expect((await post({ customerId: '' })).status).toBe(400);
    expect((await post({ customerId: 'ok', extra: 1 })).status).toBe(400);
    const noKey = await post({ customerId: 'ok' }, { idempotencyKey: null });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe('VALIDATION_ERROR');

    const malformed = await request(app)
      .post('/api/v1/virtual-accounts')
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Idempotency-Key', newKey())
      .set('Content-Type', 'application/json')
      .send('{"customerId":');
    expect(malformed.status).toBe(400);
  });

  it('returns 422 when an Idempotency-Key is reused with a different body', async () => {
    const idempotencyKey = newKey();
    expect((await post({ customerId: 'a' }, { idempotencyKey })).status).toBe(201);
    const reused = await post({ customerId: 'b' }, { idempotencyKey });
    expect(reused.status).toBe(422);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('scopes idempotency keys per merchant', async () => {
    const idempotencyKey = newKey();
    const mine = await post({ customerId: 'shared' }, { idempotencyKey });
    const theirs = await post({ customerId: 'shared' }, { idempotencyKey, key: otherApiKey });
    expect(mine.status).toBe(201);
    expect(theirs.status).toBe(201);
    expect(theirs.body.accountNumber).not.toBe(mine.body.accountNumber);
  });

  it('gives 200 concurrent requests 200 distinct account numbers', async () => {
    const responses = await Promise.all(
      Array.from({ length: 200 }, (_, i) => post({ customerId: `bulk-${i % 20}` })),
    );
    expect(responses.every((r) => r.status === 201)).toBe(true);
    const numbers = new Set(responses.map((r) => r.body.accountNumber as string));
    expect(numbers.size).toBe(200);
    for (const accountNumber of numbers)
      expect(isValidNuban(TEST_BANK_CODE, accountNumber)).toBe(true);
  });

  it('creates exactly one allocation when the same key is sent concurrently', async () => {
    const idempotencyKey = newKey();
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => post({ customerId: 'race' }, { idempotencyKey })),
    );
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.every((s) => [200, 201, 409].includes(s))).toBe(true);
    expect(
      await count(
        'SELECT COUNT(*) AS n FROM account_number_allocations WHERE idempotency_key = ?',
        [idempotencyKey],
      ),
    ).toBe(1);
  });

  it('returns 502 on a bank rejection, burns the number, and replays the failure', async () => {
    const idempotencyKey = newKey();
    const rejected = await post({ customerId: 'sandbox_reject_1' }, { idempotencyKey });
    expect(rejected.status).toBe(502);
    expect(rejected.body.error).toMatchObject({
      code: 'PARTNER_REJECTED',
      details: { failureCode: 'SANDBOX_REJECTED' },
    });

    const [rows] = await env.pool.query<RowDataPacket[]>(
      'SELECT status, account_number FROM account_number_allocations WHERE idempotency_key = ?',
      [idempotencyKey],
    );
    expect(rows[0]?.status).toBe('FAILED');
    expect(
      await count('SELECT COUNT(*) AS n FROM virtual_accounts WHERE account_number = ?', [
        rows[0]?.account_number,
      ]),
    ).toBe(0);

    expect((await post({ customerId: 'sandbox_reject_1' }, { idempotencyKey })).status).toBe(502);
  });
});

describe('POST /api/v1/virtual-accounts with an unreliable bank', () => {
  it('returns 503, then resumes with the same number on retry', async () => {
    const sandbox = new SandboxPartnerBankClient();
    let failConfirm = true;
    const flakyBank: PartnerBankClient = {
      registerAccount: (req) => sandbox.registerAccount(req),
      confirmAccount: async (accountNumber) =>
        failConfirm
          ? { outcome: 'unavailable', reason: 'TIMEOUT' }
          : sandbox.confirmAccount(accountNumber),
    };
    const flakyApp = appFor(env, flakyBank);
    const idempotencyKey = newKey();
    const send = () =>
      request(flakyApp)
        .post('/api/v1/virtual-accounts')
        .set('Authorization', `Bearer ${apiKey}`)
        .set('Idempotency-Key', idempotencyKey)
        .send({ customerId: 'flaky' });

    const first = await send();
    expect(first.status).toBe(503);
    expect(first.headers['retry-after']).toBeDefined();
    const [before] = await env.pool.query<RowDataPacket[]>(
      'SELECT status, account_number FROM account_number_allocations WHERE idempotency_key = ?',
      [idempotencyKey],
    );
    expect(before[0]?.status).toBe('PENDING');

    failConfirm = false;
    const second = await send();
    expect(second.status).toBe(201);
    expect(second.body.accountNumber).toBe(before[0]?.account_number);

    const [after] = await env.pool.query<RowDataPacket[]>(
      'SELECT status, attempts FROM account_number_allocations WHERE idempotency_key = ?',
      [idempotencyKey],
    );
    expect(after[0]).toMatchObject({ status: 'CONFIRMED', attempts: 2 });
  });
});

describe('GET /api/v1/virtual-accounts/:id', () => {
  it("returns the merchant's own account and 404 for anyone else's", async () => {
    const created = await post({ customerId: 'lookup' });
    const path = `/api/v1/virtual-accounts/${created.body.id}`;

    const own = await request(app).get(path).set('Authorization', `Bearer ${apiKey}`);
    expect(own.status).toBe(200);
    expect(own.body).toEqual(created.body);

    const other = await request(app).get(path).set('Authorization', `Bearer ${otherApiKey}`);
    expect(other.status).toBe(404);

    const garbage = await request(app)
      .get('/api/v1/virtual-accounts/not-an-id')
      .set('Authorization', `Bearer ${apiKey}`);
    expect(garbage.status).toBe(404);
  });
});

describe('database constraints', () => {
  it('rejects a duplicate account number even if application checks are bypassed', async () => {
    const created = await post({ customerId: 'dup-check' });
    const [rows] = await env.pool.query<RowDataPacket[]>(
      'SELECT merchant_id, merchant_customer_id FROM account_number_allocations WHERE account_number = ?',
      [created.body.accountNumber],
    );
    await expect(
      env.pool.query(
        `INSERT INTO account_number_allocations
           (public_id, merchant_id, merchant_customer_id, account_number, bank_code,
            idempotency_key, request_fingerprint, lease_expires_at)
         VALUES ('01JZZZZZZZZZZZZZZZZZZZZZZZ', ?, ?, ?, ?, 'manual', REPEAT('0', 64), NOW())`,
        [
          rows[0]?.merchant_id,
          rows[0]?.merchant_customer_id,
          created.body.accountNumber,
          TEST_BANK_CODE,
        ],
      ),
    ).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  });

  it('serves /health', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
  });
});
