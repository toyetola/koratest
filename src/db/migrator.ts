import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';

/**
 * Applies `migrations/*.sql` in filename order, once each. MySQL DDL auto-commits, so each file is
 * recorded right after it succeeds; a failed file must be fixed and rerun by hand.
 */
export async function migrate(databaseUrl: string, migrationsDir: string): Promise<string[]> {
  const connection = await mysql.createConnection({ uri: databaseUrl, multipleStatements: true });
  try {
    await connection.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name VARCHAR(255) NOT NULL PRIMARY KEY,
         applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
       ) ENGINE=InnoDB`,
    );
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      'SELECT name FROM schema_migrations',
    );
    const applied = new Set(rows.map((row) => row.name as string));
    const files = (await readdir(migrationsDir)).filter((file) => file.endsWith('.sql')).sort();

    const newlyApplied: string[] = [];
    for (const file of files.filter((name) => !applied.has(name))) {
      await connection.query(await readFile(path.join(migrationsDir, file), 'utf8'));
      await connection.execute('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
      newlyApplied.push(file);
    }
    return newlyApplied;
  } finally {
    await connection.end();
  }
}
