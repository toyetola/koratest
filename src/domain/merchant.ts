export const MerchantStatus = {
  Active: 'ACTIVE',
  Suspended: 'SUSPENDED',
} as const;
export type MerchantStatus = (typeof MerchantStatus)[keyof typeof MerchantStatus];

export interface AuthenticatedMerchant {
  id: number;
  publicId: string;
}

/** What may be shown about a key: never the key or its hash. */
export interface ApiKeySummary {
  id: number;
  prefix: string;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  revocationReason: string | null;
}

export interface MerchantCustomer {
  id: number;
  merchantId: number;
  externalCustomerId: string;
}
