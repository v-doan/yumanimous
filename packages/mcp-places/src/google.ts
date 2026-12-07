import { z } from 'zod';
import { CardSchema, type Card, type Cuisine } from '@yumanimous/shared';

/**
 * Google Places API (New) client: text search, place details and photo links.
 *
 * Billing is per request, at the most expensive field asked for (see README, "Eat
 * out"), so every call names exactly the fields the app shows. Filters (price, open
 * now, location) are request parameters and cost nothing extra.
 *
 * Google's terms allow storing place IDs only, so nothing here is cached: results
 * live in the session that asked for them and are deleted with it.
 */

const BASE_URL = 'https://places.googleapis.com/v1';

// Search fields. rating/priceLevel make this an "Enterprise" request; vegetarian
// info is "Atmosphere" (dearer), so it's only asked for when the group needs it.
const SEARCH_FIELDS = [
  'places.id',
  'places.displayName',
  'places.shortFormattedAddress',
  'places.location',
  'places.primaryType',
  'places.primaryTypeDisplayName',
  'places.rating',
  'places.userRatingCount',
  'places.priceLevel',
  'places.googleMapsUri',
  'places.photos',
];
const VEGETARIAN_FIELD = 'places.servesVegetarianFood';

// What the match summary shows: no photos, no reviews.
const DETAILS_FIELDS = [
  'id',
  'displayName',
  'shortFormattedAddress',
  'formattedAddress',
  'rating',
  'userRatingCount',
  'priceLevel',
  'googleMapsUri',
  'currentOpeningHours',
];

const PRICE_LEVELS = {
  PRICE_LEVEL_FREE: 1,
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
} as const;
const PRICE_PARAM = [
  'PRICE_LEVEL_INEXPENSIVE',
  'PRICE_LEVEL_MODERATE',
  'PRICE_LEVEL_EXPENSIVE',
  'PRICE_LEVEL_VERY_EXPENSIVE',
];

const PhotoSchema = z.object({
  name: z.string(),
  authorAttributions: z
    .array(z.object({ displayName: z.string().optional(), uri: z.string().optional() }))
    .optional(),
});

/** One place as Google returns it. Lenient: anything missing just isn't shown. */
export const GooglePlaceSchema = z.object({
  id: z.string().min(1).max(200),
  displayName: z.object({ text: z.string() }).optional(),
  shortFormattedAddress: z.string().optional(),
  formattedAddress: z.string().optional(),
  location: z.object({ latitude: z.number(), longitude: z.number() }).optional(),
  primaryType: z.string().optional(),
  primaryTypeDisplayName: z.object({ text: z.string() }).optional(),
  rating: z.number().optional(),
  userRatingCount: z.number().int().optional(),
  priceLevel: z.string().optional(),
  googleMapsUri: z.string().optional(),
  photos: z.array(PhotoSchema).optional(),
  servesVegetarianFood: z.boolean().optional(),
  currentOpeningHours: z
    .object({
      openNow: z.boolean().optional(),
      weekdayDescriptions: z.array(z.string()).optional(),
    })
    .optional(),
});

export type GooglePlace = z.infer<typeof GooglePlaceSchema>;

/** Where to search: a circle around a point, or an area typed by the host. */
export type SearchArea =
  { kind: 'coords'; lat: number; lng: number; radiusKm: number } | { kind: 'area'; text: string };

export const PlaceSearchSchema = z.object({
  cuisine: z.string().max(40).optional(),
  query: z
    .string()
    .max(60)
    .regex(/^[\p{L}\p{N} '&-]*$/u)
    .optional(),
  openNow: z.boolean().optional(),
  maxPrice: z.number().int().min(1).max(4).optional(),
  vegetarian: z.boolean().optional(),
  count: z.number().int().min(1).max(20).default(20),
});

export type PlaceSearch = z.input<typeof PlaceSearchSchema>;

export class PlacesApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PlacesApiError';
  }
}

