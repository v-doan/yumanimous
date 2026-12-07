import type { Card, GroupPreferences } from '@yumanimous/shared';
import { PlacesUnavailable, type Places } from '../places/places.js';
import {
  DeckError,
  preferUnseen,
  seenLast,
  type DeckBuildContext,
  type DeckSource,
} from './deckSource.js';
import { softScore } from './recipeDeckSource.js';

const MIN_DECK = 3;

export interface PlacesDeckSourceOptions {
  places: Places;
  deckSize?: number;
}

/**
 * Eat-out decks: nearby restaurants from Google Places, ranked by the group's tastes.
 *
 * Two searches per deck (the group's favourite cuisine, then anything good nearby),
 * each billed and counted by `Places`. Hard rules go into both searches as filters
 * (price, vegetarian, open now) and are enforced again on the results by code. Nothing
 * is cached across sessions: Google's terms only allow keeping place IDs.
 */
export class PlacesDeckSource implements DeckSource {
  readonly mode = 'eat-out' as const;
  private readonly deckSize: number;

  constructor(private readonly opts: PlacesDeckSourceOptions) {
    this.deckSize = opts.deckSize ?? 12;
  }

  async buildDeck(group?: GroupPreferences, context?: DeckBuildContext): Promise<Card[]> {
    const place = context?.place;
    if (!place) throw new DeckError('Pick where to eat first.');
    const pool = await this.candidatePool(group, context);
    const seen = new Set(context?.excludeCardIds ?? []);
    return seenLast(this.rank(preferUnseen(pool, seen), group).slice(0, this.deckSize), seen);
  }

  /** Every restaurant that fits the rules, best first (also the AI curator's pool). */
  async candidatePool(group?: GroupPreferences, context?: DeckBuildContext): Promise<Card[]> {
    const place = context?.place;
    if (!place) throw new DeckError('Pick where to eat first.');
    const hard = group?.hard;
    const rules = {
      ...(hard?.maxPrice ? { maxPrice: hard.maxPrice } : {}),
      vegetarian: hard?.diets.includes('vegetarian') ?? false,
    };
    const favourite = topCuisine(group);

    const found = new Map<string, Card>();
    try {
      for (const search of [favourite ? { cuisine: favourite } : null, {}]) {
        if (!search) continue;
        for (const { card } of await this.opts.places.search(place, { ...rules, ...search })) {
          found.set(card.id, card);
        }
      }
    } catch (err) {
      if (!(err instanceof PlacesUnavailable)) throw err;
      // One search may already have found enough; otherwise explain, don't fake a deck.
      if (found.size < MIN_DECK) {
        throw new DeckError(
          err.reason === 'budget'
            ? 'Restaurant search is very busy today. Try a cook-in session, or come back tomorrow.'
            : 'The restaurant search isn’t answering right now. Try again in a minute.',
        );
      }
    }

    const pool = [...found.values()];
    if (pool.length < MIN_DECK) {
      const filters = [
        place.openNow ? 'open now' : null,
        hard?.maxPrice ? `${'$'.repeat(hard.maxPrice)} or less` : null,
        rules.vegetarian ? 'vegetarian options' : null,
      ].filter(Boolean);
      throw new DeckError(
        `Only ${pool.length} restaurant${pool.length === 1 ? '' : 's'} fit${
          filters.length ? ` (${filters.join(' · ')})` : ''
        }. Try a bigger distance${filters.length ? ' or loosening a rule' : ''}.`,
      );
    }
    return this.rank(pool, group);
  }

  /** Tastes first; Google's rating breaks ties (cards tag it as "★ 4.6"). */
  private rank(pool: Card[], group?: GroupPreferences): Card[] {
    const rating = (c: Card) => Number(c.tags.find((t) => t.startsWith('★'))?.slice(2) ?? 0);
    return [...pool].sort(
      (a, b) =>
        (group ? softScore(b, group.soft) - softScore(a, group.soft) : 0) ||
        rating(b) - rating(a) ||
        a.id.localeCompare(b.id),
    );
  }
}

function topCuisine(group?: GroupPreferences): string | null {
  const best = Object.entries(group?.soft.cuisineScores ?? {}).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : null;
}
