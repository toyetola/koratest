import { createHmac } from 'node:crypto';

const DEFAULT_ROUNDS = 8;
const MAX_HALF_BITS = 16;

/**
 * Keyed bijection on [0, domainSize): a balanced Feistel network over the smallest even number of
 * bits that covers the domain, with cycle-walking to stay inside it. Because it is a bijection,
 * distinct serials always map to distinct outputs, so uniqueness comes from the sequence while
 * the published numbers stay non-sequential and non-enumerable.
 *
 * The key must never change for a live deployment: a different key is a different permutation,
 * and new outputs could then collide with numbers issued under the old key.
 */
export class FeistelPermutation {
  private readonly halfBits: number;
  private readonly halfMask: number;

  constructor(
    private readonly key: string,
    private readonly domainSize: number,
    private readonly rounds: number = DEFAULT_ROUNDS,
  ) {
    if (!Number.isSafeInteger(domainSize) || domainSize < 2) {
      throw new RangeError('domainSize must be a safe integer >= 2');
    }
    const bits = Math.ceil(Math.log2(domainSize));
    this.halfBits = Math.ceil(bits / 2);
    // Halves are combined with 32-bit bitwise ops, so each half must fit comfortably in an int32.
    if (this.halfBits > MAX_HALF_BITS) throw new RangeError('domainSize too large');
    this.halfMask = 2 ** this.halfBits - 1;
  }

  permute(value: number): number {
    this.assertInDomain(value);
    let output = this.encrypt(value);
    // Cycle-walking: re-encrypt until we land back inside the domain. Terminates because the
    // cycle containing `value` must contain a domain element (value itself).
    while (output >= this.domainSize) output = this.encrypt(output);
    return output;
  }

  private encrypt(value: number): number {
    let left = Math.floor(value / 2 ** this.halfBits);
    let right = value & this.halfMask;
    for (let round = 0; round < this.rounds; round++) {
      const next = (left ^ this.roundFunction(round, right)) & this.halfMask;
      left = right;
      right = next;
    }
    return left * 2 ** this.halfBits + right;
  }

  private roundFunction(round: number, half: number): number {
    const input = Buffer.alloc(8);
    input.writeUInt32BE(round, 0);
    input.writeUInt32BE(half, 4);
    return createHmac('sha256', this.key).update(input).digest().readUInt32BE(0) & this.halfMask;
  }

  private assertInDomain(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value >= this.domainSize) {
      throw new RangeError(`value must be an integer in [0, ${this.domainSize})`);
    }
  }
}
