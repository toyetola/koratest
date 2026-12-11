import { pino } from 'pino';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ConfirmResult,
  PartnerBankClient,
  RegisterResult,
} from '../../src/adapters/partnerBank/PartnerBankClient.js';
import { AccountNumberGenerator } from '../../src/domain/accountNumberGenerator.js';
import { AllocationStatus } from '../../src/domain/allocation.js';
import {
  AccountNumberCollisionError,
  IdempotencyKeyReusedError,
  PartnerRejectedError,
  PartnerUnavailableError,
  ProvisioningInProgressError,
  UnusedAccountLimitReachedError,
} from '../../src/domain/errors.js';
import { VirtualAccountService } from '../../src/services/VirtualAccountService.js';
import { InMemoryUnitOfWork } from '../support/inMemoryRepositories.js';

const BANK_CODE = '000014';
const LEASE_SECONDS = 30;
const MERCHANT_ID = 7;

function setup(maxUnusedAccountsPerCustomer = 1) {
  let now = new Date('2026-01-01T00:00:00Z');
  let serial = 0;
  let id = 0;
  const unitOfWork = new InMemoryUnitOfWork();
  const accountNumbers = new AccountNumberGenerator(
    { nextSerial: async () => ++serial },
    'unit-test-permutation-key-0123456789abcdef',
  );
  const partnerBank = {
    registerAccount: vi.fn<PartnerBankClient['registerAccount']>(
      async (): Promise<RegisterResult> => ({ outcome: 'accepted' }),
    ),
    confirmAccount: vi.fn<PartnerBankClient['confirmAccount']>(
      async (): Promise<ConfirmResult> => ({ outcome: 'confirmed', partnerReference: 'ref-1' }),
    ),
  };
  const service = new VirtualAccountService({
    unitOfWork,
    accountNumbers,
    partnerBank,
    clock: { now: () => now },
    newId: () => `ID${String(++id).padStart(24, '0')}`,
    logger: pino({ level: 'silent' }),
    bankCode: BANK_CODE,
    leaseSeconds: LEASE_SECONDS,
    maxCollisionRetries: 2,
    maxUnusedAccountsPerCustomer,
  });
  const advance = (seconds: number) => {
    now = new Date(now.getTime() + seconds * 1000);
  };
  return { service, unitOfWork, partnerBank, advance, store: unitOfWork.store };
}

const command = (overrides: Partial<{ customerId: string; idempotencyKey: string }> = {}) => ({
  merchantId: MERCHANT_ID,
  customerId: 'cust-1',
  idempotencyKey: 'key-1',
  ...overrides,
});

