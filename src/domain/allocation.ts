export const AllocationStatus = {
  Pending: 'PENDING',
  Confirmed: 'CONFIRMED',
  Failed: 'FAILED',
} as const;
export type AllocationStatus = (typeof AllocationStatus)[keyof typeof AllocationStatus];

export interface AllocationProps {
  id: number;
  publicId: string;
  merchantId: number;
  merchantCustomerId: number;
  accountNumber: string;
  bankCode: string;
  status: AllocationStatus;
  idempotencyKey: string;
  requestFingerprint: string;
  failureCode: string | null;
  leaseExpiresAt: Date;
  attempts: number;
}

/**
 * An account number drawn for one merchant request. Every number ever drawn has exactly one
 * allocation, so a number that failed bank registration is burned rather than reused.
 */
export class Allocation {
  constructor(readonly props: Readonly<AllocationProps>) {}

  get id(): number {
    return this.props.id;
  }
  get status(): AllocationStatus {
    return this.props.status;
  }
  get accountNumber(): string {
    return this.props.accountNumber;
  }

  matchesRequest(fingerprint: string): boolean {
    return this.props.requestFingerprint === fingerprint;
  }

  isLeaseActive(now: Date): boolean {
    return this.props.leaseExpiresAt.getTime() > now.getTime();
  }
}
