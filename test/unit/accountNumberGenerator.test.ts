import { describe, expect, it } from 'vitest';
import {
  AccountNumberGenerator,
  type SerialSource,
} from '../../src/domain/accountNumberGenerator.js';
import { AccountNumberSpaceExhaustedError } from '../../src/domain/errors.js';
import { isValidNuban } from '../../src/domain/nuban.js';

const KEY = 'unit-test-permutation-key-0123456789abcdef';

function serialsFrom(start: number): SerialSource {
  let next = start;
  return { nextSerial: async () => next++ };
}

describe('AccountNumberGenerator', () => {
  it('produces distinct, 10-digit, NUBAN-valid numbers', async () => {
    const generator = new AccountNumberGenerator(serialsFrom(1), KEY);
    const numbers = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const accountNumber = await generator.next('000014');
      expect(accountNumber).toMatch(/^\d{10}$/);
      expect(isValidNuban('000014', accountNumber)).toBe(true);
      numbers.add(accountNumber);
    }
    expect(numbers.size).toBe(1000);
  });

  it('fails loudly once the 9-digit serial space is used up', async () => {
    const generator = new AccountNumberGenerator(serialsFrom(1_000_000_000), KEY);
    await expect(generator.next('000014')).rejects.toBeInstanceOf(AccountNumberSpaceExhaustedError);
  });
});
