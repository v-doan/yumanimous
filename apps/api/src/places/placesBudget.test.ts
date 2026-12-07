import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, databaseUrl } from '@yumanimous/db/testing';
import { InMemoryPlacesBudget, PostgresPlacesBudget, type PlacesBudget } from './placesBudget.js';

const CAPS = { search: 2, photo: 3, details: 0 };

describe.each(['memory', 'postgres'] as const)('PlacesBudget (%s)', (kind) => {
  describe.skipIf(kind === 'postgres' && !databaseUrl)('', () => {
    let db: Awaited<ReturnType<typeof createTestDatabase>> | undefined;
    let budget: PlacesBudget;

    beforeAll(async () => {
      if (kind === 'postgres') db = await createTestDatabase();
    });
    afterAll(async () => {
      await db?.drop();
    });
    beforeEach(async () => {
      if (db) await db.pool.query('TRUNCATE places_calls');
      budget = db ? new PostgresPlacesBudget(db.pool, CAPS) : new InMemoryPlacesBudget(CAPS);
    });

    it('allows calls up to the daily cap per kind, then refuses', async () => {
      expect(await budget.take('search')).toBe(true);
      expect(await budget.take('search')).toBe(true);
      expect(await budget.take('search')).toBe(false);
      expect(await budget.take('photo')).toBe(true); // Kinds are counted separately.
      expect(await budget.take('details')).toBe(false); // A cap of 0 means off.
      expect(await budget.today()).toEqual({ search: 2, photo: 1, details: 0 });
    });

    it('never lets concurrent calls overshoot the cap', async () => {
      const results = await Promise.all(Array.from({ length: 10 }, () => budget.take('photo')));
      expect(results.filter(Boolean)).toHaveLength(3);
      expect((await budget.today()).photo).toBe(3);
    });
  });
});

it('starts a new day at midnight Pacific, like Google’s quotas', async () => {
  let now = Date.UTC(2026, 11, 7, 7, 59); // 23:59 Pacific, Dec 6.
  const budget = new InMemoryPlacesBudget({ search: 1, photo: 0, details: 0 }, () => now);
  expect(await budget.take('search')).toBe(true);
  expect(await budget.take('search')).toBe(false);
  now = Date.UTC(2026, 11, 7, 8, 1); // 00:01 Pacific, Dec 7.
  expect(await budget.take('search')).toBe(true);
});
