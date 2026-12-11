import { Allocation, AllocationStatus, type AllocationProps } from '../../src/domain/allocation.js';
import type {
  ApiKeySummary,
  AuthenticatedMerchant,
  MerchantCustomer,
} from '../../src/domain/merchant.js';
import { VirtualAccountStatus, type VirtualAccount } from '../../src/domain/virtualAccount.js';
import {
  DuplicateAccountNumberError,
  DuplicateIdempotencyKeyError,
} from '../../src/repositories/errors.js';
import type {
  IAllocationRepository,
  IMerchantCustomerRepository,
  IMerchantRepository,
  NewAllocation,
  NewVirtualAccount,
  Repositories,
  IUnitOfWork,
  IVirtualAccountRepository,
  ListedVirtualAccount,
  VirtualAccountListQuery,
} from '../../src/repositories/types.js';

/** Fakes with the same constraint behaviour as the MySQL schema (unique keys, PENDING guards). */
export class InMemoryStore {
  customers: MerchantCustomer[] = [];
  allocations: AllocationProps[] = [];
  accounts: (VirtualAccount & { allocationId: number })[] = [];
  /** Account numbers to treat as already taken, to simulate a collision. */
  takenAccountNumbers = new Set<string>();
  merchants: (AuthenticatedMerchant & { status: 'ACTIVE' | 'SUSPENDED' })[] = [];
  apiKeys: StoredApiKey[] = [];
}

export interface StoredApiKey {
  id: number;
  merchantId: number;
  createdAt: Date;
  revocationReason: string | null;
  keyHash: string;
  keyPrefix: string;
  revokedAt: Date | null;
  expiresAt: Date | null;
}

class Merchants implements IMerchantRepository {
  constructor(private readonly store: InMemoryStore) {}

  async findActiveByApiKeyHash(keyHash: string, now: Date) {
    const key = this.store.apiKeys.find(
      (k) =>
        k.keyHash === keyHash &&
        k.revokedAt === null &&
        (k.expiresAt === null || k.expiresAt.getTime() > now.getTime()),
    );
    const merchant = key && this.store.merchants.find((m) => m.id === key.merchantId);
    return merchant?.status === 'ACTIVE' ? { id: merchant.id, publicId: merchant.publicId } : null;
  }

  async findByPublicIdForUpdate(publicId: string) {
    const merchant = this.store.merchants.find((m) => m.publicId === publicId);
    return merchant ? { id: merchant.id, publicId: merchant.publicId } : null;
  }

  async create(publicId: string, _name: string) {
    const merchant = { id: this.store.merchants.length + 1, publicId, status: 'ACTIVE' as const };
    this.store.merchants.push(merchant);
    return { id: merchant.id, publicId };
  }

  async addApiKey(merchantId: number, keyHash: string, keyPrefix: string) {
    this.store.apiKeys.push({
      id: this.store.apiKeys.length + 1,
      merchantId,
      createdAt: new Date(),
      keyHash,
      keyPrefix,
      revokedAt: null,
      expiresAt: null,
      revocationReason: null,
    });
  }

  async listApiKeys(merchantId: number): Promise<ApiKeySummary[]> {
    return this.store.apiKeys
      .filter((k) => k.merchantId === merchantId)
      .reverse()
      .map((k) => ({
        id: k.id,
        prefix: k.keyPrefix,
        createdAt: k.createdAt,
        expiresAt: k.expiresAt,
        revokedAt: k.revokedAt,
        revocationReason: k.revocationReason,
      }));
  }

  async revokeApiKey(keyId: number, now: Date, reason: string | null) {
    const key = this.store.apiKeys.find((k) => k.id === keyId);
    if (key && key.revokedAt === null) {
      key.revokedAt = now;
      key.revocationReason = reason;
    }
  }

  async expireActiveApiKeys(merchantId: number, expiresAt: Date) {
    for (const key of this.store.apiKeys) {
      if (key.merchantId !== merchantId || key.revokedAt !== null) continue;
      if (key.expiresAt === null || key.expiresAt.getTime() > expiresAt.getTime()) {
        key.expiresAt = expiresAt;
      }
    }
  }

  async revokeActiveApiKeys(merchantId: number, now: Date) {
    for (const key of this.store.apiKeys) {
      if (key.merchantId === merchantId && key.revokedAt === null) key.revokedAt = now;
    }
  }
}

class Customers implements IMerchantCustomerRepository {
  constructor(private readonly store: InMemoryStore) {}
  async upsert(merchantId: number, externalCustomerId: string): Promise<MerchantCustomer> {
    const existing = this.store.customers.find(
      (c) => c.merchantId === merchantId && c.externalCustomerId === externalCustomerId,
    );
    if (existing) return existing;
    const customer = { id: this.store.customers.length + 1, merchantId, externalCustomerId };
    this.store.customers.push(customer);
    return customer;
  }

  async lock(_merchantCustomerId: number) {
    // Single-threaded fake: nothing to lock.
  }
}

class Allocations implements IAllocationRepository {
  constructor(private readonly store: InMemoryStore) {}

  async findByIdempotencyKeyForUpdate(merchantId: number, key: string) {
    const row = this.store.allocations.find(
      (a) => a.merchantId === merchantId && a.idempotencyKey === key,
    );
    return row ? new Allocation({ ...row }) : null;
  }

