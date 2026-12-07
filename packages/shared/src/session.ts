import { z } from 'zod';
import { CardSchema } from './card.js';
import { PlaceSummarySchema, ShoppingListSchema, SuggestionSchema } from './followUps.js';
import { MatchRuleIdSchema } from './matchRules.js';
import { GuestNameSchema, MemberIdSchema, MemberSchema } from './member.js';
import { AttributedRuleSchema, HardFiltersSchema } from './preferences.js';
import { SwipeSchema } from './swipe.js';

/**
 * Session codes skip look-alike characters (0/O, 1/I/L) because people read them
 * aloud or type them from a screenshot. 31 symbols ^ 6 = ~887 million codes.
 */
export const SESSION_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const SESSION_CODE_LENGTH = 6;
export const MAX_MEMBERS = 10;

export const SessionCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$/, 'Codes are 6 letters and numbers');

export type SessionCode = z.infer<typeof SessionCodeSchema>;

/** cook-in: recipe cards, then a shopping list. eat-out: nearby restaurants, then a summary card. */
export const SessionModeSchema = z.enum(['cook-in', 'eat-out']);
export type SessionMode = z.infer<typeof SessionModeSchema>;

/**
 * Where an eat-out session looks for restaurants, as the host sets it. Coordinates
 * are rounded to 2 decimals (~1 km) in the browser, and again here, so a precise
 * location is never sent or stored. An area is plain words ("Williamsburg, Brooklyn").
 */
const round2 = (n: number) => Math.round(n * 100) / 100;
export const SessionPlaceSchema = z.object({
  where: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('coords'),
      lat: z.number().min(-90).max(90).transform(round2),
      lng: z.number().min(-180).max(180).transform(round2),
    }),
    z.object({
      kind: z.literal('area'),
      text: z
        .string()
        .trim()
        .min(2, 'Type a neighborhood or city')
        .max(60, 'Keep it under 60 characters')
        .regex(/^[\p{L}\p{N} ,.'&-]+$/u, 'Letters, numbers and commas only'),
    }),
  ]),
  radiusKm: z.union([z.literal(1), z.literal(3), z.literal(5)]).default(3),
  openNow: z.boolean().default(true),
});

export type SessionPlace = z.infer<typeof SessionPlaceSchema>;

/** What every member sees: never the coordinates. */
export const PlaceLabelSchema = z.object({
  label: z.string(),
  radiusKm: z.number().int(),
  openNow: z.boolean(),
});

export type PlaceLabel = z.infer<typeof PlaceLabelSchema>;

export function placeLabel(place: SessionPlace): PlaceLabel {
  return {
    label: place.where.kind === 'area' ? place.where.text : "Near the host's location",
    radiusKm: place.radiusKm,
    openNow: place.openNow,
  };
}

/** lobby: waiting for the host to start. swiping: deck is live (late joiners welcome). */
export const SessionStatusSchema = z.enum(['lobby', 'swiping']);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const MatchSchema = z.object({
  cardId: z.string(),
  matchedAt: z.number().int(),
});

export type Match = z.infer<typeof MatchSchema>;

/**
 * The full session as every member sees it. The server broadcasts this whole
 * object after each change: at <= 10 members and a small deck it's a few KB, and
 * clients can never drift out of sync the way they could with deltas.
 */
export const SessionViewSchema = z.object({
  code: SessionCodeSchema,
  mode: SessionModeSchema,
  matchRule: MatchRuleIdSchema,
  status: SessionStatusSchema,
  deck: z.array(CardSchema),
  members: z.array(MemberSchema),
  swipes: z.array(SwipeSchema),
  /** Sticky: once a card matches it stays matched, in the order matches happened. */
  matches: z.array(MatchSchema),
  /** True once every current member has swiped every card. */
  finished: z.boolean(),
  /** The hard filters the current deck was built with (null in the lobby). */
  deckFilters: HardFiltersSchema.nullable(),
  /**
   * Members' hard rules the current deck was NOT filtered for, e.g. a late joiner's
   * peanut allergy. Shown as a warning; the host can rebuild the deck.
   */
  uncovered: z.array(AttributedRuleSchema),
  /** Shopping lists made for matched (or accepted) recipes, one per card. */
  shoppingLists: z.array(ShoppingListSchema),
  /**
   * The mediator's compromise when everyone finished and nothing matched. null until
   * it has been worked out (and in every other case).
   */
  suggestion: SuggestionSchema.nullable(),
  /** True while the mediator is working on a suggestion. */
  mediating: z.boolean(),
  /** Phase 8: which round this is (1 until the host taps "Play again"). */
  round: z.number().int().positive(),
  /** The round is decided (a match or an accepted compromise) or everyone finished. */
  canPlayAgain: z.boolean(),
  /** Phase 10, eat-out: where the group is looking (never coordinates); null if unset. */
  place: PlaceLabelSchema.nullable(),
  /** Phase 10, eat-out: one summary card per matched (or accepted) restaurant. */
  placeSummaries: z.array(PlaceSummarySchema),
});

export type SessionView = z.infer<typeof SessionViewSchema>;

// ---- REST contract ----

export const CreateSessionRequestSchema = z.object({
  hostName: GuestNameSchema,
  matchRule: MatchRuleIdSchema.default('everyone'),
  mode: SessionModeSchema.default('cook-in'),
});

export type CreateSessionRequest = z.input<typeof CreateSessionRequestSchema>;

export const JoinSessionRequestSchema = z.object({
  name: GuestNameSchema,
});

export type JoinSessionRequest = z.infer<typeof JoinSessionRequestSchema>;

/** Returned once, to the person who created or joined. The token is their rejoin key. */
export const MembershipSchema = z.object({
  code: SessionCodeSchema,
  memberId: MemberIdSchema,
  token: z.string().min(32).max(128),
});

export type Membership = z.infer<typeof MembershipSchema>;

/** What someone sees on the join screen before they pick a name. */
export const SessionPreviewSchema = z.object({
  code: SessionCodeSchema,
  mode: SessionModeSchema,
  matchRule: MatchRuleIdSchema,
  status: SessionStatusSchema,
  hostName: GuestNameSchema,
  memberCount: z.number().int(),
  full: z.boolean(),
});

export type SessionPreview = z.infer<typeof SessionPreviewSchema>;

export const ApiErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;
