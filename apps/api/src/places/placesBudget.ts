import type pg from 'pg';
import type { PlacesCallKind } from '@yumanimous/mcp-places';

/**
 * Keeps Google Places inside its free monthly allowance, whatever happens: each
 * billed call takes one unit of today's share first, and when today's share is gone
 * the app degrades (no new eat-out decks, placeholder photos) instead of spending.
 *
 * Google gives 1,000 free calls a month for the dearest kinds (searches with rating
 * and price, photos, details). A daily cap of 1,000 / 31 stays under that even in a
 * 31-day month. Google's own Cloud quotas are a second, independent cap.
 */
export const DEFAULT_PLACES_DAILY: Record<PlacesCallKind, number> = {
  search: 32,
  photo: 32,
  details: 32,
};

export interface PlacesBudget {
  /** Reserves one call of this kind for today; false means the cap is reached. */
  take: (kind: PlacesCallKind) => Promise<boolean>;
  /** Calls made today, per kind (for /debug and logs). */
  today: () => Promise<Record<PlacesCallKind, number>>;
}

const KINDS: PlacesCallKind[] = ['search', 'photo', 'details'];

/**
 * Days follow Google's quota reset (midnight Pacific time), so our cap and theirs
 * roll over together.
 */
const TODAY_SQL = "(now() AT TIME ZONE 'America/Los_Angeles')::date";

export class PostgresPlacesBudget implements PlacesBudget {
  constructor(
    private readonly pool: pg.Pool,
    private readonly daily: Record<PlacesCallKind, number> = DEFAULT_PLACES_DAILY,
  ) {}

  async take(kind: PlacesCallKind): Promise<boolean> {
    if (this.daily[kind] <= 0) return false;
    // One statement, so two requests at once can't both take the last unit: the
    // conditional update only increments while under the cap.
    const { rows } = await this.pool.query<{ calls: number }>(
      `INSERT INTO places_calls (day, kind, calls) VALUES (${TODAY_SQL}, $1, 1)
       ON CONFLICT (day, kind) DO UPDATE SET calls = places_calls.calls + 1
         WHERE places_calls.calls < $2
       RETURNING calls`,
      [kind, this.daily[kind]],
    );
    return rows.length > 0;
  }

  async today() {
    const { rows } = await this.pool.query<{ kind: PlacesCallKind; calls: number }>(
      `SELECT kind, calls FROM places_calls WHERE day = ${TODAY_SQL}`,
    );
    const counts = Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<PlacesCallKind, number>;
    for (const r of rows) counts[r.kind] = r.calls;
    return counts;
  }
}

/** Without a database (tests, quick local runs): the same caps, in memory. */
export class InMemoryPlacesBudget implements PlacesBudget {
  private counts = new Map<string, number>();

  constructor(
    private readonly daily: Record<PlacesCallKind, number> = DEFAULT_PLACES_DAILY,
    private readonly now: () => number = Date.now,
  ) {}

  private key(kind: PlacesCallKind) {
    const day = new Date(this.now()).toLocaleDateString('en-CA', {
      timeZone: 'America/Los_Angeles',
    });
    return `${day}:${kind}`;
  }

  async take(kind: PlacesCallKind) {
    const used = this.counts.get(this.key(kind)) ?? 0;
    if (used >= this.daily[kind]) return false;
    this.counts.set(this.key(kind), used + 1);
    return true;
  }

  async today() {
    return Object.fromEntries(KINDS.map((k) => [k, this.counts.get(this.key(k)) ?? 0])) as Record<
      PlacesCallKind,
      number
    >;
  }
}
