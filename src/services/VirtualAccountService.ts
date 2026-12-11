import { createHash } from 'node:crypto';
import type {
  ConfirmResult,
  PartnerBankClient,
} from '../adapters/partnerBank/PartnerBankClient.js';
import type { AccountNumberSource } from '../domain/accountNumberGenerator.js';
import { type Allocation, AllocationStatus } from '../domain/allocation.js';
import {
  AccountNumberCollisionError,
  DomainError,
  IdempotencyKeyReusedError,
  PartnerRejectedError,
  PartnerUnavailableError,
  ProvisioningInProgressError,
  UnusedAccountLimitReachedError,
  VirtualAccountNotFoundError,
} from '../domain/errors.js';
import type { VirtualAccount, VirtualAccountStatus } from '../domain/virtualAccount.js';
import type { Logger } from '../logging/logger.js';
import {
  DuplicateAccountNumberError,
  DuplicateIdempotencyKeyError,
} from '../repositories/errors.js';
import type { Repositories, IUnitOfWork } from '../repositories/types.js';
import type { Clock } from './clock.js';
import { decodeCursor, encodeCursor } from './pagination.js';

export interface ProvisionCommand {
  merchantId: number;
  customerId: string;
  idempotencyKey: string;
}

export interface ProvisionResult {
  account: VirtualAccount;
  /** false when this is a replay of an earlier request with the same Idempotency-Key. */
  created: boolean;
}

export interface ListFilters {
  statuses?: VirtualAccountStatus[];
  customerId?: string;
  accountNumber?: string;
  createdFrom?: Date;
  createdTo?: Date;
}

export interface AccountPage {
  accounts: VirtualAccount[];
  /** Pass back to get the next page; null on the last page. */
  nextCursor: string | null;
}

export interface VirtualAccountServiceDeps {
  unitOfWork: IUnitOfWork;
  accountNumbers: AccountNumberSource;
  partnerBank: PartnerBankClient;
  clock: Clock;
  newId: () => string;
  logger: Logger;
  bankCode: string;
  leaseSeconds: number;
  maxCollisionRetries: number;
  maxUnusedAccountsPerCustomer: number;
}

type Reservation =
  { kind: 'replay'; account: VirtualAccount } | { kind: 'proceed'; allocation: Allocation };

const MS_PER_SECOND = 1000;
const IDEMPOTENCY_RACE_RETRIES = 1;
const UNKNOWN_FAILURE_CODE = 'UNKNOWN';

export class VirtualAccountService {
  constructor(private readonly deps: VirtualAccountServiceDeps) {}

  async provision(command: ProvisionCommand): Promise<ProvisionResult> {
    const startedAt = performance.now();
    let allocationId: number | undefined;
    let outcome = 'error';
    try {
      const reservation = await this.reserve(command);
      if (reservation.kind === 'replay') {
        outcome = 'replayed';
        return { account: reservation.account, created: false };
      }
      allocationId = reservation.allocation.id;
      const bankResult = await this.registerWithPartner(reservation.allocation, command.customerId);
      const result = await this.finalize(reservation.allocation, bankResult);
      outcome = result.created ? 'created' : 'replayed';
      return result;
    } catch (error) {
      outcome = error instanceof DomainError ? error.code : 'error';
      throw error;
    } finally {
      // merchantId (public id) and requestId are added by the logger's request-context mixin.
      this.deps.logger.info({
        event: 'virtual_account.provision',
        allocationId,
        outcome,
        durationMs: Math.round(performance.now() - startedAt),
      });
    }
  }

  async getById(merchantId: number, publicId: string): Promise<VirtualAccount> {
    const account = await this.deps.unitOfWork.reader.virtualAccounts.findByPublicId(
      merchantId,
      publicId,
    );
    if (!account) throw new VirtualAccountNotFoundError();
    return account;
  }

  async list(
    merchantId: number,
    filters: ListFilters,
    page: { limit: number; cursor?: string },
  ): Promise<AccountPage> {
    // One extra row tells us whether another page exists without a COUNT query.
    const rows = await this.deps.unitOfWork.reader.virtualAccounts.list({
      ...filters,
      merchantId,
      after: page.cursor ? decodeCursor(page.cursor) : undefined,
      limit: page.limit + 1,
    });
    const pageRows = rows.slice(0, page.limit);
    const last = pageRows.at(-1);
    return {
      accounts: pageRows.map((row) => row.account),
      nextCursor: rows.length > page.limit && last ? encodeCursor(last.cursor) : null,
    };
  }

