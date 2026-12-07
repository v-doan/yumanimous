import {
  enforce,
  toCard,
  toSummary,
  type GooglePlacesClient,
  type PlaceFacts,
  type PlaceSearch,
  type SearchArea,
} from '@yumanimous/mcp-places';
import type { Card, PlaceSummary, SessionPlace } from '@yumanimous/shared';
import type { PlacesBudget } from './placesBudget.js';

/** No search allowed (the daily cap) or Google failed: the caller decides how to degrade. */
export class PlacesUnavailable extends Error {
  constructor(readonly reason: 'budget' | 'error') {
    super(reason === 'budget' ? 'Places daily limit reached' : 'Places API failed');
    this.name = 'PlacesUnavailable';
  }
}

export const searchAreaOf = (p: SessionPlace): SearchArea =>
  p.where.kind === 'coords'
    ? { kind: 'coords', lat: p.where.lat, lng: p.where.lng, radiusKm: p.radiusKm }
    : { kind: 'area', text: p.where.text };

/**
 * Every Google Places call the app makes goes through here, and each one takes a unit
 * of today's budget first. One place for the cost rules, so no code path can call
 * Google without being counted.
 */
export class Places {
  constructor(
    private readonly client: GooglePlacesClient,
    private readonly budget: PlacesBudget,
    private readonly log: { warn: (m: string) => void } = console,
  ) {}

  /** Restaurants for a session's place, with the group's hard rules applied by code. */
  async search(
    place: SessionPlace,
    search: PlaceSearch,
  ): Promise<{ card: Card; facts: PlaceFacts }[]> {
    if (!(await this.budget.take('search'))) throw new PlacesUnavailable('budget');
    const area = searchAreaOf(place);
    let results;
    try {
      results = await this.client.search(area, { ...search, openNow: place.openNow });
    } catch (err) {
      this.log.warn(`[places] search failed: ${(err as Error).message}`);
      throw new PlacesUnavailable('error');
    }
    const origin = area.kind === 'coords' ? { lat: area.lat, lng: area.lng } : undefined;
    return enforce(
      results.map((p) => toCard(p, origin)),
      {
        vegetarian: search.vegetarian,
        // Google's circle is a ranking bias, not a fence; a little slack, then a hard stop.
        maxKm: area.kind === 'coords' ? area.radiusKm * 1.25 : undefined,
      },
    );
  }

  /** The match card, fetched fresh (Google content isn't kept beyond the session). */
  async summary(cardId: string, placeId: string): Promise<PlaceSummary | null> {
    if (!(await this.budget.take('details'))) throw new PlacesUnavailable('budget');
    try {
      return toSummary(cardId, await this.client.details(placeId));
    } catch (err) {
      this.log.warn(`[places] details failed: ${(err as Error).message}`);
      throw new PlacesUnavailable('error');
    }
  }

  /** A photo URL on Google's image host, or null (budget used up, or it failed). */
  async photoUrl(photoName: string): Promise<string | null> {
    if (!(await this.budget.take('photo'))) return null;
    try {
      return await this.client.photoUrl(photoName);
    } catch (err) {
      this.log.warn(`[places] photo failed: ${(err as Error).message}`);
      return null;
    }
  }
}
