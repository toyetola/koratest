import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/index.js';

const VALID_ENV = {
  DATABASE_URL: 'mysql://u:p@localhost:3306/db',
  PARTNER_BANK_CODE: '000014',
  ACCOUNT_NUMBER_PERMUTATION_KEY: 'x'.repeat(32),
  PARTNER_BANK_MODE: 'http',
  PARTNER_BANK_BASE_URL: 'https://bank.example.com',
  PARTNER_BANK_API_KEY: 'secret',
};

describe('loadConfig', () => {
  it('builds a typed config with defaults', () => {
    const config = loadConfig(VALID_ENV);
    expect(config.accountNumber.bankCode).toBe('000014');
    expect(config.database.poolSize).toBe(10);
    expect(config.provisioning.leaseSeconds).toBe(30);
  });

  it('lists every problem at once', () => {
    const error = (() => {
      try {
        loadConfig({
          ...VALID_ENV,
          PARTNER_BANK_CODE: '14',
          ACCOUNT_NUMBER_PERMUTATION_KEY: 'short',
        });
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).problems).toHaveLength(2);
  });

  it('refuses the sandbox bank in production', () => {
    expect(() =>
      loadConfig({ ...VALID_ENV, NODE_ENV: 'production', PARTNER_BANK_MODE: 'sandbox' }),
    ).toThrow(/sandbox is not allowed in production/);
  });
});
