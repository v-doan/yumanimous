import { afterEach, describe, expect, it, vi } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { GooglePlacesClient } from '@yumanimous/mcp-places';
import {
  emptyPreferences,
  type AckResult,
  type ClientToServerEvents,
  type Membership,
  type ServerToClientEvents,
  type SessionView,
} from '@yumanimous/shared';
import { createServer } from '../createServer.js';
import { PlacesDeckSource } from '../deck/placesDeckSource.js';
import { SessionService } from '../sessions/sessionService.js';
import { InMemorySessionStore } from '../sessions/sessionStore.js';
import { Places } from './places.js';
import { InMemoryPlacesBudget } from './placesBudget.js';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

// ---- A fake Google: synthetic places only (Google's terms forbid keeping real ones). ----

const place = (n: number, over: Record<string, unknown> = {}) => ({
  id: `Fake${n}`,
  displayName: { text: `Place ${n}` },
  shortFormattedAddress: `${n} Example St`,
  location: { latitude: 40.71, longitude: -73.96 },
  primaryType: n % 2 ? 'thai_restaurant' : 'italian_restaurant',
  primaryTypeDisplayName: { text: n % 2 ? 'Thai Restaurant' : 'Italian Restaurant' },
  rating: 4 + n / 10,
  priceLevel: 'PRICE_LEVEL_MODERATE',
  googleMapsUri: `https://maps.google.com/?cid=${n}`,
  servesVegetarianFood: n !== 2,
  photos: [{ name: `places/Fake${n}/photos/P${n}`, authorAttributions: [] }],
  ...over,
});

function fakeGoogle() {
  const calls: { url: string; body: unknown }[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('places:searchText'))
      return json({ places: [1, 2, 3, 4, 5].map((n) => place(n)) });
    if (url.includes('/media?')) return json({ photoUri: 'https://lh3.googleusercontent.com/p/x' });
    return json({
      ...place(1),
      formattedAddress: '1 Example St, Testville',
      currentOpeningHours: { openNow: true, weekdayDescriptions: [] },
    });
  });
  return { client: new GooglePlacesClient({ apiKey: 'k', fetch: fetchMock }), calls };
}

const AREA = {
  where: { kind: 'area' as const, text: 'Testville' },
  radiusKm: 3 as const,
  openNow: true,
};

function service(budget = new InMemoryPlacesBudget()) {
  const google = fakeGoogle();
  const places = new Places(google.client, budget, { warn: () => {} });
  const svc = new SessionService({
    store: new InMemorySessionStore(),
    deckSource: { mode: 'cook-in', buildDeck: async () => [] },
    placesDeckSource: new PlacesDeckSource({ places }),
    places,
  });
  return { svc, ...google };
}