  async insert(input: NewAllocation): Promise<Allocation> {
    if (
      this.store.allocations.some(
        (a) => a.merchantId === input.merchantId && a.idempotencyKey === input.idempotencyKey,
      )
    ) {
      throw new DuplicateIdempotencyKeyError();
    }
    if (
      this.store.takenAccountNumbers.has(input.accountNumber) ||
      this.store.allocations.some((a) => a.accountNumber === input.accountNumber)
    ) {
      throw new DuplicateAccountNumberError();
    }
    const row: AllocationProps = {
      ...input,
      id: this.store.allocations.length + 1,
      status: AllocationStatus.Pending,
      failureCode: null,
      attempts: 1,
    };
    this.store.allocations.push(row);
    return new Allocation({ ...row });
  }

  async renewLease(id: number, leaseExpiresAt: Date): Promise<Allocation> {
    const row = this.row(id);
    row.leaseExpiresAt = leaseExpiresAt;
    row.attempts += 1;
    return new Allocation({ ...row });
  }

  async markConfirmed(id: number) {
    return this.transition(id, AllocationStatus.Confirmed, null);
  }

  async markFailed(id: number, failureCode: string) {
    return this.transition(id, AllocationStatus.Failed, failureCode);
  }

  async releaseLease(id: number, now: Date) {
    const row = this.row(id);
    if (row.status === AllocationStatus.Pending) row.leaseExpiresAt = now;
  }

  async countUnusedForCustomer(merchantCustomerId: number) {
    return this.store.allocations.filter((a) => {
      if (a.merchantCustomerId !== merchantCustomerId) return false;
      if (a.status === AllocationStatus.Pending) return true;
      const account = this.store.accounts.find((acc) => acc.allocationId === a.id);
      return (
        a.status === AllocationStatus.Confirmed && account?.status === VirtualAccountStatus.Issued
      );
    }).length;
  }

  private transition(id: number, status: AllocationStatus, failureCode: string | null) {
    const row = this.row(id);
    if (row.status !== AllocationStatus.Pending) return false;
    row.status = status;
    row.failureCode = failureCode;
    return true;
  }

  private row(id: number): AllocationProps {
    const row = this.store.allocations.find((a) => a.id === id);
    if (!row) throw new Error(`no allocation ${id}`);
    return row;
  }
}

class Accounts implements IVirtualAccountRepository {
  constructor(private readonly store: InMemoryStore) {}

  async insert({ publicId, allocation }: NewVirtualAccount) {
    const { props } = allocation;
    const customer = this.store.customers.find((c) => c.id === props.merchantCustomerId)!;
    this.store.accounts.push({
      id: publicId,
      allocationId: props.id,
      merchantId: props.merchantId,
      customerId: customer.externalCustomerId,
      accountNumber: props.accountNumber,
      bankCode: props.bankCode,
      status: VirtualAccountStatus.Issued,
      createdAt: new Date(),
    });
  }

  async findByAllocationId(allocationId: number) {
    return this.strip(this.store.accounts.find((a) => a.allocationId === allocationId));
  }

  async findByPublicId(merchantId: number, publicId: string) {
    return this.strip(
      this.store.accounts.find((a) => a.id === publicId && a.merchantId === merchantId),
    );
  }

  async list(query: VirtualAccountListQuery): Promise<ListedVirtualAccount[]> {
    const after = query.after;
    return this.store.accounts
      .map((row, index) => ({ row, cursor: { createdAt: row.createdAt, rowId: index + 1 } }))
      .filter(({ row, cursor }) => {
        if (row.merchantId !== query.merchantId) return false;
        if (query.statuses?.length && !query.statuses.includes(row.status)) return false;
        if (query.customerId && row.customerId !== query.customerId) return false;
        if (query.accountNumber && row.accountNumber !== query.accountNumber) return false;
        if (query.createdFrom && row.createdAt < query.createdFrom) return false;
        if (query.createdTo && row.createdAt >= query.createdTo) return false;
        if (!after) return true;
        const t = row.createdAt.getTime();
        const a = after.createdAt.getTime();
        return t < a || (t === a && cursor.rowId < after.rowId);
      })
      .sort(
        (x, y) =>
          y.cursor.createdAt.getTime() - x.cursor.createdAt.getTime() ||
          y.cursor.rowId - x.cursor.rowId,
      )
      .slice(0, query.limit)
      .map(({ row, cursor }) => ({ account: this.strip(row)!, cursor }));
  }

  private strip(row: (VirtualAccount & { allocationId: number }) | undefined) {
    if (!row) return null;
    const { allocationId: _allocationId, ...account } = row;
    return account;
  }
}

export class InMemoryUnitOfWork implements IUnitOfWork {
  readonly reader: Repositories;
  transactions = 0;

  constructor(readonly store = new InMemoryStore()) {
    this.reader = {
      merchantCustomers: new Customers(store),
      allocations: new Allocations(store),
      virtualAccounts: new Accounts(store),
      merchants: new Merchants(store),
    };
  }

  async transaction<T>(work: (repositories: Repositories) => Promise<T>): Promise<T> {
    this.transactions++;
    return work(this.reader);
  }
}
