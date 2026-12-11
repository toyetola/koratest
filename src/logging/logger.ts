import { pino, type Logger } from 'pino';
import { currentRequestContext } from './requestContext.js';

// Redaction is enforced here so a stray `logger.info({ req })` can never leak credentials or PII.
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["idempotency-key"]',
  'res.headers["set-cookie"]',
  'body',
  'req.body',
  'res.body',
  '*.apiKey',
  '*.password',
  '*.token',
  'apiKey',
  'customerId',
  '*.customerId',
  'externalCustomerId',
  '*.externalCustomerId',
];

export function createLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'virtual-accounts-api' },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    mixin() {
      const context = currentRequestContext();
      if (!context) return {};
      return { requestId: context.requestId, merchantId: context.merchantId };
    },
  });
}

export type { Logger };