describe('eat-out sessions (service)', () => {
  it('needs a place before it can start, and only the host may set it', async () => {
    const { svc } = service();
    const host = await svc.create({ hostName: 'Vy', matchRule: 'everyone', mode: 'eat-out' });
    const guest = await svc.join(host.code, 'Sam');
    await expect(svc.start(host.code, host.memberId)).rejects.toThrow('Pick where to eat first');
    await expect(svc.setPlace(host.code, guest.memberId, AREA)).rejects.toThrow('Only the host');
    await svc.setPlace(host.code, host.memberId, AREA);
    expect((await svc.view(host.code)).place).toEqual({
      label: 'Testville',
      radiusKm: 3,
      openNow: true,
    });
  });

  it('never shows coordinates, and rounds them to ~1 km before keeping them', async () => {
    const { svc } = service();
    const host = await svc.create({ hostName: 'Vy', matchRule: 'everyone', mode: 'eat-out' });
    const { SessionPlaceSchema } = await import('@yumanimous/shared');
    const precise = SessionPlaceSchema.parse({
      where: { kind: 'coords', lat: 40.712776, lng: -74.005974 },
    });
    expect(precise.where).toEqual({ kind: 'coords', lat: 40.71, lng: -74.01 });
    await svc.setPlace(host.code, host.memberId, precise);
    expect(JSON.stringify(await svc.view(host.code))).not.toContain('40.71');
  });

  it('builds a deck of nearby places with the group’s hard rules as filters', async () => {
    const { svc, calls } = service();
    const host = await svc.create({ hostName: 'Vy', matchRule: 'everyone', mode: 'eat-out' });
    await svc.setPreferences(host.code, host.memberId, {
      ...emptyPreferences(),
      diets: ['vegan'],
      maxPrice: 2,
      cuisinesLiked: ['Thai'],
    });
    await svc.setPlace(host.code, host.memberId, AREA);
    await svc.start(host.code, host.memberId);

    const view = await svc.view(host.code);
    // Place 2 doesn't serve vegetarian food: enforced by code, whatever Google sent.
    expect(view.deck.map((c) => c.id)).not.toContain('gplace:Fake2');
    expect(view.deck[0]?.tags[0]).toBe('Thai'); // Liked cuisine ranks first.
    expect(view.deckFilters).toMatchObject({ diets: ['vegetarian'], maxPrice: 2 });
    const searches = calls.filter((c) => c.url.endsWith('places:searchText'));
    expect(searches).toHaveLength(2); // Thai, then anything nearby.
    expect(searches[0]!.body).toMatchObject({
      textQuery: 'Thai restaurants in Testville',
      openNow: true,
      priceLevels: ['PRICE_LEVEL_INEXPENSIVE', 'PRICE_LEVEL_MODERATE'],
    });
    // Vegan can't be checked at a restaurant: everyone is told to check.
    expect(JSON.stringify(view)).not.toContain('"uncovered":[{');
  });

  it('explains instead of building when today’s search budget is used up', async () => {
    const { svc, calls } = service(new InMemoryPlacesBudget({ search: 0, photo: 0, details: 0 }));
    const host = await svc.create({ hostName: 'Vy', matchRule: 'everyone', mode: 'eat-out' });
    await svc.setPlace(host.code, host.memberId, AREA);
    await expect(svc.start(host.code, host.memberId)).rejects.toThrow(/very busy today/);
    expect(calls).toHaveLength(0);
  });

  it('a match gets a summary card fetched once; photos are fetched once per card', async () => {
    const { svc, calls } = service();
    const host = await svc.create({ hostName: 'Vy', matchRule: 'everyone', mode: 'eat-out' });
    await svc.setPlace(host.code, host.memberId, AREA);
    await svc.start(host.code, host.memberId);
    const first = (await svc.view(host.code)).deck[0]!;

    await expect(svc.placeSummary(host.code, host.memberId, first.id)).rejects.toThrow(
      'Only a match',
    );
    await svc.swipe(host.code, host.memberId, { cardId: first.id, direction: 'like' });
    await Promise.all([
      svc.placeSummary(host.code, host.memberId, first.id),
      svc.placeSummary(host.code, host.memberId, first.id),
    ]);
    const view = await svc.view(host.code);
    expect(view.placeSummaries).toEqual([
      expect.objectContaining({
        cardId: first.id,
        address: '1 Example St, Testville',
        openNow: true,
      }),
    ]);
    expect(calls.filter((c) => c.url.includes('/places/Fake'))).toHaveLength(1);

    expect(await svc.photoUrl(host.code, first.id)).toBe('https://lh3.googleusercontent.com/p/x');
    expect(await svc.photoUrl(host.code, first.id)).toBe('https://lh3.googleusercontent.com/p/x');
    expect(calls.filter((c) => c.url.includes('/media?'))).toHaveLength(1);
    expect(await svc.photoUrl(host.code, 'gplace:NotInDeck')).toBeNull();
  });

  it('cook-in sessions can’t take a place, and eat-out needs the feature on', async () => {
    const { svc } = service();
    const cook = await svc.create({ hostName: 'Vy', matchRule: 'everyone' });
    await expect(svc.setPlace(cook.code, cook.memberId, AREA)).rejects.toThrow('cooking in');
    const plain = new SessionService({
      store: new InMemorySessionStore(),
      deckSource: { mode: 'cook-in', buildDeck: async () => [] },
    });
    await expect(
      plain.create({ hostName: 'Vy', matchRule: 'everyone', mode: 'eat-out' }),
    ).rejects.toThrow('isn’t available');
  });
});

describe('eat-out over HTTP and sockets', () => {
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  const sockets: Client[] = [];
  afterEach(async () => {
    for (const s of sockets.splice(0)) s.disconnect();
    await server?.close();
    server = undefined;
  });

  async function start(withPlaces = true) {
    server = await createServer({
      port: 0,
      ...(withPlaces ? { placesClient: fakeGoogle().client } : {}),
    });
    return server;
  }

  it('offers eat-out only when Places is configured', async () => {
    await start(false);
    expect(await (await fetch(`${server!.url}/api/modes`)).json()).toEqual({ modes: ['cook-in'] });
    await server!.close();
    await start(true);
    expect(await (await fetch(`${server!.url}/api/modes`)).json()).toEqual({
      modes: ['cook-in', 'eat-out'],
    });
  });

  it('sets the place over the socket, then serves card photos as redirects to Google', async () => {
    await start();
    const res = await fetch(`${server!.url}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName: 'Vy', mode: 'eat-out' }),
    });
    const host = (await res.json()) as Membership;
    const socket: Client = connect(server!.url, {
      auth: { code: host.code, token: host.token },
      transports: ['websocket'],
    });
    sockets.push(socket);
    await new Promise<SessionView>((resolve) => socket.once('session:state', resolve));

    const bad: AckResult = await socket.emitWithAck('session:place', {
      where: { kind: 'area', text: '<script>' },
    } as never);
    expect(bad.ok).toBe(false);
    expect((await socket.emitWithAck('session:place', AREA)).ok).toBe(true);
    expect((await socket.emitWithAck('session:start')).ok).toBe(true);

    const view = await server!.service.view(host.code);
    const card = view.deck[0]!;
    const photo = await fetch(
      `${server!.url}/api/sessions/${host.code}/photos/${encodeURIComponent(card.id)}`,
      { redirect: 'manual' },
    );
    expect(photo.status).toBe(302);
    expect(photo.headers.get('location')).toBe('https://lh3.googleusercontent.com/p/x');
    expect(photo.headers.get('cache-control')).toBe('private, max-age=1800');

    const odd = await fetch(`${server!.url}/api/sessions/${host.code}/photos/..%2F..%2Fx`);
    expect(odd.status).toBe(404);
  });
});
