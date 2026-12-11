import { describe, expect, it } from 'vitest';
import { buildNuban, isValidNuban, nubanCheckDigit } from '../../src/domain/nuban.js';

describe('NUBAN', () => {
  it('matches the CBN worked example (bank 011, serial 000001457 -> 0000014579)', () => {
    expect(buildNuban('011', 1457)).toBe('0000014579');
  });

  it('treats a 3-digit code as the same bank as its "000"-padded 6-digit form', () => {
    expect(nubanCheckDigit('011', '000001457')).toBe(nubanCheckDigit('000011', '000001457'));
  });

  it('produces a check digit that depends on the bank code', () => {
    const serial = 123456789;
    // 000014 weighs to 31 and 000011 to 10, so their check digits differ for the same serial.
    expect(buildNuban('000014', serial)).not.toBe(buildNuban('000011', serial));
  });

  it('validates its own output and rejects every single-digit change', () => {
    const bankCode = '000014';
    const accountNumber = buildNuban(bankCode, 987654321);
    expect(isValidNuban(bankCode, accountNumber)).toBe(true);

    for (let position = 0; position < accountNumber.length; position++) {
      for (let digit = 0; digit <= 9; digit++) {
        if (String(digit) === accountNumber[position]) continue;
        const mutated =
          accountNumber.slice(0, position) + String(digit) + accountNumber.slice(position + 1);
        expect(isValidNuban(bankCode, mutated)).toBe(false);
      }
    }
  });

  it('rejects serials outside the 9-digit space and malformed bank codes', () => {
    expect(() => buildNuban('000014', 1_000_000_000)).toThrow(RangeError);
    expect(() => buildNuban('000014', -1)).toThrow(RangeError);
    expect(() => buildNuban('14', 1)).toThrow(RangeError);
  });
});