export interface GooglePlacesClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class GooglePlacesClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor({
    apiKey,
    baseUrl = BASE_URL,
    fetch: fetchImpl = globalThis.fetch,
    timeoutMs = 10_000,
  }: GooglePlacesClientOptions) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  /** Restaurants near `area`, filtered by Google. One billed request. */
  async search(area: SearchArea, search: PlaceSearch): Promise<GooglePlace[]> {
    const s = PlaceSearchSchema.parse(search);
    const what = [s.query, s.cuisine, 'restaurants'].filter(Boolean).join(' ');
    const body: Record<string, unknown> = {
      textQuery: area.kind === 'area' ? `${what} in ${area.text}` : what,
      includedType: 'restaurant',
      pageSize: s.count,
    };
    if (area.kind === 'coords') {
      body.locationBias = {
        circle: {
          center: { latitude: area.lat, longitude: area.lng },
          radius: Math.min(area.radiusKm * 1000, 50_000),
        },
      };
    }
    if (s.openNow) body.openNow = true;
    if (s.maxPrice) body.priceLevels = PRICE_PARAM.slice(0, s.maxPrice);

    const fields = s.vegetarian ? [...SEARCH_FIELDS, VEGETARIAN_FIELD] : SEARCH_FIELDS;
    const json = await this.request('/places:searchText', fields, body);
    const places = z.object({ places: z.array(z.unknown()).optional() }).parse(json).places ?? [];
    return places.flatMap((raw) => {
      const parsed = GooglePlaceSchema.safeParse(raw);
      return parsed.success ? [parsed.data] : [];
    });
  }

  /** Fresh details for the match summary. One billed request. */
  async details(placeId: string): Promise<GooglePlace> {
    if (!/^[\w-]{1,200}$/.test(placeId)) throw new PlacesApiError(400, 'Not a place id');
    const json = await this.request(`/places/${placeId}`, DETAILS_FIELDS);
    return GooglePlaceSchema.parse(json);
  }

  /**
   * A short-lived image URL for one photo (on googleusercontent.com). Asked for with
   * skipHttpRedirect, so the key stays on the server and the browser only ever sees
   * Google's image host. One billed request.
   */
  async photoUrl(photoName: string, maxWidthPx = 800): Promise<string> {
    if (!/^places\/[\w-]+\/photos\/[\w-]+$/.test(photoName)) {
      throw new PlacesApiError(400, 'Not a photo name');
    }
    const json = await this.request(
      `/${photoName}/media?maxWidthPx=${maxWidthPx}&skipHttpRedirect=true`,
    );
    const { photoUri } = z.object({ photoUri: z.url({ protocol: /^https$/ }) }).parse(json);
    return photoUri;
  }

  private async request(path: string, fields?: string[], body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetch(`${this.baseUrl}${path}`, {
        method: body ? 'POST' : 'GET',
        // Headers, not query parameters, so the key never ends up in URL logs.
        headers: {
          'X-Goog-Api-Key': this.apiKey,
          ...(fields ? { 'X-Goog-FieldMask': fields.join(',') } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new PlacesApiError(0, `Places API unreachable: ${(err as Error).message}`);
    }
    // 403 = key/API not enabled, 429 = quota, 400 = bad request.
    if (!res.ok) throw new PlacesApiError(res.status, `Places API responded ${res.status}`);
    return res.json();
  }
}

// ---- Mapping to cards ----

/** Google's primaryType -> our cuisine vocabulary, so tastes rank places like recipes. */
const CUISINE_BY_TYPE: Record<string, Cuisine> = {
  american_restaurant: 'American',
  hamburger_restaurant: 'American',
  barbecue_restaurant: 'Southern',
  chinese_restaurant: 'Chinese',
  french_restaurant: 'French',
  greek_restaurant: 'Greek',
  indian_restaurant: 'Indian',
  indonesian_restaurant: 'Asian',
  italian_restaurant: 'Italian',
  pizza_restaurant: 'Italian',
  japanese_restaurant: 'Japanese',
  sushi_restaurant: 'Japanese',
  ramen_restaurant: 'Japanese',
  korean_restaurant: 'Korean',
  lebanese_restaurant: 'Middle Eastern',
  middle_eastern_restaurant: 'Middle Eastern',
  turkish_restaurant: 'Middle Eastern',
  mediterranean_restaurant: 'Mediterranean',
  mexican_restaurant: 'Mexican',
  spanish_restaurant: 'Spanish',
  thai_restaurant: 'Thai',
  vietnamese_restaurant: 'Vietnamese',
  brazilian_restaurant: 'Latin American',
  african_restaurant: 'African',
  asian_restaurant: 'Asian',
};

/** What the app keeps about a place besides its card (never stored past the session). */
export const PlaceFactsSchema = z.object({
  placeId: z.string(),
  priceLevel: z.number().int().min(1).max(4).nullable(),
  rating: z.number().nullable(),
  vegetarian: z.boolean().nullable(),
  cuisine: z.string().nullable(),
  distanceKm: z.number().nullable(),
});

export type PlaceFacts = z.infer<typeof PlaceFactsSchema>;

export const priceLevelOf = (p: GooglePlace): number | null =>
  p.priceLevel && p.priceLevel in PRICE_LEVELS
    ? PRICE_LEVELS[p.priceLevel as keyof typeof PRICE_LEVELS]
    : null;

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const httpsUrl = (raw: string | undefined) => {
  if (!raw) return undefined;
  const url = raw.startsWith('//') ? `https:${raw}` : raw;
  return /^https:\/\//.test(url) ? url : undefined;
};

const truncate = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

/**
 * A place as a swipe card, or null if it can't be one (no name or Maps link). Tags
 * read as "Thai · $$ · ★ 4.6 · 1.2 km". The first photo is referenced, not fetched.
 */
export function toCard(
  p: GooglePlace,
  origin?: { lat: number; lng: number },
): { card: Card; facts: PlaceFacts } | null {
  const name = p.displayName?.text?.trim();
  const mapsUrl = httpsUrl(p.googleMapsUri);
  if (!name || !mapsUrl) return null;

  const cuisine = (p.primaryType && CUISINE_BY_TYPE[p.primaryType]) || null;
  const typeLabel = p.primaryTypeDisplayName?.text?.trim() || 'Restaurant';
  const price = priceLevelOf(p);
  const km =
    origin && p.location
      ? distanceKm(origin, { lat: p.location.latitude, lng: p.location.longitude })
      : null;
  const photo = p.photos?.[0];
  const author = photo?.authorAttributions?.find((a) => a.displayName && httpsUrl(a.uri));
  // An odd photo reference costs the card its photo, never the restaurant itself.
  const photoName =
    photo && photo.name.length <= 1000 && /^places\/[\w-]+\/photos\/[\w-]+$/.test(photo.name)
      ? photo.name
      : undefined;

  const tags = [
    cuisine ?? truncate(typeLabel.replace(/ restaurant$/i, ''), 24),
    price ? '$'.repeat(price) : null,
    p.rating ? `★ ${p.rating.toFixed(1)}` : null,
    km !== null ? `${km < 10 ? km.toFixed(1) : Math.round(km)} km` : null,
  ].filter((t): t is string => !!t && t.length <= 24);

  const address = truncate(p.shortFormattedAddress ?? p.formattedAddress ?? '', 160);
  const card = CardSchema.safeParse({
    id: `gplace:${p.id}`,
    title: truncate(name, 80),
    imageAlt: `${name}, ${typeLabel.toLowerCase()}`.slice(0, 160),
    ...(author && photoName
      ? { imageCredit: { name: truncate(author.displayName!, 80), url: httpsUrl(author.uri)! } }
      : {}),
    tags,
    blurb: truncate(address ? `${typeLabel} · ${address}` : typeLabel, 160),
    place: { placeId: p.id, mapsUrl, address, ...(photoName ? { photoName } : {}) },
  });
  if (!card.success) return null;

  return {
    card: card.data,
    facts: {
      placeId: p.id,
      priceLevel: price,
      rating: p.rating ?? null,
      vegetarian: p.servesVegetarianFood ?? null,
      cuisine,
      distanceKm: km === null ? null : Math.round(km * 10) / 10,
    },
  };
}
