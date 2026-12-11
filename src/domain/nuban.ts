/**
 * CBN NUBAN (revised): 9-digit serial + 1 check digit, where the check digit is computed over
 * the 6-digit bank code followed by the serial. Legacy 3-digit codes are left-padded with "000".
 */
export const NUBAN_SERIAL_LENGTH = 9;
export const NUBAN_LENGTH = NUBAN_SERIAL_LENGTH + 1;
export const NUBAN_SERIAL_SPACE = 10 ** NUBAN_SERIAL_LENGTH;

const BANK_CODE_LENGTH = 6;
const WEIGHTS = [3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3] as const;
const MODULUS = 10;

function normalizeBankCode(bankCode: string): string {
  if (!/^(\d{3}|\d{6})$/.test(bankCode)) {
    throw new RangeError('Bank code must be 3 or 6 digits');
  }
  return bankCode.padStart(BANK_CODE_LENGTH, '0');
}

function formatSerial(serial: number): string {
  if (!Number.isInteger(serial) || serial < 0 || serial >= NUBAN_SERIAL_SPACE) {
    throw new RangeError(`Serial must be an integer in [0, ${NUBAN_SERIAL_SPACE})`);
  }
  return serial.toString().padStart(NUBAN_SERIAL_LENGTH, '0');
}

export function nubanCheckDigit(bankCode: string, serialDigits: string): number {
  const digits = normalizeBankCode(bankCode) + serialDigits;
  const sum = WEIGHTS.reduce((acc, weight, index) => acc + weight * Number(digits[index]), 0);
  return (MODULUS - (sum % MODULUS)) % MODULUS;
}

export function buildNuban(bankCode: string, serial: number): string {
  const serialDigits = formatSerial(serial);
  return serialDigits + nubanCheckDigit(bankCode, serialDigits).toString();
}

export function isValidNuban(bankCode: string, accountNumber: string): boolean {
  if (!/^\d{10}$/.test(accountNumber)) return false;
  const serialDigits = accountNumber.slice(0, NUBAN_SERIAL_LENGTH);
  return nubanCheckDigit(bankCode, serialDigits) === Number(accountNumber[NUBAN_SERIAL_LENGTH]);
}
