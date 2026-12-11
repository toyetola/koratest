export interface RegisterAccountRequest {
  accountNumber: string;
  bankCode: string;
  /** Our allocation id; lets the bank deduplicate repeated registrations. */
  reference: string;
  /** The merchant's own customer id, as given to us. */
  customerReference: string;
}

/**
 * Expected outcomes are values, not exceptions:
 * - `accepted` / `confirmed`: the bank has the account.
 * - `rejected`: a definitive no. The number is burned and the request fails.
 * - `unavailable`: we do not know (timeout, 5xx, network). Safe to retry with the same number.
 */
export type RegisterResult =
  | { outcome: 'accepted' }
  | { outcome: 'rejected'; reasonCode: string }
  | { outcome: 'unavailable'; reason: string };

export type ConfirmResult =
  | { outcome: 'confirmed'; partnerReference: string | null }
  | { outcome: 'rejected'; reasonCode: string }
  | { outcome: 'unavailable'; reason: string };

export interface PartnerBankClient {
  /** Must be safe to call again for the same account number (resume after a crash or timeout). */
  registerAccount(request: RegisterAccountRequest): Promise<RegisterResult>;
  confirmAccount(accountNumber: string): Promise<ConfirmResult>;
}