describe('VirtualAccountService.provision', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('registers, confirms and issues a new account', async () => {
    const result = await ctx.service.provision(command());

    expect(result.created).toBe(true);
    expect(result.account).toMatchObject({
      status: 'ISSUED',
      customerId: 'cust-1',
      bankCode: BANK_CODE,
    });
    expect(result.account.accountNumber).toMatch(/^\d{10}$/);
    expect(ctx.partnerBank.registerAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        accountNumber: result.account.accountNumber,
        customerReference: 'cust-1',
      }),
    );
    expect(ctx.partnerBank.confirmAccount).toHaveBeenCalledWith(result.account.accountNumber);
    expect(ctx.store.allocations[0]?.status).toBe(AllocationStatus.Confirmed);
  });

  it('replays a confirmed request without calling the bank again', async () => {
    const first = await ctx.service.provision(command());
    const second = await ctx.service.provision(command());

    expect(second.created).toBe(false);
    expect(second.account).toEqual(first.account);
    expect(ctx.partnerBank.registerAccount).toHaveBeenCalledTimes(1);
  });

  it('gives a different number for a different idempotency key, even for the same customer', async () => {
    ctx = setup(2);
    const a = await ctx.service.provision(command({ idempotencyKey: 'key-a' }));
    const b = await ctx.service.provision(command({ idempotencyKey: 'key-b' }));
    expect(a.account.accountNumber).not.toBe(b.account.accountNumber);
    expect(ctx.store.customers).toHaveLength(1);
  });

  it('rejects reuse of an idempotency key with a different body', async () => {
    await ctx.service.provision(command());
    await expect(ctx.service.provision(command({ customerId: 'cust-2' }))).rejects.toBeInstanceOf(
      IdempotencyKeyReusedError,
    );
  });

  it('marks the allocation FAILED and burns the number when the bank rejects', async () => {
    ctx.partnerBank.registerAccount.mockResolvedValueOnce({
      outcome: 'rejected',
      reasonCode: 'BAD',
    });

    await expect(ctx.service.provision(command())).rejects.toMatchObject({
      code: 'PARTNER_REJECTED',
      failureCode: 'BAD',
    });
    expect(ctx.store.allocations[0]).toMatchObject({ status: 'FAILED', failureCode: 'BAD' });
    expect(ctx.store.accounts).toHaveLength(0);

    // Replay returns the same failure; a new key gets a new number.
    await expect(ctx.service.provision(command())).rejects.toBeInstanceOf(PartnerRejectedError);
    const retry = await ctx.service.provision(command({ idempotencyKey: 'key-2' }));
    expect(retry.account.accountNumber).not.toBe(ctx.store.allocations[0]?.accountNumber);
  });

  it('treats a confirm-step rejection like a register rejection', async () => {
    ctx.partnerBank.confirmAccount.mockResolvedValueOnce({
      outcome: 'rejected',
      reasonCode: 'DUP',
    });
    await expect(ctx.service.provision(command())).rejects.toBeInstanceOf(PartnerRejectedError);
    expect(ctx.store.allocations[0]?.status).toBe('FAILED');
  });

  it('keeps the allocation PENDING when the bank is unavailable and resumes with the same number', async () => {
    ctx.partnerBank.confirmAccount.mockResolvedValueOnce({
      outcome: 'unavailable',
      reason: 'TIMEOUT',
    });

    await expect(ctx.service.provision(command())).rejects.toBeInstanceOf(PartnerUnavailableError);
    const pendingNumber = ctx.store.allocations[0]!.accountNumber;
    expect(ctx.store.allocations[0]?.status).toBe('PENDING');

    // Lease was released, so an immediate retry resumes rather than getting 409.
    const result = await ctx.service.provision(command());
    expect(result.created).toBe(true);
    expect(result.account.accountNumber).toBe(pendingNumber);
    expect(ctx.store.allocations).toHaveLength(1);
    expect(ctx.store.allocations[0]?.attempts).toBe(2);
  });

  it('returns 409-style in-progress while another attempt holds the lease, and resumes after it expires', async () => {
    // Simulate a crashed worker: a PENDING allocation with a live lease and no bank call made.
    let releaseRegister!: () => void;
    ctx.partnerBank.registerAccount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseRegister = () => resolve({ outcome: 'accepted' });
        }),
    );
    const inFlight = ctx.service.provision(command());
    await vi.waitFor(() => expect(ctx.store.allocations).toHaveLength(1));

    await expect(ctx.service.provision(command())).rejects.toBeInstanceOf(
      ProvisioningInProgressError,
    );

    ctx.advance(LEASE_SECONDS + 1);
    const resumed = await ctx.service.provision(command());
    expect(resumed.created).toBe(true);

    // The original worker finishes late: it must not create a second account.
    releaseRegister();
    const late = await inFlight;
    expect(late.created).toBe(false);
    expect(late.account.accountNumber).toBe(resumed.account.accountNumber);
    expect(ctx.store.accounts).toHaveLength(1);
  });

  it('draws a fresh number when the database reports a collision', async () => {
    const generator = new AccountNumberGenerator(
      { nextSerial: async () => 1 },
      'unit-test-permutation-key-0123456789abcdef',
    );
    ctx.store.takenAccountNumbers.add(await generator.next(BANK_CODE));

    const result = await ctx.service.provision(command());
    expect(ctx.store.takenAccountNumbers.has(result.account.accountNumber)).toBe(false);
  });

  it('gives up after the configured number of collisions', async () => {
    // maxCollisionRetries = 2, so 3 attempts: serials 1, 2, 3 are all made "taken".
    for (let serial = 1; serial <= 3; serial++) {
      const generator = new AccountNumberGenerator(
        { nextSerial: async () => serial },
        'unit-test-permutation-key-0123456789abcdef',
      );
      ctx.store.takenAccountNumbers.add(await generator.next(BANK_CODE));
    }

    await expect(ctx.service.provision(command())).rejects.toBeInstanceOf(
      AccountNumberCollisionError,
    );
    expect(ctx.partnerBank.registerAccount).not.toHaveBeenCalled();
  });
});

