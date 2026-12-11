import type { RequestHandler } from 'express';
import type { AuthenticatedMerchant } from '../../domain/merchant.js';
import { UnauthenticatedError } from '../../domain/errors.js';
import { currentRequestContext } from '../../logging/requestContext.js';
import type { Authenticator } from '../../services/auth/ApiKeyAuthenticator.js';

declare module 'express-serve-static-core' {
  interface Locals {
    merchant?: AuthenticatedMerchant;
  }
}

export function authenticate(authenticator: Authenticator): RequestHandler {
  return async (req, res, next) => {
    const merchant = await authenticator.authenticate(req.header('authorization'));
    if (!merchant) throw new UnauthenticatedError();
    res.locals.merchant = merchant;
    const context = currentRequestContext();
    if (context) context.merchantId = merchant.publicId;
    next();
  };
}
