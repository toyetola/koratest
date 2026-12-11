import type { Logger } from '../../logging/logger.js';
import type {
  ConfirmResult,
  PartnerBankClient,
  RegisterAccountRequest,
  RegisterResult,
} from './PartnerBankClient.js';

export interface HttpPartnerBankOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
}

const UNKNOWN_REASON = 'UNKNOWN';

/**
 * PLACEHOLDER CONTRACT: we do not have the partner bank's API spec yet. Assumed endpoints:
 *   POST /v1/virtual-accounts                              -> 201 created, 409 already exists
 *   GET  /v1/virtual-accounts/{accountNumber}/confirmation -> 200 { status, reference }
 * Replace the request/response mapping here once the real spec is available; nothing outside
 * this file depends on it.
 */
export class HttpPartnerBankClient implements PartnerBankClient {
  constructor(
    private readonly options: HttpPartnerBankOptions,
    private readonly logger: Logger,
  ) {}

  async registerAccount(request: RegisterAccountRequest): Promise<RegisterResult> {
    const response = await this.send('POST', '/v1/virtual-accounts', 'partner.register', {
      accountNumber: request.accountNumber,
      bankCode: request.bankCode,
      reference: request.reference,
      customerReference: request.customerReference,
    });
    if ('unavailable' in response) return { outcome: 'unavailable', reason: response.unavailable };

    // 409 means the bank already has this number from an earlier attempt of ours; confirm decides.
    if (response.status === 201 || response.status === 200 || response.status === 409) {
      return { outcome: 'accepted' };
    }
    if (response.status >= 500)
      return { outcome: 'unavailable', reason: `HTTP_${response.status}` };
    return { outcome: 'rejected', reasonCode: readErrorCode(response.body) };
  }

  async confirmAccount(accountNumber: string): Promise<ConfirmResult> {
    const path = `/v1/virtual-accounts/${encodeURIComponent(accountNumber)}/confirmation`;
    const response = await this.send('GET', path, 'partner.confirm');
    if ('unavailable' in response) return { outcome: 'unavailable', reason: response.unavailable };

    // 404 right after a register may be replication lag on their side, so it is not definitive.
    if (response.status === 404 || response.status >= 500) {
      return { outcome: 'unavailable', reason: `HTTP_${response.status}` };
    }
    if (response.status !== 200) {
      return { outcome: 'rejected', reasonCode: readErrorCode(response.body) };
    }
    const body = response.body as { status?: string; reference?: string } | null;
    if (body?.status === 'ACTIVE') {
      return { outcome: 'confirmed', partnerReference: body.reference ?? null };
    }
    if (body?.status === 'REJECTED') {
      return { outcome: 'rejected', reasonCode: readErrorCode(body) };
    }
    return { outcome: 'unavailable', reason: `STATUS_${body?.status ?? UNKNOWN_REASON}` };
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    event: string,
    payload?: unknown,
  ): Promise<{ status: number; body: unknown } | { unavailable: string }> {
    const startedAt = performance.now();
    try {
      const init: RequestInit = {
        method,
        headers: {
          authorization: `Bearer ${this.options.apiKey}`,
          'content-type': 'application/json',
        },
        signal: AbortSignal.timeout(this.options.timeoutMs),
      };
      if (payload !== undefined) init.body = JSON.stringify(payload);
      const response = await fetch(new URL(path, this.options.baseUrl), init);
      const body = await response.json().catch(() => null);
      this.logger.info({ event, status: response.status, durationMs: elapsed(startedAt) });
      return { status: response.status, body };
    } catch (error) {
      const reason =
        error instanceof Error && error.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK';
      this.logger.warn({ event, reason, durationMs: elapsed(startedAt), err: error });
      return { unavailable: reason };
    }
  }
}

function readErrorCode(body: unknown): string {
  if (body && typeof body === 'object' && 'code' in body && typeof body.code === 'string') {
    return body.code;
  }
  return UNKNOWN_REASON;
}

function elapsed(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}
