export const VirtualAccountStatus = {
  Issued: 'ISSUED',
  Funded: 'FUNDED',
  Settled: 'SETTLED',
  Closed: 'CLOSED',
} as const;
export type VirtualAccountStatus = (typeof VirtualAccountStatus)[keyof typeof VirtualAccountStatus];

/** A bank-confirmed virtual account. Only created after the partner bank confirms the number. */
export interface VirtualAccount {
  id: string;
  merchantId: number;
  customerId: string;
  accountNumber: string;
  bankCode: string;
  status: VirtualAccountStatus;
  createdAt: Date;
}
