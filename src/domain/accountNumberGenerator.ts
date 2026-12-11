import { AccountNumberSpaceExhaustedError } from './errors.js';
import { FeistelPermutation } from './feistelPermutation.js';
import { buildNuban, NUBAN_SERIAL_SPACE } from './nuban.js';

/** Hands out each serial at most once, ever. Implemented by a database sequence. */
export interface SerialSource {
  nextSerial(): Promise<number>;
}

export interface AccountNumberSource {
  next(bankCode: string): Promise<string>;
}

export class AccountNumberGenerator implements AccountNumberSource {
  private readonly permutation: FeistelPermutation;

  constructor(
    private readonly serials: SerialSource,
    permutationKey: string,
  ) {
    this.permutation = new FeistelPermutation(permutationKey, NUBAN_SERIAL_SPACE);
  }

  async next(bankCode: string): Promise<string> {
    const serial = await this.serials.nextSerial();
    if (serial >= NUBAN_SERIAL_SPACE) throw new AccountNumberSpaceExhaustedError();
    return buildNuban(bankCode, this.permutation.permute(serial));
  }
}
