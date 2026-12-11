import path from 'node:path';
import { loadConfig } from '../src/config/index.js';
import { migrate } from '../src/db/migrator.js';

const config = loadConfig();
const applied = await migrate(
  config.database.url,
  path.resolve(import.meta.dirname, '../migrations'),
);
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date');