describe('VirtualAccountService unused-account limit', () => {
  it('rejects a second unused account for the same customer before drawing a number', async () => {
    const ctx = setup(1);
    await ctx.service.provision(command({ idempotencyKey: 'key-a' }));

    await expect(ctx.service.provision(command({ idempotencyKey: 'key-b' }))).rejects.toMatchObject(
      { code: 'UNUSED_ACCOUNT_LIMIT_REACHED', details: { limit: 1 } },
    );
    expect(ctx.store.allocations).toHaveLength(1);
    expect(ctx.partnerBank.registerAccount).toHaveBeenCalledTimes(1);
  });

  it('applies per customer, not per merchant', async () => {
    const ctx = setup(1);
    await ctx.service.provision(command({ customerId: 'cust-a', idempotencyKey: 'key-a' }));
    const other = await ctx.service.provision(
      command({ customerId: 'cust-b', idempotencyKey: 'key-b' }),
    );
    expect(other.created).toBe(true);
  });

  it('still replays the existing request for the same Idempotency-Key', async () => {
    const ctx = setup(1);
    const first = await ctx.service.provision(command());
    const replay = await ctx.service.provision(command());
    expect(replay).toEqual({ account: first.account, created: false });
  });

  it('frees a slot once the account is funded', async () => {
    const ctx = setup(1);
    await ctx.service.provision(command({ idempotencyKey: 'key-a' }));
    ctx.store.accounts[0]!.status = 'FUNDED';

    const second = await ctx.service.provision(command({ idempotencyKey: 'key-b' }));
    expect(second.created).toBe(true);
  });

  it('does not count accounts the bank rejected', async () => {
    const ctx = setup(1);
    ctx.partnerBank.registerAccount.mockResolvedValueOnce({ outcome: 'rejected', reasonCode: 'X' });
    await expect(ctx.service.provision(command({ idempotencyKey: 'key-a' }))).rejects.toThrow();

    const second = await ctx.service.provision(command({ idempotencyKey: 'key-b' }));
    expect(second.created).toBe(true);
  });

  it('counts a request still waiting on the bank, so the limit cannot be raced', async () => {
    const ctx = setup(1);
    ctx.partnerBank.confirmAccount.mockResolvedValueOnce({ outcome: 'unavailable', reason: 'T' });
    await expect(ctx.service.provision(command({ idempotencyKey: 'key-a' }))).rejects.toThrow();

    await expect(
      ctx.service.provision(command({ idempotencyKey: 'key-b' })),
    ).rejects.toBeInstanceOf(UnusedAccountLimitReachedError);
  });

  it('allows up to the configured limit', async () => {
    const ctx = setup(3);
    for (const key of ['k1', 'k2', 'k3']) {
      await ctx.service.provision(command({ idempotencyKey: key }));
    }
    await expect(ctx.service.provision(command({ idempotencyKey: 'k4' }))).rejects.toBeInstanceOf(
      UnusedAccountLimitReachedError,
    );
  });
});

describe('VirtualAccountService.list', () => {
  async function seed(count: number) {
    const ctx = setup();
    for (let i = 0; i < count; i++) {
      await ctx.service.provision(command({ customerId: `cust-${i}`, idempotencyKey: `key-${i}` }));
    }
    return ctx;
  }

  it('pages through every account exactly once, newest first', async () => {
    const ctx = await seed(5);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await ctx.service.list(MERCHANT_ID, {}, { limit: 2, cursor });
      seen.push(...page.accounts.map((a) => a.customerId));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor);

    expect(pages).toBe(3);
    expect(seen).toEqual(['cust-4', 'cust-3', 'cust-2', 'cust-1', 'cust-0']);
  });

  it('returns no next cursor on the last page', async () => {
    const ctx = await seed(2);
    const page = await ctx.service.list(MERCHANT_ID, {}, { limit: 2 });
    expect(page.accounts).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });

  it('filters by status and customer, and never shows other merchants', async () => {
    const ctx = await seed(3);
    ctx.store.accounts[1]!.status = 'FUNDED';

    const funded = await ctx.service.list(MERCHANT_ID, { statuses: ['FUNDED'] }, { limit: 10 });
    expect(funded.accounts.map((a) => a.customerId)).toEqual(['cust-1']);

    const byCustomer = await ctx.service.list(MERCHANT_ID, { customerId: 'cust-2' }, { limit: 10 });
    expect(byCustomer.accounts).toHaveLength(1);

    const other = await ctx.service.list(MERCHANT_ID + 1, {}, { limit: 10 });
    expect(other.accounts).toHaveLength(0);
  });

  it('rejects a tampered cursor', async () => {
    const ctx = await seed(1);
    await expect(
      ctx.service.list(MERCHANT_ID, {}, { limit: 10, cursor: 'tampered' }),
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
  });
});

describe('VirtualAccountService.getById', () => {
  it("returns only the merchant's own accounts", async () => {
    const ctx = setup();
    const { account } = await ctx.service.provision(command());

    await expect(ctx.service.getById(MERCHANT_ID, account.id)).resolves.toEqual(account);
    await expect(ctx.service.getById(MERCHANT_ID + 1, account.id)).rejects.toMatchObject({
      code: 'VIRTUAL_ACCOUNT_NOT_FOUND',
    });
  });
});
