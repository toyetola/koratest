import mysql from 'mysql2/promise';

export type Pool = mysql.Pool;
export type Queryable = mysql.Pool | mysql.PoolConnection;

export function createPool(url: string, connectionLimit: number): Pool {
  return mysql.createPool({
    uri: url,
    connectionLimit,
    timezone: 'Z',
    supportBigNumbers: true,
    bigNumberStrings: false,
    dateStrings: false,
    waitForConnections: true,
  });
}

interface DatabaseError {
  code?: string;
  errno?: number;
  message: string;
}

function asDatabaseError(error: unknown): DatabaseError | null {
  return error instanceof Error && 'code' in error ? (error as DatabaseError) : null;
}

export function isDuplicateKeyError(error: unknown, keyName: string): boolean {
  const databaseError = asDatabaseError(error);
  return databaseError?.code === 'ER_DUP_ENTRY' && databaseError.message.includes(keyName);
}

const ER_LOCK_DEADLOCK = 1213;
const ER_LOCK_WAIT_TIMEOUT = 1205;

export function isRetryableLockError(error: unknown): boolean {
  const errno = asDatabaseError(error)?.errno;
  return errno === ER_LOCK_DEADLOCK || errno === ER_LOCK_WAIT_TIMEOUT;
}
