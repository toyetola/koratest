import type { Allocation } from '../domain/allocation.js';
import type { ApiKeySummary, AuthenticatedMerchant, MerchantCustomer } from '../domain/merchant.js';
import type { VirtualAccount, VirtualAccountStatus } from '../domain/virtualAccount.js';
import type { PageCursor } from '../services/pagination.js';

export interface NewAllocation {
  publicId: string;
  merchantId: number;
  merchantCustomerId: number;
  accountNumber: string;
  bankCode: string;
  idempotencyKey: string;
  requestFingerprint: string;
  leaseExpiresAt: Date;
}

export interface NewVirtualAccount {
  publicId: string;
  allocation: Allocation;
  partnerReference: string | null;
}

export interface IMerchantCustomerRepository {
  /** Returns the existing customer or creates it. */
  upsert(merchantId: number, externalCustomerId: string): Promise<MerchantCustomer>;
  /** Locks the customer row until the transaction ends, so limit checks for one customer run in turn. */
  lock(merchantCustomerId: number): Promise<void>;
}

export interface IAllocationRepository {
  /** Locks the row until the transaction ends. */
  findByIdempotencyKeyForUpdate(
    merchantId: number,
    idempotencyKey: string,
  ): Promise<Allocation | null>;
  /** @throws DuplicateIdempotencyKeyError, DuplicateAccountNumberError */
  insert(allocation: NewAllocation): Promise<Allocation>;
  renewLease(allocationId: number, leaseExpiresAt: Date): Promise<Allocation>;
  /** Each transition only applies from PENDING; returns false if the allocation already moved on. */
  markConfirmed(allocationId: number): Promise<boolean>;
  markFailed(allocationId: number, failureCode: string): Promise<boolean>;
  releaseLease(allocationId: number, now: Date): Promise<void>;
  /** Allocations still waiting on the bank, plus confirmed accounts still ISSUED (never funded). */
  countUnusedForCustomer(merchantCustomerId: number): Promise<number>;
}

export interface VirtualAccountListQuery {
  merchantId: number;
  statuses?: VirtualAccountStatus[];
  customerId?: string;
  accountNumber?: string;
  /** Inclusive. */
  createdFrom?: Date;
  /** Exclusive. */
  createdTo?: Date;
  /** Return rows strictly after this position. */
  after?: PageCursor;
  limit: number;
}

export interface ListedVirtualAccount {
  account: VirtualAccount;
  cursor: PageCursor;
}

export interface IVirtualAccountRepository {
  insert(account: NewVirtualAccount): Promise<void>;
  findByAllocationId(allocationId: number): Promise<VirtualAccount | null>;
  findByPublicId(merchantId: number, publicId: string): Promise<VirtualAccount | null>;
  /** Newest first, ordered by (created_at, id) so pages are stable while new rows arrive. */
  list(query: VirtualAccountListQuery): Promise<ListedVirtualAccount[]>;
}

export interface IMerchantRepository {
  /** An ACTIVE merchant whose key is neither revoked nor past its expiry at `now`. */
  findActiveByApiKeyHash(keyHash: string, now: Date): Promise<AuthenticatedMerchant | null>;
  /** Locks the merchant row until the transaction ends, so rotations for one merchant run in turn. */
  findByPublicIdForUpdate(publicId: string): Promise<AuthenticatedMerchant | null>;
  create(publicId: string, name: string): Promise<AuthenticatedMerchant>;
  addApiKey(merchantId: number, keyHash: string, keyPrefix: string): Promise<void>;
  /** Sets expiry on the merchant's usable keys, only ever moving it earlier. */
  expireActiveApiKeys(merchantId: number, expiresAt: Date): Promise<void>;
  revokeActiveApiKeys(merchantId: number, now: Date): Promise<void>;
  /** All of the merchant's keys, newest first. */
  listApiKeys(merchantId: number): Promise<ApiKeySummary[]>;
  revokeApiKey(keyId: number, now: Date, reason: string | null): Promise<void>;
}

export interface Repositories {
  merchantCustomers: IMerchantCustomerRepository;
  allocations: IAllocationRepository;
  virtualAccounts: IVirtualAccountRepository;
  merchants: IMerchantRepository;
}

export interface IUnitOfWork {
  /** Runs `work` in one database transaction: it commits if `work` resolves, rolls back if it throws. */
  transaction<T>(work: (repositories: Repositories) => Promise<T>): Promise<T>;
  /** Repositories outside a transaction, for plain reads. */
  readonly reader: Repositories;
}
