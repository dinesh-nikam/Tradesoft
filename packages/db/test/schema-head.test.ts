import { describe, expect, it } from 'vitest';
import { HEAD_MIGRATION_VERSION, loadMigrations } from '../src/migrate.ts';

describe('Migration head', () => {
  it('matches the highest numbered migration file', () => {
    const migrations = loadMigrations();
    expect(migrations.length).toBeGreaterThan(0);
    expect(HEAD_MIGRATION_VERSION).toBe(Math.max(...migrations.map((m) => m.version)));
    expect(HEAD_MIGRATION_VERSION).toBe(37);
  });
});
