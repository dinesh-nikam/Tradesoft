import { describe, expect, it } from 'vitest';
import { CORE_JOB_TYPES, coreJobRegistry, isCoreJobType } from '../src/job-definitions.ts';
import { loadMigrations } from '../src/migrate.ts';

describe('core job catalogue (03 §5.3)', () => {
  const registry = coreJobRegistry({ importRoot: 'data' });

  it('registers every declared core job type exactly once', () => {
    expect(registry.size).toBe(CORE_JOB_TYPES.length);
    expect([...registry.keys()].sort()).toEqual([...CORE_JOB_TYPES].sort());
  });

  it('keeps the declared type list in sync with the definitions', () => {
    expect([...CORE_JOB_TYPES].sort()).toEqual([...new Set(CORE_JOB_TYPES)].sort());
    expect([...CORE_JOB_TYPES].every((type) => type.includes('.'))).toBe(true);
  });

  it('recognises registered types only', () => {
    expect(isCoreJobType('analytics.cross_check_external')).toBe(true);
    expect(isCoreJobType('alerts.evaluate_signals')).toBe(true);
    expect(isCoreJobType('analytics.not_a_job')).toBe(false);
    expect(isCoreJobType('')).toBe(false);
  });

  it('seeds only job types the worker and scheduler can execute', () => {
    const seeded = loadMigrations()
      .flatMap((migration) => migration.sql.split(/insert into ops\.job_schedule/i).slice(1))
      .flatMap((clause) => [...clause.matchAll(/\(\s*'[^']+',\s*'([^']+)'/g)])
      .map((match) => match[1]!);
    expect(seeded).toContain('alerts.evaluate_signals');
    expect(seeded).toContain('analytics.cross_check_external');
    expect(seeded.filter((type) => !isCoreJobType(type))).toEqual([]);
  });
});
