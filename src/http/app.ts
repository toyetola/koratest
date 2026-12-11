import express, { type Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from '../logging/logger.js';
import { currentRequestContext } from '../logging/requestContext.js';
import type { Authenticator } from '../services/auth/ApiKeyAuthenticator.js';
import type { VirtualAccountService } from '../services/VirtualAccountService.js';
import { authenticate } from './middleware/authenticate.js';
import { errorHandler } from './middleware/errorHandler.js';
import { requestContext } from './middleware/requestContext.js';
import { type PaginationSettings, virtualAccountsRouter } from './routes/virtualAccounts.js';

export interface AppDeps {
  logger: Logger;
  authenticator: Authenticator;
  virtualAccountService: VirtualAccountService;
  rateLimit: { windowMs: number; maxRequests: number };
  pagination: PaginationSettings;
  healthCheck: () => Promise<void>;
}

const JSON_BODY_LIMIT = '10kb';

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(helmet());
  // Body parsing runs before the request context is opened, because stream callbacks can drop the
  // AsyncLocalStorage context.
  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(requestContext);
  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: () => currentRequestContext()?.requestId ?? 'unknown',
      // Only method, path and status: headers and bodies may contain credentials or PII.
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  app.get('/health', async (_req, res) => {
    await deps.healthCheck();
    res.json({ status: 'ok' });
  });

  app.use(
    '/api/v1/virtual-accounts',
    rateLimit({
      windowMs: deps.rateLimit.windowMs,
      limit: deps.rateLimit.maxRequests,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
    }),
    authenticate(deps.authenticator),
    virtualAccountsRouter(deps.virtualAccountService, deps.pagination),
  );

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });
  app.use(errorHandler(deps.logger));
  return app;
}
