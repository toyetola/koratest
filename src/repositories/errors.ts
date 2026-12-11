/** Unique-constraint violations the service reacts to. Raised by repositories. */
export class DuplicateIdempotencyKeyError extends Error {
  constructor() {
    super('Duplicate (merchant_id, idempotency_key)');
    this.name = 'DuplicateIdempotencyKeyError';
  }
}

export class DuplicateAccountNumberError extends Error {
  constructor() {
    super('Duplicate account_number');
    this.name = 'DuplicateAccountNumberError';
  }
}
