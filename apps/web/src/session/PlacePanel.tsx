import { useState, type FormEvent } from 'react';
import { SessionPlaceSchema, type SessionPlace, type SessionView } from '@yumanimous/shared';
import ui from '../ui/ui.module.css';

const RADII = [1, 3, 5] as const;

/** Rounds to 2 decimals (~1 km) before anything leaves the phone. */
const round2 = (n: number) => Math.round(n * 100) / 100;

interface PlacePanelProps {
  view: SessionView;
  isHost: boolean;
  onSave: (place: SessionPlace) => Promise<boolean>;
}

/**
 * Eat-out: where to look for restaurants. The host picks an area by name or shares
 * their location (rounded to ~1 km in the browser; the server never sees more and
 * never shows it to anyone). Guests see the area's name, or "near the host".
 */
export function PlacePanel({ view, isHost, onSave }: PlacePanelProps) {
  const current = view.place;
  const [area, setArea] = useState('');
  const [radiusKm, setRadiusKm] = useState<1 | 3 | 5>((current?.radiusKm as 1 | 3 | 5) ?? 3);
  const [openNow, setOpenNow] = useState(current?.openNow ?? true);
  const [error, setError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  async function save(where: SessionPlace['where']) {
    const parsed = SessionPlaceSchema.safeParse({ where, radiusKm, openNow });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check the area');
    setError(null);
    await onSave(parsed.data);
  }

  function onSubmitArea(e: FormEvent) {
    e.preventDefault();
    void save({ kind: 'area', text: area });
  }

  function useMyLocation() {
    if (!('geolocation' in navigator)) {
      setError('This browser can’t share a location. Type an area instead.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        void save({
          kind: 'coords',
          lat: round2(pos.coords.latitude),
          lng: round2(pos.coords.longitude),
        });
      },
      () => {
        setLocating(false);
        setError('Location wasn’t shared. Type a neighborhood or city instead.');
      },
      // City-block accuracy is plenty, and quicker than waiting for GPS.
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  }

  const summary = current
    ? `${current.label} · within ${current.radiusKm} km${current.openNow ? ' · open now' : ''}`
    : null;

  if (!isHost) {
    return (
      <section className={ui.panel} aria-labelledby="place-title">
        <h2 id="place-title" className={ui.heading}>
          Where
        </h2>
        <p className={ui.muted}>{summary ?? 'The host is choosing where to eat…'}</p>
      </section>
    );
  }

  return (
    <section className={ui.panel} aria-labelledby="place-title">
      <h2 id="place-title" className={ui.heading}>
        Where should we eat?
      </h2>
      {summary && (
        <p className={ui.muted} role="status">
          Looking: {summary}
        </p>
      )}

      <button type="button" className={ui.secondary} onClick={useMyLocation} disabled={locating}>
        {locating ? 'Finding you…' : 'Use my location'}
      </button>

      <form onSubmit={onSubmitArea} noValidate>
        <label className={ui.field}>
          Or type an area
          <input
            className={ui.input}
            value={area}
            onChange={(e) => setArea(e.target.value)}
            maxLength={60}
            placeholder="Williamsburg, Brooklyn"
            autoComplete="address-level2"
            enterKeyHint="done"
          />
        </label>
        <button type="submit" className={ui.secondary}>
          Use this area
        </button>
      </form>

      <fieldset className={ui.choices}>
        <legend className={ui.field}>How far?</legend>
        {RADII.map((km) => (
          <label key={km} className={ui.choice}>
            <input
              type="radio"
              name="radius"
              checked={radiusKm === km}
              onChange={() => setRadiusKm(km)}
            />
            <span className={ui.choiceTitle}>{km} km</span>
          </label>
        ))}
      </fieldset>
      <label className={ui.choice}>
        <input type="checkbox" checked={openNow} onChange={(e) => setOpenNow(e.target.checked)} />
        <span className={ui.choiceTitle}>Open now</span>
      </label>
      <p className={ui.muted}>Distance and “open now” apply when you next pick the area.</p>

      {error && (
        <p className={ui.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
