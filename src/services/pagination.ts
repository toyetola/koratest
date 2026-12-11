import { DomainError } from '../domain/errors.js';

/** Position after the last row of a page, in (created_at DESC, id DESC) order. */
export interface PageCursor {
  createdAt: Date;
  rowId: number;
}

export class InvalidCursorError extends DomainError {
  readonly code = 'INVALID_CURSOR';
  constructor() {
    super('The pagination cursor is invalid; start again without a cursor');
  }
}

/** Cursors are opaque to clients: base64url JSON they must pass back unchanged. */
export function encodeCursor(cursor: PageCursor): string {
  return Buffer.from(
    JSON.stringify({ t: cursor.createdAt.toISOString(), i: cursor.rowId }),
  ).toString('base64url');
}

export function decodeCursor(encoded: string): PageCursor {
  try {
    const raw = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      t?: unknown;
      i?: unknown;
    };
    const createdAt = new Date(String(raw.t));
    if (Number.isNaN(createdAt.getTime()) || !Number.isSafeInteger(raw.i) || Number(raw.i) < 1) {
      throw new InvalidCursorError();
    }
    return { createdAt, rowId: Number(raw.i) };
  } catch {
    throw new InvalidCursorError();
  }
}
