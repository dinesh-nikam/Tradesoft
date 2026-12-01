import { describe, expect, it } from 'vitest';
import type { ClientBase } from 'pg';
import { getUserPermissionCodes } from '../src/identity/service.ts';

function mockDb(codes: string[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const db = {
    query: async (sql: string, params: unknown[]) => {
      calls.push({ sql, params });
      return { rows: codes.map((code) => ({ code })) };
    },
  } as unknown as ClientBase;
  return { db, calls };
}

describe('getUserPermissionCodes', () => {
  it('returns all permission codes granted to the user', async () => {
    const { db, calls } = mockDb(['trade:read', 'alert:read']);
    await expect(getUserPermissionCodes(db, 'user-1')).resolves.toEqual(['trade:read', 'alert:read']);
    expect(calls[0]?.params).toEqual(['user-1']);
    expect(calls[0]?.sql).toContain('from iam.user_role ur');
    expect(calls[0]?.sql).toContain('join iam.role_permission rp');
    expect(calls[0]?.sql).toContain('where ur.user_id = $1');
  });

  it('returns an empty list when the user has no roles', async () => {
    const { db } = mockDb([]);
    await expect(getUserPermissionCodes(db, 'user-2')).resolves.toEqual([]);
  });
});
