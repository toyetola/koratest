import { buildApp } from './container.js';
import { loadConfig } from './config/index.js';
import { createPool } from './db/pool.js';
import { createLogger } from './logging/logger.js';

const SHUTDOWN_GRACE_MS = 10_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const pools = {
    main: createPool(config.database.url, config.database.poolSize),
    sequence: createPool(config.database.url, config.database.sequencePoolSize),
  };
  await pools.main.query('SELECT 1');

  const app = buildApp(config, logger, pools);
  const server = app.listen(config.port, () => {
    logger.info({
      event: 'server.started',
      port: config.port,
      partnerBankMode: config.partnerBank.mode,
    });
  });

  const shutdown = (signal: string) => {
    logger.info({ event: 'server.stopping', signal });
    setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS).unref();
    server.close(async () => {
      await Promise.all([pools.main.end(), pools.sequence.end()]);
      logger.info({ event: 'server.stopped' });
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  // The logger may not exist yet (e.g. invalid config), so write the reason to stderr directly.
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
