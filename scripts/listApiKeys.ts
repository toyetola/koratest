import { loadConfig } from '../src/config/index.js';
import { createPool } from '../src/db/pool.js';
import { createLogger } from '../src/logging/logger.js';
import { DatabaseUnitOfWork } from '../src/repositories/DatabaseUnitOfWork.js';
import { ApiKeyRevocationService } from '../src/services/auth/ApiKeyRevocationService.js';
import { systemClock } from '../src/services/clock.js';

const merchantPublicId = process.argv[2];
if (!merchantPublicId) {
  console.error('Usage: npm run merchant:list-keys -- <merchantPublicId>');
  process.exit(1);
}

function state(key: { revokedAt: Date | null; expiresAt: Date | null }, now: Date): string {
  if (key.revokedAt) return `revoked ${key.revokedAt.toISOString()}`;
  if (key.expiresAt && key.expiresAt <= now) return `expired ${key.expiresAt.toISOString()}`;
  if (key.expiresAt) return `active until ${key.expiresAt.toISOString()}`;
  return 'active';
}

const config = loadConfig();
const pool = createPool(config.database.url, 1);
try {
  const service = new ApiKeyRevocationService({
    unitOfWork: new DatabaseUnitOfWork(pool),
    clock: systemClock,
    logger: createLogger('warn'),
  });
  const now = systemClock.now();
  const keys = await service.listKeys(merchantPublicId);
  console.table(
    keys.map((key) => ({
      prefix: key.prefix,
      created: key.createdAt.toISOString(),
      state: state(key, now),
      reason: key.revocationReason ?? '',
    })),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
