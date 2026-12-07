import { useState } from 'react';
import {
  matchRules,
  type DeckProgressStage,
  type MemberPreferences,
  type SessionPlace,
  type SessionView,
} from '@yumanimous/shared';
import { GroupRules } from './GroupRules';
import { MemberList } from './MemberList';
import { PlacePanel } from './PlacePanel';
import { PreferencesPanel } from './PreferencesPanel';
import ui from '../ui/ui.module.css';
import styles from './Lobby.module.css';

interface LobbyProps {
  view: SessionView;
  myId: string;
  onStart: () => Promise<void>;
  onSavePreferences: (preferences: MemberPreferences) => Promise<boolean>;
  /** Eat-out only: the host's "where". */
  onSetPlace: (place: SessionPlace) => Promise<boolean>;
  /** Live AI deck-building stage, shown to everyone while the host's Start runs. */
  deckProgress?: DeckProgressStage | null;
}

const PROGRESS_TEXT: Record<DeckProgressStage, string> = {
  scouting: 'Scouting recipes for your group…',
  curating: 'Picking dishes everyone will like…',
  writing: 'Writing the cards…',
  reranked: '',
};

/** Waiting room: share the link, watch friends arrive, host taps Start. */
export function Lobby({
  view,
  myId,
  onStart,
  onSavePreferences,
  onSetPlace,
  deckProgress,
}: LobbyProps) {
  const me = view.members.find((m) => m.id === myId);
  const isHost = me?.isHost ?? false;
  const host = view.members.find((m) => m.isHost);
  // Starting fetches recipes for everyone's rules, which can take a second or two.
  const [starting, setStarting] = useState(false);
  const eatOut = view.mode === 'eat-out';
  const needsPlace = eatOut && !view.place;

  return (
    <div className={ui.page}>
      <section className={ui.panel} aria-labelledby="lobby-title">
        <h2 id="lobby-title" className={ui.heading}>
          Invite your group
        </h2>
        <p className={styles.code} aria-label={`Session code ${view.code.split('').join(' ')}`}>
          {view.code}
        </p>
        <ShareButton code={view.code} />
        <p className={ui.muted}>
          {matchRules[view.matchRule].label}: {matchRules[view.matchRule].description}
        </p>
      </section>

      <section className={ui.panel} aria-labelledby="members-title">
        <h2 id="members-title" className={ui.heading}>
          Here so far ({view.members.length})
        </h2>
        <MemberList view={view} myId={myId} />
      </section>

      {eatOut && <PlacePanel view={view} isHost={isHost} onSave={onSetPlace} />}
      <PreferencesPanel saved={me?.preferences ?? null} onSave={onSavePreferences} />
      <GroupRules view={view} />

      {deckProgress && (
        <p className={ui.muted} role="status" aria-live="polite">
          {PROGRESS_TEXT[deckProgress]}
        </p>
      )}

      {isHost ? (
        <button
          type="button"
          className={ui.primary}
          disabled={starting || needsPlace}
          onClick={async () => {
            setStarting(true);
            await onStart();
            setStarting(false);
          }}
        >
          {needsPlace
            ? 'Pick where to eat first'
            : starting
              ? eatOut
                ? 'Finding restaurants…'
                : 'Finding recipes…'
              : view.members.length === 1
                ? 'Start anyway'
                : 'Start swiping'}
        </button>
      ) : (
        <p className={ui.muted}>Waiting for {host?.name ?? 'the host'} to start…</p>
      )}
    </div>
  );
}

/** Native share sheet on phones (straight into the group chat), clipboard elsewhere. */
function ShareButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const url = `${window.location.origin}/s/${code}`;

  async function share() {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Yumanimous', text: 'Help pick dinner!', url });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return; // User closed it.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this link:', url);
    }
  }

  return (
    <button type="button" className={ui.secondary} onClick={share}>
      {copied ? 'Link copied!' : 'Share link'}
    </button>
  );
}
