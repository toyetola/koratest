import { loadConfig } from '../src/config/index.js';
import { createPool } from '../src/db/pool.js';
import { createLogger } from '../src/logging/logger.js';
import { DatabaseUnitOfWork } from '../src/repositories/DatabaseUnitOfWork.js';
import { ApiKeyRevocationService } from '../src/services/auth/ApiKeyRevocationService.js';
import { systemClock } from '../src/services/clock.js';

const REASON_FLAG = '--reason';
const MAX_REASON_LENGTH = 255;
const args = process.argv.slice(2);
const reasonIndex = args.indexOf(REASON_FLAG);
const reason = reasonIndex >= 0 ? (args[reasonIndex + 1] ?? null) : null;
const positional = args.filter((_, i) => i !== reasonIndex && i !== reasonIndex + 1);
const [merchantPublicId, keyPrefix] = reasonIndex >= 0 ? positional : args;

if (!merchantPublicId || !keyPrefix || (reasonIndex >= 0 && !reason)) {
  console.error(
    `Usage: npm run merchant:revoke-key -- <merchantPublicId> <keyPrefix> [${REASON_FLAG} "why"]`,
  );
  process.exit(1);
}
if (reason && reason.length > MAX_REASON_LENGTH) {
  console.error(`Reason must be at most ${MAX_REASON_LENGTH} characters`);
  process.exit(1);
}

const config = loadConfig();
const pool = createPool(config.database.url, 1);
try {
  const service = new ApiKeyRevocationService({
    unitOfWork: new DatabaseUnitOfWork(pool),
    clock: systemClock,
    logger: createLogger('warn'),
  });
  const { revoked, remainingUsableKeys } = await service.revoke(
    merchantPublicId,
    keyPrefix,
    reason,
  );
  console.log(`Revoked key ${revoked.prefix}… at ${revoked.revokedAt?.toISOString()}`);
  console.log(`Keys still working for this merchant: ${remainingUsableKeys}`);
  if (remainingUsableKeys === 0) {
    console.log('Warning: this merchant can no longer call the API until a new key is issued.');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
