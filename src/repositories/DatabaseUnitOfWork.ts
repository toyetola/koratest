import { isRetryableLockError, type Pool, type Queryable } from '../db/pool.js';
import type { Repositories, IUnitOfWork } from './types.js';
import { AllocationRepository } from './AllocationRepository.js';
import { MerchantCustomerRepository } from './MerchantCustomerRepository.js';
import { MerchantRepository } from './MerchantRepository.js';
import { VirtualAccountRepository } from './VirtualAccountRepository.js';

const MAX_LOCK_RETRIES = 2;

function repositoriesFor(db: Queryable): Repositories {
  return {
    merchantCustomers: new MerchantCustomerRepository(db),
    allocations: new AllocationRepository(db),
    virtualAccounts: new VirtualAccountRepository(db),
    merchants: new MerchantRepository(db),
  };
}

export class DatabaseUnitOfWork implements IUnitOfWork {
  readonly reader: Repositories;

  constructor(private readonly pool: Pool) {
    this.reader = repositoriesFor(pool);
  }

  async transaction<T>(work: (repositories: Repositories) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.runOnce(work);
      } catch (error) {
        // InnoDB picks a deadlock victim; rerunning the whole unit is the documented remedy.
        if (isRetryableLockError(error) && attempt < MAX_LOCK_RETRIES) continue;
        throw error;
      }
    }
  }

  private async runOnce<T>(work: (repositories: Repositories) => Promise<T>): Promise<T> {
    const connection = await this.pool.getConnection();
    try {
      // READ COMMITTED avoids gap locks on the idempotency lookup, so two requests racing on a
      // new key resolve as a duplicate-key error (handled by the service) instead of a deadlock.
      await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.beginTransaction();
      const result = await work(repositoriesFor(connection));
      await connection.commit();
      return result;
    } catch (error) {
      // If the rollback itself fails the connection is broken; the original error is the useful one.
      await connection.rollback().catch(() => undefined);
      throw error;
    } finally {
      connection.release();
    }
  }
}
