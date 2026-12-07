import { useEffect, useState } from 'react';
import { placeSummaryText, type Card, type PlaceSummary } from '@yumanimous/shared';
import { CardImage } from '../deck/CardImage';
import { copyText } from '../lib/copyText';
import ui from '../ui/ui.module.css';
import styles from './ShoppingList.module.css';

interface PlaceSummaryViewProps {
  card: Card;
  /** undefined while it's being fetched (once per card, shared by everyone). */
  summary: PlaceSummary | undefined;
  onBack: () => void;
}

/** Eat-out's "after the decision": where it is, whether it's open, and how to get there. */
export function PlaceSummaryView({ card, summary, onBack }: PlaceSummaryViewProps) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  useEffect(() => {
    if (copied !== 'yes') return;
    const timer = setTimeout(() => setCopied(null), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  // The card's own Maps link works even before (or without) the fresh details.
  const mapsUrl = summary?.mapsUrl ?? card.place?.mapsUrl;
  const facts = summary
    ? [
        summary.priceLevel ? '$'.repeat(summary.priceLevel) : null,
        summary.rating
          ? `★ ${summary.rating.toFixed(1)}${summary.ratingCount ? ` (${summary.ratingCount})` : ''}`
          : null,
      ].filter(Boolean)
    : [];

  return (
    <div className={ui.page}>
      <section className={ui.panel} aria-labelledby="place-summary-title">
        <div className={styles.header}>
          <h2 id="place-summary-title" className={ui.heading}>
            You’re going to…
          </h2>
          <button type="button" className={ui.textButton} onClick={onBack}>
            Back
          </button>
        </div>
        <CardImage card={card} />
        <p className={styles.recipe}>{summary?.name ?? card.title}</p>

        {!summary ? (
          <p className={ui.muted} role="status">
            Getting the details…
          </p>
        ) : (
          <>
            <p>{summary.address}</p>
            {summary.openNow !== null && (
              <p className={summary.openNow ? undefined : ui.error}>
                <strong>{summary.openNow ? 'Open now' : 'Closed right now'}</strong>
                {summary.todayHours && ` · ${summary.todayHours.replace(/^\w+day: /, 'Today: ')}`}
              </p>
            )}
            {facts.length > 0 && <p className={ui.muted}>{facts.join(' · ')}</p>}
          </>
        )}

        {mapsUrl && (
          <a className={ui.primary} href={mapsUrl} target="_blank" rel="noopener noreferrer">
            Open in Google Maps
          </a>
        )}
        {summary && (
          <button
            type="button"
            className={ui.secondary}
            onClick={async () =>
              setCopied((await copyText(placeSummaryText(summary))) ? 'yes' : 'failed')
            }
          >
            {copied === 'yes' ? 'Copied!' : 'Copy for group chat'}
          </button>
        )}
        {copied === 'failed' && (
          <p className={ui.error} role="alert">
            Couldn’t copy. Long-press the address to copy it instead.
          </p>
        )}
        <p className={ui.muted}>
          Details from <span translate="no">Google Maps</span>.
        </p>
      </section>
    </div>
  );
}
