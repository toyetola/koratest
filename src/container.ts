import { ulid } from 'ulid';
import { HttpPartnerBankClient } from './adapters/partnerBank/HttpPartnerBankClient.js';
import type { PartnerBankClient } from './adapters/partnerBank/PartnerBankClient.js';
import { SandboxPartnerBankClient } from './adapters/partnerBank/SandboxPartnerBankClient.js';
import type { AppConfig } from './config/index.js';
import type { Pool } from './db/pool.js';
import { AccountNumberGenerator } from './domain/accountNumberGenerator.js';
import { createApp } from './http/app.js';
import type { Logger } from './logging/logger.js';
import { MerchantRepository } from './repositories/MerchantRepository.js';
import { SequenceSerialSource } from './repositories/SequenceSerialSource.js';
import { DatabaseUnitOfWork } from './repositories/DatabaseUnitOfWork.js';
import { ApiKeyAuthenticator } from './services/auth/ApiKeyAuthenticator.js';
import { systemClock } from './services/clock.js';
import { VirtualAccountService } from './services/VirtualAccountService.js';

export const VIRTUAL_ACCOUNT_SEQUENCE = 'virtual_account_serial';

export interface DatabasePools {
  main: Pool;
  /** Separate from `main` so drawing a serial never waits on a connection held by a transaction. */
  sequence: Pool;
}

export interface ContainerOverrides {
  partnerBank?: PartnerBankClient;
}

/** Composition root: the only place that knows which implementation backs each interface. */
export function buildApp(
  config: AppConfig,
  logger: Logger,
  pools: DatabasePools,
  overrides: ContainerOverrides = {},
) {
  const partnerBank = overrides.partnerBank ?? createPartnerBank(config, logger);
  const service = new VirtualAccountService({
    unitOfWork: new DatabaseUnitOfWork(pools.main),
    accountNumbers: new AccountNumberGenerator(
      new SequenceSerialSource(pools.sequence, VIRTUAL_ACCOUNT_SEQUENCE),
      config.accountNumber.permutationKey,
    ),
    partnerBank,
    clock: systemClock,
    newId: ulid,
    logger,
    bankCode: config.accountNumber.bankCode,
    leaseSeconds: config.provisioning.leaseSeconds,
    maxCollisionRetries: config.accountNumber.maxCollisionRetries,
    maxUnusedAccountsPerCustomer: config.provisioning.maxUnusedAccountsPerCustomer,
  });

  return createApp({
    logger,
    authenticator: new ApiKeyAuthenticator(new MerchantRepository(pools.main), systemClock),
    virtualAccountService: service,
    rateLimit: config.rateLimit,
    pagination: config.pagination,
    healthCheck: async () => {
      await pools.main.query('SELECT 1');
    },
  });
}

function createPartnerBank(config: AppConfig, logger: Logger): PartnerBankClient {
  if (config.partnerBank.mode === 'sandbox') return new SandboxPartnerBankClient();
  return new HttpPartnerBankClient(config.partnerBank, logger);
}
