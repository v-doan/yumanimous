import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { CardSchema, PlaceSummarySchema, type PlaceSummary } from '@yumanimous/shared';
import {
  PlaceFactsSchema,
  PlaceSearchSchema,
  PlacesApiError,
  priceLevelOf,
  toCard,
  type GooglePlace,
  type GooglePlacesClient,
  type SearchArea,
} from './google.js';

export type PlacesCallKind = 'search' | 'details' | 'photo';

const PlaceResultSchema = z.object({ card: CardSchema, facts: PlaceFactsSchema });
const SearchOutputSchema = z.object({ places: z.array(PlaceResultSchema) });
const DetailsOutputSchema = z.object({ place: PlaceSummarySchema });

export interface PlacesServerDeps {
  client: GooglePlacesClient | null;
  /**
   * In the app: the session's location, injected by code, so the model can never
   * search somewhere else. Omitted (Claude Desktop): the tool takes an `area`.
   */
  area?: SearchArea;
  /**
   * Spend guard: called before every billed request; false means "not today". The
   * app counts calls per day in Postgres (PlacesBudget).
   */
  allow?: (kind: PlacesCallKind) => Promise<boolean>;
  log?: (message: string) => void;
}

/**
 * Filters Google applies as a ranking hint more than a rule: the circle is a "bias",
 * and vegetarian info is a field, not a filter. Code enforces both here.
 */
export function enforce(
  results: ReturnType<typeof toCard>[],
  rules: { vegetarian?: boolean | undefined; maxKm?: number | undefined },
) {
  return results.filter(
    (r): r is NonNullable<typeof r> =>
      r !== null &&
      (!rules.vegetarian || r.facts.vegetarian === true) &&
      (rules.maxKm === undefined ||
        r.facts.distanceKm === null ||
        r.facts.distanceKm <= rules.maxKm),
  );
}

export function toSummary(cardId: string, p: GooglePlace): PlaceSummary | null {
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long' });
  const parsed = PlaceSummarySchema.safeParse({
    cardId,
    name: p.displayName?.text ?? 'Restaurant',
    address: p.formattedAddress ?? p.shortFormattedAddress ?? '',
    mapsUrl: p.googleMapsUri,
    rating: p.rating ?? null,
    ratingCount: p.userRatingCount ?? null,
    priceLevel: priceLevelOf(p),
    openNow: p.currentOpeningHours?.openNow ?? null,
    todayHours:
      p.currentOpeningHours?.weekdayDescriptions?.find((d) => d.startsWith(today))?.slice(0, 120) ??
      null,
  });
  return parsed.success ? parsed.data : null;
}

/** The places MCP server, independent of transport (see stdio.ts). */
export function createPlacesServer({
  client,
  area,
  allow = async () => true,
  log = console.error,
}: PlacesServerDeps) {
  const server = new McpServer({ name: 'yumanimous-places', version: '0.1.0' });

  const AreaInput = z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[\p{L}\p{N} ,.'&-]+$/u)
    .describe('Neighborhood or city, e.g. "Williamsburg, Brooklyn".');
  const SearchInput: z.ZodObject<z.ZodRawShape> = area
    ? PlaceSearchSchema
    : PlaceSearchSchema.extend({ area: AreaInput });

  server.registerTool(
    'search_places',
    {
      title: 'Search restaurants',
      description:
        'Find restaurants near the session location. `vegetarian` keeps only places ' +
        'Google says serve vegetarian food; `maxPrice` is 1 ($) to 4 ($$$$). Each call ' +
        'is billed, so search with intent: a cuisine or a dish, not one word at a time.',
      inputSchema: SearchInput.shape,
      outputSchema: SearchOutputSchema.shape,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (input: Record<string, unknown>) => {
      try {
        const parsed = SearchInput.parse(input) as z.infer<typeof PlaceSearchSchema> & {
          area?: string;
        };
        const where: SearchArea = area ?? { kind: 'area', text: parsed.area! };
        if (!(await allow('search'))) return toolError(new PlacesApiError(429, 'quota'));
        const places = await requireClient().search(where, parsed);
        const origin = where.kind === 'coords' ? { lat: where.lat, lng: where.lng } : undefined;
        const kept = enforce(
          places.map((p) => toCard(p, origin)),
          {
            vegetarian: parsed.vegetarian,
            maxKm: where.kind === 'coords' ? where.radiusKm * 1.25 : undefined,
          },
        );
        log(`[mcp-places] search_places: ${places.length} found, ${kept.length} kept`);
        return result({ places: kept });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'get_place',
    {
      title: 'Get a restaurant',
      description:
        'Address, today’s hours, price, rating and a Google Maps link for one place. ' +
        'Use the placeId from search results (deck card ids look like "gplace:<placeId>").',
      inputSchema: { placeId: z.string().regex(/^[\w-]{1,200}$/) },
      outputSchema: DetailsOutputSchema.shape,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ placeId }) => {
      try {
        if (!(await allow('details'))) return toolError(new PlacesApiError(429, 'quota'));
        const summary = toSummary(`gplace:${placeId}`, await requireClient().details(placeId));
        if (!summary) return toolError(new PlacesApiError(404, 'not found'));
        return result({ place: summary });
      } catch (err) {
        return toolError(err);
      }
    },
  );

  function requireClient(): GooglePlacesClient {
    if (!client) throw new PlacesApiError(0, 'No Google Places API key configured');
    return client;
  }

  return server;
}

/** Structured output plus the same JSON as text; untrusted names stay inside JSON. */
function result(output: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(output) }],
    structuredContent: output,
  };
}

function toolError(err: unknown): CallToolResult {
  let message = 'Restaurant lookup failed';
  if (err instanceof PlacesApiError) {
    if (err.status === 429) message = 'The restaurant search limit for today is reached';
    else if (err.status === 404) message = 'No restaurant with that id';
    else if (err.status === 403) message = 'The Places API key is not allowed to do this';
    else message = err.message;
  }
  return { isError: true, content: [{ type: 'text', text: message }] };
}
