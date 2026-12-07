import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { placeSummaryText } from '@yumanimous/shared';
import { GooglePlacesClient, PlacesApiError, toCard, type SearchArea } from './google.js';
import { createPlacesServer, toSummary, type PlacesCallKind } from './server.js';

// Synthetic places only: Google's terms don't allow keeping real results.
const fixture = JSON.parse(
  readFileSync(new URL('./__fixtures__/searchText.json', import.meta.url), 'utf8'),
) as { places: unknown[] };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
const google = () => new GooglePlacesClient({ apiKey: 'test-key', fetch: fetchMock });
const NEAR: SearchArea = { kind: 'coords', lat: 40.71, lng: -73.96, radiusKm: 3 };

beforeEach(() => {
  fetchMock = vi.fn<typeof fetch>();
});

describe('GooglePlacesClient', () => {
  it('searches with the key and field mask in headers, filters as parameters', async () => {
    fetchMock.mockResolvedValue(json(fixture));
    await google().search(
      { kind: 'area', text: 'Williamsburg, Brooklyn' },
      {
        cuisine: 'Thai',
        maxPrice: 2,
        openNow: true,
      },
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://places.googleapis.com/v1/places:searchText');
    expect(String(url)).not.toContain('test-key');
    const headers = init!.headers as Record<string, string>;
    expect(headers['X-Goog-Api-Key']).toBe('test-key');
    expect(headers['X-Goog-FieldMask']).toContain('places.priceLevel');
    // Vegetarian info is the dearer "Atmosphere" field: only asked for when needed.
    expect(headers['X-Goog-FieldMask']).not.toContain('servesVegetarianFood');
    expect(JSON.parse(init!.body as string)).toEqual({
      textQuery: 'Thai restaurants in Williamsburg, Brooklyn',
      includedType: 'restaurant',
      pageSize: 20,
      openNow: true,
      priceLevels: ['PRICE_LEVEL_INEXPENSIVE', 'PRICE_LEVEL_MODERATE'],
    });
  });

  it('asks for vegetarian info and biases to a circle when needed', async () => {
    fetchMock.mockResolvedValue(json(fixture));
    await google().search(NEAR, { vegetarian: true });
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init!.headers as Record<string, string>)['X-Goog-FieldMask']).toContain(
      'servesVegetarianFood',
    );
    expect(JSON.parse(init!.body as string).locationBias).toEqual({
      circle: { center: { latitude: 40.71, longitude: -73.96 }, radius: 3000 },
    });
  });

  it('gets a photo URL without exposing the key, and refuses odd photo names', async () => {
    fetchMock.mockResolvedValue(json({ photoUri: 'https://lh3.googleusercontent.com/p/abc' }));
    expect(await google().photoUrl('places/FakePlaceThai001/photos/FakePhotoA1')).toBe(
      'https://lh3.googleusercontent.com/p/abc',
    );
    expect(String(fetchMock.mock.calls[0]![0])).toContain('skipHttpRedirect=true');
    await expect(google().photoUrl('../../secrets')).rejects.toBeInstanceOf(PlacesApiError);
    await expect(google().details('a/b')).rejects.toBeInstanceOf(PlacesApiError);
  });

  it('turns HTTP failures into PlacesApiError', async () => {
    fetchMock.mockResolvedValue(json({ error: 'nope' }, 403));
    await expect(google().search(NEAR, {})).rejects.toMatchObject({ status: 403 });
  });
});

