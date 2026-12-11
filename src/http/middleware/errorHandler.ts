import type { ErrorRequestHandler } from 'express';
import { DomainError } from '../../domain/errors.js';
import type { Logger } from '../../logging/logger.js';
import { currentRequestContext } from '../../logging/requestContext.js';

const STATUS_BY_CODE: Record<string, number> = {
  VALIDATION_ERROR: 400,
  INVALID_CURSOR: 400,
  UNAUTHENTICATED: 401,
  VIRTUAL_ACCOUNT_NOT_FOUND: 404,
  REQUEST_IN_PROGRESS: 409,
  UNUSED_ACCOUNT_LIMIT_REACHED: 409,
  IDEMPOTENCY_KEY_REUSED: 422,
  PARTNER_REJECTED: 502,
  PARTNER_UNAVAILABLE: 503,
  ACCOUNT_NUMBER_SPACE_EXHAUSTED: 503,
  ACCOUNT_NUMBER_COLLISION: 503,
};
const INTERNAL_ERROR_STATUS = 500;
const RETRY_AFTER_SECONDS: Record<string, number> = {
  REQUEST_IN_PROGRESS: 2,
  PARTNER_UNAVAILABLE: 5,
};

interface HttpErrorLike {
  status?: number;
  type?: string;
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, _req, res, _next) => {
    const requestId = currentRequestContext()?.requestId;

    if (error instanceof DomainError) {
      const status = STATUS_BY_CODE[error.code] ?? INTERNAL_ERROR_STATUS;
      const retryAfter = RETRY_AFTER_SECONDS[error.code];
      if (retryAfter) res.setHeader('Retry-After', String(retryAfter));
      if (status >= INTERNAL_ERROR_STATUS)
        logger.error({ event: 'request.failed', code: error.code });
      res.status(status).json({
        error: { code: error.code, message: error.message, details: error.details, requestId },
      });
      return;
    }

    // body-parser errors (malformed JSON, payload too large) carry a 4xx status.
    const httpError = error as HttpErrorLike;
    if (httpError?.status && httpError.status >= 400 && httpError.status < INTERNAL_ERROR_STATUS) {
      res.status(httpError.status).json({
        error: { code: 'BAD_REQUEST', message: 'Malformed request', requestId },
      });
      return;
    }

    logger.error({ event: 'request.unhandled_error', err: error });
    res.status(INTERNAL_ERROR_STATUS).json({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong', requestId },
    });
  };
}
