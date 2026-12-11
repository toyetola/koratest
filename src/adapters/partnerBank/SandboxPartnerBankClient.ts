import type {
  ConfirmResult,
  PartnerBankClient,
  RegisterAccountRequest,
  RegisterResult,
} from './PartnerBankClient.js';

/** Customer ids that force a failure path, for manual testing in dev. */
export const SANDBOX_REJECT_CUSTOMER_PREFIX = 'sandbox_reject';
export const SANDBOX_UNAVAILABLE_CUSTOMER_PREFIX = 'sandbox_unavailable';

/**
 * In-memory stand-in for the partner bank, for local development and tests. Never used in
 * production (config refuses PARTNER_BANK_MODE=sandbox there).
 */
export class SandboxPartnerBankClient implements PartnerBankClient {
  private readonly registered = new Map<string, string>();

  async registerAccount(request: RegisterAccountRequest): Promise<RegisterResult> {
    if (request.customerReference.startsWith(SANDBOX_REJECT_CUSTOMER_PREFIX)) {
      return { outcome: 'rejected', reasonCode: 'SANDBOX_REJECTED' };
    }
    if (request.customerReference.startsWith(SANDBOX_UNAVAILABLE_CUSTOMER_PREFIX)) {
      return { outcome: 'unavailable', reason: 'SANDBOX_UNAVAILABLE' };
    }
    this.registered.set(request.accountNumber, `sbx_${request.reference}`);
    return { outcome: 'accepted' };
  }

  async confirmAccount(accountNumber: string): Promise<ConfirmResult> {
    const reference = this.registered.get(accountNumber);
    if (!reference) return { outcome: 'unavailable', reason: 'NOT_FOUND' };
    return { outcome: 'confirmed', partnerReference: reference };
  }
}