describe('toCard', () => {
  const [thai, steak, , noLink] = fixture.places as Parameters<typeof toCard>[0][];

  it('maps a place to a card: cuisine, price, rating, distance; photo referenced', () => {
    const mapped = toCard(thai!, { lat: 40.71, lng: -73.96 })!;
    expect(mapped.card).toMatchObject({
      id: 'gplace:FakePlaceThai001',
      title: 'Lemongrass Corner',
      tags: ['Thai', '$$', '★ 4.6', '0.0 km'],
      blurb: 'Thai Restaurant · 12 Example St, Testville',
      imageCredit: { name: 'Sam Photographer', url: 'https://maps.google.com/maps/contrib/123' },
      place: {
        placeId: 'FakePlaceThai001',
        mapsUrl: 'https://maps.google.com/?cid=1001',
        photoName: 'places/FakePlaceThai001/photos/FakePhotoA1',
      },
    });
    expect(mapped.card.imageUrl).toBeUndefined(); // Fetched only when a phone shows it.
    expect(mapped.facts).toMatchObject({ priceLevel: 2, vegetarian: true, cuisine: 'Thai' });
  });

  it('keeps real-length photo references (~460 chars), and never drops a place over one', () => {
    const long = `places/FakePlaceThai001/photos/${'A'.repeat(430)}`;
    const withLong = toCard({ ...thai!, photos: [{ name: long }] })!;
    expect(withLong.card.place?.photoName).toBe(long);
    const absurd = toCard({ ...thai!, photos: [{ name: `places/x/photos/${'A'.repeat(2000)}` }] })!;
    expect(absurd).not.toBeNull();
    expect(absurd.card.place?.photoName).toBeUndefined();
  });

  it('falls back to Google’s type name, and drops places without a Maps link', () => {
    expect(toCard(steak!)!.card.tags).toEqual(['Steak House', '$$$$', '★ 4.4']);
    expect(toCard(noLink!)).toBeNull();
  });
});

describe('MCP server', () => {
  let client: Client;
  let allowed: PlacesCallKind[];

  async function connect(opts: { area?: SearchArea; allow?: boolean } = {}) {
    allowed = [];
    const server = createPlacesServer({
      client: google(),
      ...(opts.area ? { area: opts.area } : {}),
      allow: async (kind) => {
        allowed.push(kind);
        return opts.allow ?? true;
      },
      log: () => {},
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(b), client.connect(a)]);
  }
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<CallToolResult>;

  afterEach(async () => {
    await client?.close();
  });

  it('lists two read-only tools; the location is fixed by the app, not the model', async () => {
    await connect({ area: NEAR });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['get_place', 'search_places']);
    const search = tools.find((t) => t.name === 'search_places')!;
    expect(Object.keys(search.inputSchema.properties ?? {})).not.toContain('area');
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  });

  it('standalone (Claude Desktop), the tool takes an area instead', async () => {
    await connect();
    const { tools } = await client.listTools();
    const search = tools.find((t) => t.name === 'search_places')!;
    expect(Object.keys(search.inputSchema.properties ?? {})).toContain('area');
  });

  it('enforces vegetarian and distance in code, whatever Google ranked', async () => {
    fetchMock.mockResolvedValue(json(fixture));
    await connect({ area: NEAR });
    const res = await call('search_places', { vegetarian: true });
    const ids = (res.structuredContent as { places: { card: { id: string } }[] }).places.map(
      (p) => p.card.id,
    );
    // Steak: not vegetarian. Taqueria: ~27 km away. No-link diner: not a card.
    expect(ids).toEqual(['gplace:FakePlaceThai001']);
    expect(allowed).toEqual(['search']);
  });

  it('stops before calling Google when the daily budget says no', async () => {
    await connect({ area: NEAR, allow: false });
    const res = await call('search_places', {});
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain('limit for today');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('get_place returns a summary for the match card', async () => {
    fetchMock.mockResolvedValue(
      json({
        ...(fixture.places[0] as object),
        formattedAddress: '12 Example St, Testville, NY 11211',
        currentOpeningHours: { openNow: true, weekdayDescriptions: [] },
      }),
    );
    await connect({ area: NEAR });
    const res = await call('get_place', { placeId: 'FakePlaceThai001' });
    expect(res.structuredContent).toMatchObject({
      place: {
        cardId: 'gplace:FakePlaceThai001',
        name: 'Lemongrass Corner',
        address: '12 Example St, Testville, NY 11211',
        priceLevel: 2,
        openNow: true,
      },
    });
    expect(allowed).toEqual(['details']);
  });
});

describe('summary text', () => {
  it('is ready to paste in the group chat', () => {
    const s = toSummary('gplace:x', {
      id: 'x',
      displayName: { text: 'Lemongrass Corner' },
      formattedAddress: '12 Example St',
      googleMapsUri: 'https://maps.google.com/?cid=1',
      rating: 4.62,
      priceLevel: 'PRICE_LEVEL_MODERATE',
      currentOpeningHours: { openNow: true },
    })!;
    expect(placeSummaryText(s)).toBe(
      "We're going to Lemongrass Corner!\n12 Example St\n$$ · ★ 4.6 · open now\nhttps://maps.google.com/?cid=1",
    );
  });
});