  /** Step 1: find or create the allocation for this Idempotency-Key, in one short transaction. */
  private async reserve(command: ProvisionCommand): Promise<Reservation> {
    const fingerprint = fingerprintRequest(command);
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.deps.unitOfWork.transaction((repos) =>
          this.reserveInTransaction(repos, command, fingerprint),
        );
      } catch (error) {
        // A concurrent request with the same key inserted first; rerun to read its allocation.
        if (error instanceof DuplicateIdempotencyKeyError && attempt < IDEMPOTENCY_RACE_RETRIES) {
          continue;
        }
        throw error;
      }
    }
  }

  private async reserveInTransaction(
    repos: Repositories,
    command: ProvisionCommand,
    fingerprint: string,
  ): Promise<Reservation> {
    const now = this.deps.clock.now();
    const existing = await repos.allocations.findByIdempotencyKeyForUpdate(
      command.merchantId,
      command.idempotencyKey,
    );
    if (existing) return this.resolveExisting(repos, existing, fingerprint, now);

    const customer = await repos.merchantCustomers.upsert(command.merchantId, command.customerId);
    await this.assertUnderUnusedLimit(repos, customer.id);
    const allocation = await this.insertWithFreshNumber(repos, {
      merchantId: command.merchantId,
      merchantCustomerId: customer.id,
      idempotencyKey: command.idempotencyKey,
      requestFingerprint: fingerprint,
      leaseExpiresAt: this.leaseUntil(now),
    });
    return { kind: 'proceed', allocation };
  }

  /**
   * Checked before a number is drawn, so a rejected request costs no serial and no bank call.
   * The customer row lock makes concurrent requests for one customer count one at a time.
   */
  private async assertUnderUnusedLimit(repos: Repositories, merchantCustomerId: number) {
    await repos.merchantCustomers.lock(merchantCustomerId);
    const unused = await repos.allocations.countUnusedForCustomer(merchantCustomerId);
    if (unused >= this.deps.maxUnusedAccountsPerCustomer) {
      throw new UnusedAccountLimitReachedError(this.deps.maxUnusedAccountsPerCustomer);
    }
  }

  private async resolveExisting(
    repos: Repositories,
    allocation: Allocation,
    fingerprint: string,
    now: Date,
  ): Promise<Reservation> {
    if (!allocation.matchesRequest(fingerprint)) throw new IdempotencyKeyReusedError();

    switch (allocation.status) {
      case AllocationStatus.Confirmed:
        return { kind: 'replay', account: await this.requireAccount(repos, allocation.id) };
      case AllocationStatus.Failed:
        throw new PartnerRejectedError(allocation.props.failureCode ?? UNKNOWN_FAILURE_CODE);
      case AllocationStatus.Pending: {
        if (allocation.isLeaseActive(now)) throw new ProvisioningInProgressError();
        // The earlier attempt timed out or crashed. Resume with the SAME number: the bank may
        // already have it, and registering a second number would leave an orphan at the bank.
        const resumed = await repos.allocations.renewLease(allocation.id, this.leaseUntil(now));
        return { kind: 'proceed', allocation: resumed };
      }
    }
  }

  private async insertWithFreshNumber(
    repos: Repositories,
    input: Omit<
      Parameters<Repositories['allocations']['insert']>[0],
      'publicId' | 'accountNumber' | 'bankCode'
    >,
  ): Promise<Allocation> {
    const attempts = this.deps.maxCollisionRetries + 1;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const accountNumber = await this.deps.accountNumbers.next(this.deps.bankCode);
      try {
        return await repos.allocations.insert({
          ...input,
          publicId: this.deps.newId(),
          accountNumber,
          bankCode: this.deps.bankCode,
        });
      } catch (error) {
        if (!(error instanceof DuplicateAccountNumberError)) throw error;
        // Should be impossible while the permutation key is unchanged; worth paging someone.
        this.deps.logger.error({ event: 'account_number.collision', attempt });
      }
    }
    throw new AccountNumberCollisionError(attempts);
  }

  /** Step 2: talk to the bank. No transaction is open here. */
  private async registerWithPartner(
    allocation: Allocation,
    customerId: string,
  ): Promise<ConfirmResult> {
    const registered = await this.deps.partnerBank.registerAccount({
      accountNumber: allocation.accountNumber,
      bankCode: allocation.props.bankCode,
      reference: allocation.props.publicId,
      customerReference: customerId,
    });
    if (registered.outcome !== 'accepted') return registered;
    return this.deps.partnerBank.confirmAccount(allocation.accountNumber);
  }

  /** Step 3: record what the bank said, in one short transaction. */
  private async finalize(allocation: Allocation, result: ConfirmResult): Promise<ProvisionResult> {
    const { unitOfWork, clock } = this.deps;
    switch (result.outcome) {
      case 'confirmed':
        return unitOfWork.transaction(async (repos) => {
          const won = await repos.allocations.markConfirmed(allocation.id);
          if (won) {
            await repos.virtualAccounts.insert({
              publicId: this.deps.newId(),
              allocation,
              partnerReference: result.partnerReference,
            });
          }
          const account = await repos.virtualAccounts.findByAllocationId(allocation.id);
          // Not won and no account: another worker took over the lease and has not finished yet.
          if (!account) throw new ProvisioningInProgressError();
          return { account, created: won };
        });
      case 'rejected':
        await unitOfWork.transaction((repos) =>
          repos.allocations.markFailed(allocation.id, result.reasonCode),
        );
        throw new PartnerRejectedError(result.reasonCode);
      case 'unavailable':
        this.deps.logger.warn({
          event: 'partner_bank.unavailable',
          allocationId: allocation.id,
          reason: result.reason,
        });
        await unitOfWork.transaction((repos) =>
          repos.allocations.releaseLease(allocation.id, clock.now()),
        );
        throw new PartnerUnavailableError();
    }
  }

  private async requireAccount(repos: Repositories, allocationId: number): Promise<VirtualAccount> {
    const account = await repos.virtualAccounts.findByAllocationId(allocationId);
    if (!account) throw new Error(`Invariant: confirmed allocation ${allocationId} has no account`);
    return account;
  }

  private leaseUntil(now: Date): Date {
    return new Date(now.getTime() + this.deps.leaseSeconds * MS_PER_SECOND);
  }
}

function fingerprintRequest(command: ProvisionCommand): string {
  return createHash('sha256')
    .update(JSON.stringify({ customerId: command.customerId }))
    .digest('hex');
}
