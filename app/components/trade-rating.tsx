'use client';

import { ratingLabel, tradeRating } from '@/lib/trade-rating';

export function TradeRatingStars({ value }: { value: number | null | undefined }) {
  const rating = tradeRating(value);
  if (rating == null) return null;
  return (
    <span className="tracking-tight" title={`${rating} stars · ${ratingLabel(rating)}`}>
      {'⭐'.repeat(rating)}
    </span>
  );
}

export function TradeRatingPicker({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (rating: number | null) => void;
}) {
  const rating = tradeRating(value);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => onChange(null)}
        className="text-sm text-text-muted hover:text-text-primary"
      >
        Clear rating
      </button>
      <div className="flex items-center gap-0.5" role="group" aria-label="Setup rating">
        {[1, 2, 3, 4, 5].map((n) => {
          const filled = rating != null && n <= rating;
          return (
            <button
              key={n}
              type="button"
              aria-label={`${n} star${n === 1 ? '' : 's'}${n >= 3 ? ` · ${ratingLabel(n)}` : ''}`}
              aria-pressed={filled}
              onClick={() => onChange(n)}
              className={`px-0.5 text-xl leading-none ${filled ? '' : 'text-text-muted'}`}
            >
              {filled ? '⭐' : '☆'}
            </button>
          );
        })}
      </div>
      <span className="text-sm text-text-muted">
        {rating == null ? 'No rating' : `${rating} · ${ratingLabel(rating)}`}
      </span>
    </div>
  );
}
