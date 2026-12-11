import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, InvalidCursorError } from '../../src/services/pagination.js';

describe('pagination cursors', () => {
  it('round-trips a position with millisecond precision', () => {
    const cursor = { createdAt: new Date('2026-12-11T15:34:08.793Z'), rowId: 42 };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
  });

  it.each([
    ['not base64 json', 'garbage!!'],
    ['missing fields', Buffer.from('{}').toString('base64url')],
    ['bad date', Buffer.from('{"t":"nope","i":1}').toString('base64url')],
    ['non-integer id', Buffer.from('{"t":"2026-01-01T00:00:00Z","i":"1"}').toString('base64url')],
    ['zero id', Buffer.from('{"t":"2026-01-01T00:00:00Z","i":0}').toString('base64url')],
  ])('rejects %s', (_label, encoded) => {
    expect(() => decodeCursor(encoded)).toThrow(InvalidCursorError);
  });
});
