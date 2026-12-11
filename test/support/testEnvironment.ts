import path from 'node:path';
import { MySqlContainer, type StartedMySqlContainer } from '@testcontainers/mysql';
import { pino } from 'pino';
import { ulid } from 'ulid';
import type { PartnerBankClient } from '../../src/adapters/partnerBank/PartnerBankClient.js';
import type { AppConfig } from '../../src/config/index.js';
import { buildApp, type DatabasePools } from '../../src/container.js';
import { migrate } from '../../src/db/migrator.js';
import { createPool, type Pool } from '../../src/db/pool.js';
import { MerchantRepository } from '../../src/repositories/MerchantRepository.js';
import { generateApiKey } from '../../src/services/auth/ApiKeyAuthenticator.js';

export const TEST_BANK_CODE = '000014';

export interface TestEnvironment {
  container: StartedMySqlContainer;
  pool: Pool;
  pools: DatabasePools;
  databaseUrl: string;
  config: AppConfig;
  stop(): Promise<void>;
}

export async function startTestEnvironment(): Promise<TestEnvironment> {
  const container = await new MySqlContainer('mysql:8.4').start();
  const databaseUrl = `mysql://root:${container.getRootPassword()}@${container.getHost()}:${container.getPort()}/${container.getDatabase()}?allowPublicKeyRetrieval=true`;
  await migrate(databaseUrl, path.resolve(import.meta.dirname, '../../migrations'));
  const pool = createPool(databaseUrl, 20);
  const pools: DatabasePools = { main: pool, sequence: createPool(databaseUrl, 2) };
  const config: AppConfig = {
    env: 'test',
    port: 0,
    logLevel: 'silent',
    database: { url: databaseUrl, poolSize: 20, sequencePoolSize: 2 },
    accountNumber: {
      bankCode: TEST_BANK_CODE,
      permutationKey: 'integration-test-permutation-key-0123456789',
      maxCollisionRetries: 3,
    },
    partnerBank: {
      mode: 'sandbox',
      baseUrl: 'http://unused.invalid',
      apiKey: 'x',
      timeoutMs: 1000,
    },
    apiKeys: { rotationGraceHours: 24 },
    // High by default so general tests can issue many accounts per customer; limit tests lower it.
    provisioning: { leaseSeconds: 30, maxUnusedAccountsPerCustomer: 1000 },
    pagination: { defaultLimit: 20, maxLimit: 100 },
    rateLimit: { windowMs: 60_000, maxRequests: 100_000 },
  };
  return {
    container,
    pool,
    pools,
    databaseUrl,
    config,
    async stop() {
      await Promise.all([pool.end(), pools.sequence.end()]);
      await container.stop();
    },
  };
}

export function appFor(
  env: TestEnvironment,
  partnerBank?: PartnerBankClient,
  config: AppConfig = env.config,
) {
  return buildApp(config, pino({ level: 'silent' }), env.pools, partnerBank ? { partnerBank } : {});
}

export async function createMerchantWithKey(pool: Pool, name = 'Test Merchant') {
  const merchants = new MerchantRepository(pool);
  const merchant = await merchants.create(ulid(), name);
  const { apiKey, keyHash, keyPrefix } = generateApiKey();
  await merchants.addApiKey(merchant.id, keyHash, keyPrefix);
  return { merchant, apiKey };
}
