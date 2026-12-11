/**
 * Errors carry a stable machine-readable `code`; the HTTP layer maps codes to status codes,
 * so the domain stays transport-agnostic.
 */
export abstract class DomainError extends Error {
  abstract readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    if (details) this.details = details;
  }
}

export class ValidationError extends DomainError {
  readonly code = 'VALIDATION_ERROR';
}

export class UnauthenticatedError extends DomainError {
  readonly code = 'UNAUTHENTICATED';
  constructor() {
    super('Missing or invalid credentials');
  }
}

export class VirtualAccountNotFoundError extends DomainError {
  readonly code = 'VIRTUAL_ACCOUNT_NOT_FOUND';
  constructor() {
    super('Virtual account not found');
  }
}

export class MerchantNotFoundError extends DomainError {
  readonly code = 'MERCHANT_NOT_FOUND';
  constructor() {
    super('Merchant not found');
  }
}

export class UnusedAccountLimitReachedError extends DomainError {
  readonly code = 'UNUSED_ACCOUNT_LIMIT_REACHED';
  constructor(limit: number) {
    super(`This customer already has the maximum number of unused virtual accounts (${limit})`, {
      limit,
    });
  }
}

export class ApiKeyNotFoundError extends DomainError {
  readonly code = 'API_KEY_NOT_FOUND';
  constructor() {
    super('No unrevoked API key with that prefix for this merchant');
  }
}

export class AmbiguousApiKeyPrefixError extends DomainError {
  readonly code = 'API_KEY_PREFIX_AMBIGUOUS';
  constructor(matches: number) {
    super('More than one unrevoked API key has that prefix; nothing was revoked', { matches });
  }
}

export class IdempotencyKeyReusedError extends DomainError {
  readonly code = 'IDEMPOTENCY_KEY_REUSED';
  constructor() {
    super('Idempotency-Key was already used with a different request body');
  }
}

export class ProvisioningInProgressError extends DomainError {
  readonly code = 'REQUEST_IN_PROGRESS';
  constructor() {
    super('A request with this Idempotency-Key is still being processed; retry shortly');
  }
}

export class PartnerRejectedError extends DomainError {
  readonly code = 'PARTNER_REJECTED';
  constructor(readonly failureCode: string) {
    super('The partner bank rejected the virtual account', { failureCode });
  }
}

export class PartnerUnavailableError extends DomainError {
  readonly code = 'PARTNER_UNAVAILABLE';
  constructor() {
    super(
      'The partner bank could not confirm the account yet; retry with the same Idempotency-Key',
    );
  }
}

export class AccountNumberSpaceExhaustedError extends DomainError {
  readonly code = 'ACCOUNT_NUMBER_SPACE_EXHAUSTED';
  constructor() {
    super('No account numbers left in the 9-digit serial space');
  }
}

export class AccountNumberCollisionError extends DomainError {
  readonly code = 'ACCOUNT_NUMBER_COLLISION';
  constructor(attempts: number) {
    super('Could not draw a unique account number', { attempts });
  }
}
