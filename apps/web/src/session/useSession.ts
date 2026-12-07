import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  AckResult,
  ClientToServerEvents,
  DeckProgressStage,
  MemberPreferences,
  Membership,
  ServerToClientEvents,
  SessionPlace,
  SessionView,
  SwipeDirection,
} from '@yumanimous/shared';
import { API_URL } from '../lib/api';
import { clearIdentity } from '../lib/identity';

type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export type ConnectionStatus = 'connecting' | 'online' | 'reconnecting';
/** Why this member can no longer be in the session. */
export type EndReason = 'removed' | 'expired' | 'invalid-identity';

/**
 * One socket per session page. The server is the source of truth: every change
 * arrives as a full `session:state` snapshot. The only local state is the set of
 * swipes sent but not yet confirmed, so the deck advances instantly (optimistic UI).
 */
export function useSession(membership: Membership) {
  const { code, token } = membership;
  const socketRef = useRef<AppSocket | null>(null);
  const [view, setView] = useState<SessionView | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [ended, setEnded] = useState<EndReason | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [matchQueue, setMatchQueue] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** Where the AI deck build is ("scouting", …), while the host's Start runs. */
  const [deckProgress, setDeckProgress] = useState<DeckProgressStage | null>(null);
  /** A short, friendly message that isn't an error (e.g. the deck was re-ranked). */
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    // socket.io-client reconnects with backoff on its own; the same auth is resent,
    // so a dropped connection rejoins as the same member.
    const socket: AppSocket = io(API_URL || undefined, { auth: { code, token } });
    socketRef.current = socket;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const end = (reason: EndReason) => {
      clearIdentity(code);
      setEnded(reason);
      socket.disconnect();
    };

    socket.on('connect', () => setStatus('online'));
    socket.on('disconnect', (reason) => {
      setStatus('reconnecting');
      // A server restart or deploy closes sockets with "io server disconnect", which
      // socket.io deliberately doesn't retry. Sessions now survive restarts (Phase 3),
      // so retry. When the server means it (member removed), `session:ended` arrives
      // first and `end()` has already disconnected us, so this doesn't fire then.
      if (reason === 'io server disconnect') socket.connect();
    });
    socket.on('session:state', (next) => {
      setView(next);
      if (next.status === 'swiping') setDeckProgress(null);
    });
    socket.on('deck:progress', ({ stage }) => {
      if (stage === 'reranked') {
        setNotice('We reshuffled the rest of the deck based on how your group is swiping.');
      } else {
        setDeckProgress(stage);
      }
    });
    socket.on('session:match', ({ cardId }) => setMatchQueue((q) => [...q, cardId]));
    socket.on('session:ended', end);
    socket.on('connect_error', (err) => {
      // Auth failures are final (session gone, or this member was removed). Anything
      // else is a network problem, which socket.io keeps retrying.
      if (err.message === 'unauthorized') end('invalid-identity');
      // Too many connections from this network (the server refuses in middleware,
      // which socket.io doesn't retry on its own): try again a little later.
      if (err.message === 'rate_limited') {
        retry = setTimeout(() => socket.connect(), 15_000);
      }
    });

    return () => {
      clearTimeout(retry);
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [code, token]);

  const swipe = useCallback((cardId: string, direction: SwipeDirection) => {
    const socket = socketRef.current;
    if (!socket) return;
    setPending((p) => new Set(p).add(cardId));
    // While offline, socket.io buffers this and sends it after reconnecting.
    socket.emit('swipe', { cardId, direction }, (result: AckResult) => {
      setPending((p) => {
        const next = new Set(p);
        next.delete(cardId);
        return next;
      });
      if (!result.ok) setError(result.error);
    });
  }, []);

  const start = useCallback(async () => {
    const result = await socketRef.current?.emitWithAck('session:start');
    if (result && !result.ok) setError(result.error);
  }, []);

  /** Resolves true when saved, so the panel can show "Saved". */
  const setPreferences = useCallback(async (preferences: MemberPreferences) => {
    const result = await socketRef.current?.emitWithAck('preferences:set', preferences);
    if (result && !result.ok) setError(result.error);
    return result?.ok ?? false;
  }, []);

  const rebuild = useCallback(async () => {
    const result = await socketRef.current?.emitWithAck('session:rebuild');
    if (result && !result.ok) setError(result.error);
  }, []);

  /** Anyone, for a matched (or accepted) recipe. Progress arrives in the state. */
  const makeList = useCallback(async (cardId: string, servings: number) => {
    const result = await socketRef.current?.emitWithAck('shopping:create', { cardId, servings });
    if (result && !result.ok) setError(result.error);
  }, []);

  const toggleLine = useCallback(async (cardId: string, lineId: string, have: boolean) => {
    const result = await socketRef.current?.emitWithAck('shopping:toggle', {
      cardId,
      lineId,
      have,
    });
    if (result && !result.ok) setError(result.error);
  }, []);

  const setServings = useCallback(async (cardId: string, servings: number) => {
    const result = await socketRef.current?.emitWithAck('shopping:servings', { cardId, servings });
    if (result && !result.ok) setError(result.error);
  }, []);

  /** Host: start another round with a fresh deck that learns from this one. */
  const playAgain = useCallback(async () => {
    const result = await socketRef.current?.emitWithAck('session:replay');
    if (result && !result.ok) setError(result.error);
  }, []);

  /** Host, eat-out: where to look. Resolves true when saved. */
  const setPlace = useCallback(async (place: SessionPlace) => {
    const result = await socketRef.current?.emitWithAck('session:place', place);
    if (result && !result.ok) setError(result.error);
    return result?.ok ?? false;
  }, []);

  /** Anyone, eat-out: the "let's go" card for a matched restaurant (one Google call). */
  const loadPlaceSummary = useCallback(async (cardId: string) => {
    const result = await socketRef.current?.emitWithAck('place:summary', { cardId });
    if (result && !result.ok) setError(result.error);
  }, []);

  const acceptSuggestion = useCallback(async () => {
    const result = await socketRef.current?.emitWithAck('suggestion:accept');
    if (result && !result.ok) setError(result.error);
  }, []);

  const leave = useCallback(() => {
    socketRef.current?.emit('session:leave', () => {});
    clearIdentity(code);
    setEnded('removed');
  }, [code]);

  const dismissMatch = useCallback(() => setMatchQueue((q) => q.slice(1)), []);
  const clearError = useCallback(() => setError(null), []);
  const clearNotice = useCallback(() => setNotice(null), []);

  return {
    view,
    status,
    ended,
    pending,
    currentMatch: matchQueue[0] ?? null,
    error,
    deckProgress,
    notice,
    clearNotice,
    swipe,
    start,
    setPreferences,
    rebuild,
    makeList,
    toggleLine,
    setServings,
    acceptSuggestion,
    setPlace,
    loadPlaceSummary,
    playAgain,
    leave,
    dismissMatch,
    clearError,
  };
}
