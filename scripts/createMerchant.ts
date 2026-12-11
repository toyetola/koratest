import { ulid } from 'ulid';
import { loadConfig } from '../src/config/index.js';
import { createPool } from '../src/db/pool.js';
import { MerchantRepository } from '../src/repositories/MerchantRepository.js';
import { generateApiKey } from '../src/services/auth/ApiKeyAuthenticator.js';

const name = process.argv[2];
if (!name) {
  console.error('Usage: npm run merchant:create -- "<merchant name>"');
  process.exit(1);
}

const config = loadConfig();
const pool = createPool(config.database.url, 1);
const connection = await pool.getConnection();
try {
  await connection.beginTransaction();
  const merchants = new MerchantRepository(connection);
  const merchant = await merchants.create(ulid(), name);
  const { apiKey, keyHash, keyPrefix } = generateApiKey();
  await merchants.addApiKey(merchant.id, keyHash, keyPrefix);
  await connection.commit();
  console.log(`Merchant ${merchant.publicId} created.`);
  console.log(`API key (shown once, store it securely): ${apiKey}`);
} catch (error) {
  await connection.rollback();
  throw error;
} finally {
  connection.release();
  await pool.end();
}
