import { loadConfig } from '../src/config/index.js';
import { createPool } from '../src/db/pool.js';
import { createLogger } from '../src/logging/logger.js';
import { DatabaseUnitOfWork } from '../src/repositories/DatabaseUnitOfWork.js';
import { ApiKeyRotationService } from '../src/services/auth/ApiKeyRotationService.js';
import { systemClock } from '../src/services/clock.js';

const IMMEDIATE_FLAG = '--immediate';
const args = process.argv.slice(2);
const merchantPublicId = args.find((arg) => !arg.startsWith('--'));
if (!merchantPublicId) {
  console.error(`Usage: npm run merchant:rotate-key -- <merchantPublicId> [${IMMEDIATE_FLAG}]`);
  process.exit(1);
}

const config = loadConfig();
const pool = createPool(config.database.url, 1);
try {
  const service = new ApiKeyRotationService({
    unitOfWork: new DatabaseUnitOfWork(pool),
    clock: systemClock,
    logger: createLogger('warn'),
    graceHours: config.apiKeys.rotationGraceHours,
  });
  const result = await service.rotate(merchantPublicId, {
    immediate: args.includes(IMMEDIATE_FLAG),
  });
  console.log(`New API key (shown once, store it securely): ${result.apiKey}`);
  console.log(`Previous keys stop working at: ${result.previousKeysValidUntil.toISOString()}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
