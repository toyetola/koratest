import { describe, expect, it } from 'vitest';
import { FeistelPermutation } from '../../src/domain/feistelPermutation.js';

const KEY = 'unit-test-permutation-key-0123456789abcdef';

function assertBijection(domainSize: number) {
  const permutation = new FeistelPermutation(KEY, domainSize);
  const seen = new Set<number>();
  for (let value = 0; value < domainSize; value++) {
    const output = permutation.permute(value);
    expect(output).toBeGreaterThanOrEqual(0);
    expect(output).toBeLessThan(domainSize);
    seen.add(output);
  }
  expect(seen.size).toBe(domainSize);
}

describe('FeistelPermutation', () => {
  it('is a bijection over a domain that is not a power of two (exhaustive)', () => {
    assertBijection(10_000);
    assertBijection(99_991);
  });

  it('never collides and stays in range over a large sample of the real 10^9 domain', () => {
    const permutation = new FeistelPermutation(KEY, 1_000_000_000);
    const seen = new Set<number>();
    const sampleSize = 200_000;
    for (let serial = 0; serial < sampleSize; serial++) {
      const output = permutation.permute(serial);
      expect(output).toBeLessThan(1_000_000_000);
      seen.add(output);
    }
    expect(seen.size).toBe(sampleSize);
  });

  it('is deterministic for a key and different across keys', () => {
    const a = new FeistelPermutation(KEY, 1_000_000_000);
    const b = new FeistelPermutation(KEY, 1_000_000_000);
    const c = new FeistelPermutation(`${KEY}-other`, 1_000_000_000);
    expect(a.permute(42)).toBe(b.permute(42));
    expect([1, 2, 3].map((n) => a.permute(n))).not.toEqual([1, 2, 3].map((n) => c.permute(n)));
  });

  it('does not map consecutive serials to consecutive numbers', () => {
    const permutation = new FeistelPermutation(KEY, 1_000_000_000);
    const outputs = [1, 2, 3, 4, 5].map((n) => permutation.permute(n));
    const consecutive = outputs.slice(1).filter((value, i) => value === outputs[i]! + 1);
    expect(consecutive).toHaveLength(0);
  });

  it('rejects values outside the domain', () => {
    const permutation = new FeistelPermutation(KEY, 1000);
    expect(() => permutation.permute(1000)).toThrow(RangeError);
    expect(() => permutation.permute(-1)).toThrow(RangeError);
  });
});
