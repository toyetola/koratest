import { z } from 'zod';

const MIN_PERMUTATION_KEY_LENGTH = 32;
const DEFAULT_ROTATION_GRACE_HOURS = 24;
const MAX_ROTATION_GRACE_HOURS = 168;
const DEFAULT_MAX_UNUSED_ACCOUNTS_PER_CUSTOMER = 1;
const DEFAULT_PAGE_SIZE = 20;
const DEFAULT_MAX_PAGE_SIZE = 100;

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z.string().startsWith('mysql://'),
    DATABASE_POOL_SIZE: z.coerce.number().int().positive().default(10),
    DATABASE_SEQUENCE_POOL_SIZE: z.coerce.number().int().positive().default(2),

    PARTNER_BANK_CODE: z.string().regex(/^(\d{3}|\d{6})$/, 'must be a 3- or 6-digit CBN bank code'),
    ACCOUNT_NUMBER_PERMUTATION_KEY: z.string().min(MIN_PERMUTATION_KEY_LENGTH),
    ACCOUNT_NUMBER_MAX_COLLISION_RETRIES: z.coerce.number().int().min(0).max(10).default(3),

    PARTNER_BANK_MODE: z.enum(['http', 'sandbox']),
    PARTNER_BANK_BASE_URL: z.url(),
    PARTNER_BANK_API_KEY: z.string().min(1),
    PARTNER_BANK_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),

    API_KEY_ROTATION_GRACE_HOURS: z.coerce
      .number()
      .int()
      .min(0)
      .max(MAX_ROTATION_GRACE_HOURS)
      .default(DEFAULT_ROTATION_GRACE_HOURS),

    MAX_UNUSED_VIRTUAL_ACCOUNTS_PER_CUSTOMER: z.coerce
      .number()
      .int()
      .min(1)
      .default(DEFAULT_MAX_UNUSED_ACCOUNTS_PER_CUSTOMER),

    PROVISIONING_LEASE_SECONDS: z.coerce.number().int().positive().default(30),

    PAGINATION_DEFAULT_LIMIT: z.coerce.number().int().positive().default(DEFAULT_PAGE_SIZE),
    PAGINATION_MAX_LIMIT: z.coerce.number().int().positive().default(DEFAULT_MAX_PAGE_SIZE),

    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(120),
  })
  .refine((env) => env.PAGINATION_DEFAULT_LIMIT <= env.PAGINATION_MAX_LIMIT, {
    message: 'PAGINATION_DEFAULT_LIMIT must not exceed PAGINATION_MAX_LIMIT',
    path: ['PAGINATION_DEFAULT_LIMIT'],
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.PARTNER_BANK_MODE === 'sandbox'), {
    message: 'PARTNER_BANK_MODE=sandbox is not allowed in production',
    path: ['PARTNER_BANK_MODE'],
  });

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  port: number;
  logLevel: string;
  database: { url: string; poolSize: number; sequencePoolSize: number };
  accountNumber: { bankCode: string; permutationKey: string; maxCollisionRetries: number };
  partnerBank: { mode: 'http' | 'sandbox'; baseUrl: string; apiKey: string; timeoutMs: number };
  apiKeys: { rotationGraceHours: number };
  provisioning: { leaseSeconds: number; maxUnusedAccountsPerCustomer: number };
  pagination: { defaultLimit: number; maxLimit: number };
  rateLimit: { windowMs: number; maxRequests: number };
}

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`Invalid configuration:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  const env = parsed.data;
  return {
    env: env.NODE_ENV,
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    database: {
      url: env.DATABASE_URL,
      poolSize: env.DATABASE_POOL_SIZE,
      sequencePoolSize: env.DATABASE_SEQUENCE_POOL_SIZE,
    },
    accountNumber: {
      bankCode: env.PARTNER_BANK_CODE,
      permutationKey: env.ACCOUNT_NUMBER_PERMUTATION_KEY,
      maxCollisionRetries: env.ACCOUNT_NUMBER_MAX_COLLISION_RETRIES,
    },
    partnerBank: {
      mode: env.PARTNER_BANK_MODE,
      baseUrl: env.PARTNER_BANK_BASE_URL,
      apiKey: env.PARTNER_BANK_API_KEY,
      timeoutMs: env.PARTNER_BANK_TIMEOUT_MS,
    },
    apiKeys: { rotationGraceHours: env.API_KEY_ROTATION_GRACE_HOURS },
    provisioning: {
      leaseSeconds: env.PROVISIONING_LEASE_SECONDS,
      maxUnusedAccountsPerCustomer: env.MAX_UNUSED_VIRTUAL_ACCOUNTS_PER_CUSTOMER,
    },
    pagination: { defaultLimit: env.PAGINATION_DEFAULT_LIMIT, maxLimit: env.PAGINATION_MAX_LIMIT },
    rateLimit: { windowMs: env.RATE_LIMIT_WINDOW_MS, maxRequests: env.RATE_LIMIT_MAX_REQUESTS },
  };
}
