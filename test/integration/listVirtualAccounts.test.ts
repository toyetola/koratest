import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  appFor,
  createMerchantWithKey,
  startTestEnvironment,
  type TestEnvironment,
} from '../support/testEnvironment.js';

interface AccountBody {
  id: string;
  accountNumber: string;
  status: string;
  customerId: string;
  createdAt: string;
}

let env: TestEnvironment;
let app: ReturnType<typeof appFor>;
let apiKey: string;
let otherApiKey: string;
const created: AccountBody[] = [];

beforeAll(async () => {
  env = await startTestEnvironment();
  app = appFor(env);
  apiKey = (await createMerchantWithKey(env.pool, 'Lister')).apiKey;
  otherApiKey = (await createMerchantWithKey(env.pool, 'Other')).apiKey;

  for (let i = 0; i < 7; i++) {
    const res = await request(app)
      .post('/api/v1/virtual-accounts')
      .set('Authorization', `Bearer ${apiKey}`)
      .set('Idempotency-Key', `list-${i}`)
      .send({ customerId: i < 5 ? `cust-${i}` : 'cust-repeat' });
    created.push(res.body);
  }
  await request(app)
    .post('/api/v1/virtual-accounts')
    .set('Authorization', `Bearer ${otherApiKey}`)
    .set('Idempotency-Key', 'other-1')
    .send({ customerId: 'cust-0' });

  await env.pool.execute(
    "UPDATE virtual_accounts SET status = 'FUNDED' WHERE public_id IN (?, ?)",
    [created[1]!.id, created[3]!.id],
  );
});

afterAll(async () => {
  await env?.stop();
});

function list(query: Record<string, string | number> = {}, key = apiKey) {
  return request(app)
    .get('/api/v1/virtual-accounts')
    .query(query)
    .set('Authorization', `Bearer ${key}`);
}

const ids = (res: request.Response) => (res.body.data as AccountBody[]).map((a) => a.id);

describe('GET /api/v1/virtual-accounts', () => {
  it("returns only the caller's accounts, newest first", async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual(created.map((a) => a.id).reverse());
    expect(res.body.pagination).toEqual({ limit: 20, hasMore: false, nextCursor: null });
  });

  it('pages with a cursor and visits every account exactly once', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const res = await list(cursor ? { limit: 3, cursor } : { limit: 3 });
      expect(res.status).toBe(200);
      seen.push(...ids(res));
      cursor = res.body.pagination.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(created.map((a) => a.id).reverse());
  });

  it('filters by one or several statuses', async () => {
    const funded = await list({ status: 'FUNDED' });
    expect(ids(funded).sort()).toEqual([created[1]!.id, created[3]!.id].sort());

    const both = await list({ status: 'ISSUED,FUNDED' });
    expect(ids(both)).toHaveLength(7);

    expect(ids(await list({ status: 'CLOSED' }))).toEqual([]);
  });

  it('filters by customer, account number and creation time, combined with status', async () => {
    expect(ids(await list({ customerId: 'cust-repeat' }))).toEqual([
      created[6]!.id,
      created[5]!.id,
    ]);
    expect(ids(await list({ accountNumber: created[2]!.accountNumber }))).toEqual([created[2]!.id]);
    expect(ids(await list({ customerId: 'cust-1', status: 'ISSUED' }))).toEqual([]);

    const after = new Date(Date.parse(created[4]!.createdAt));
    const recent = await list({ createdFrom: after.toISOString() });
    expect(ids(recent)).toEqual([created[6]!.id, created[5]!.id, created[4]!.id]);
  });

  it('rejects invalid filters with 400', async () => {
    const cases: Record<string, string | number>[] = [
      { status: 'PAID' },
      { limit: 101 },
      { limit: 0 },
      { accountNumber: '123' },
      { createdFrom: 'yesterday' },
      { createdFrom: '2026-02-01T00:00:00Z', createdTo: '2026-01-01T00:00:00Z' },
      { sort: 'asc' },
      { cursor: 'tampered' },
    ];
    for (const query of cases) {
      const res = await list(query);
      expect(res.status, JSON.stringify(query)).toBe(400);
    }
  });

  it('requires authentication', async () => {
    expect((await request(app).get('/api/v1/virtual-accounts')).status).toBe(401);
  });
});
