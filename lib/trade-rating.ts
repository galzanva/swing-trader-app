/** Optional setup rating. 5 is A+, 4 is A, 3 is B. Null means the trade was not rated. */

export function tradeRating(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 5) return null;
  return n;
}

export function ratingLabel(rating: number): string {
  if (rating === 5) return 'A+';
  if (rating === 4) return 'A';
  if (rating === 3) return 'B';
  return `${rating} star${rating === 1 ? '' : 's'}`;
}

export function goldenStars(rating: number): string {
  return '⭐'.repeat(rating);
}

const STAR = /[⭐★🌟]/u;

function starCount(text: string): number {
  let count = 0;
  for (const ch of text) {
    if (STAR.test(ch)) count += 1;
  }
  return count >= 1 && count <= 5 ? count : 0;
}

/** Read a rating from golden stars, or from an explicit "N stars" / "rating: N". */
export function ratingFromText(text: string | null | undefined): number | null {
  if (!text) return null;
  const labeled = text.match(/(?:rating|setup|grade)\s*[:\-]?\s*((?:[⭐★🌟]\uFE0F?\s*){1,5})/i);
  if (labeled) {
    const count = starCount(labeled[1]);
    if (count) return count;
  }
  const run = text.match(/(?:[⭐★🌟]\uFE0F?){3,5}/);
  if (run) {
    const count = starCount(run[0]);
    if (count) return count;
  }
  const stars = text.match(/\b([1-5])\s*stars?\b/i);
  if (stars) return Number(stars[1]);
  const numeric = text.match(/\brating\s*[:\-]?\s*([1-5])\b/i);
  if (numeric) return Number(numeric[1]);
  return null;
}

type RatedTrade = {
  entryTime: string | null;
  notes: string | null;
  rating?: number | null;
};

function clockKey(time: string | null | undefined): string | null {
  if (!time) return null;
  const match = time.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function minutesOf(time: string | null | undefined): number | null {
  const key = clockKey(time);
  if (!key) return null;
  const [hour, minute] = key.split(':').map(Number);
  return hour * 60 + minute;
}

function strategyKey(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase();
}

/** A fill can land after the note. Keep the note only when it is the nearby setup. */
function nearby(noteTime: string | null, tradeTime: string | null): number | null {
  const note = minutesOf(noteTime);
  const trade = minutesOf(tradeTime);
  if (note == null || trade == null) return null;
  const delta = trade - note;
  if (delta < -10 || delta > 90) return null;
  return Math.abs(delta);
}

function strategiesAgree(noteStrategy: string | null | undefined, tradeStrategy: string | null | undefined): boolean {
  const note = strategyKey(noteStrategy);
  const trade = strategyKey(tradeStrategy);
  if (!note || !trade) return true;
  return note === trade;
}

/** Attach a star rating from the paste to the trade for that note. Fill time may be a few minutes after the note. */
export function attachPasteRatings<T extends RatedTrade & { strategy?: string | null }>(trades: T[], text: string): Array<T & { rating: number | null }> {
  const blocks: { time: string | null; strategy: string | null; rating: number | null }[] = [];
  let current: { time: string | null; strategy: string | null; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    blocks.push({ time: current.time, strategy: current.strategy, rating: ratingFromText(current.lines.join('\n')) });
    current = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*(?:T\d+[a-z]?\s+)?(\d{1,2}:\d{2})\b/);
    if (header && (/·/.test(line) || /^\s*T\d+/i.test(line) || /^\s*\d{1,2}:\d{2}\s*·/.test(line))) {
      flush();
      const named = line.split('·')[1]?.trim() || null;
      current = { time: clockKey(header[1]), strategy: named, lines: [line] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  flush();

  const used = new Set<number>();
  const only = trades.length === 1 ? ratingFromText(text) : null;

  return trades.map((trade) => {
    let fromBlock: number | null = null;
    let best = -1;
    let bestGap = Infinity;
    blocks.forEach((block, index) => {
      if (used.has(index) || block.rating == null) return;
      if (!strategiesAgree(block.strategy, trade.strategy)) return;
      const exact = clockKey(trade.entryTime) != null && block.time === clockKey(trade.entryTime);
      const gap = exact ? 0 : nearby(block.time, trade.entryTime);
      if (gap == null) return;
      if (gap < bestGap) {
        bestGap = gap;
        best = index;
      }
    });
    if (best >= 0) {
      used.add(best);
      fromBlock = blocks[best].rating;
    }
    const rating = fromBlock ?? ratingFromText(trade.notes) ?? tradeRating(trade.rating) ?? only;
    return { ...trade, rating };
  });
}

export type SessionRatingNote = {
  date: string;
  time: string | null;
  strategy: string | null;
  rating: number | null;
};

/** When the paste dropped the stars, take the rating from the saved session note for that setup. */
export function attachSessionNoteRatings<T extends RatedTrade & { entryDate: string; strategy?: string | null }>(
  trades: T[],
  notes: SessionRatingNote[],
): Array<T & { rating: number | null }> {
  const used = new Set<number>();
  return trades.map((trade) => {
    const existing = tradeRating(trade.rating);
    if (existing != null) return { ...trade, rating: existing };
    let best = -1;
    let bestGap = Infinity;
    notes.forEach((note, index) => {
      if (used.has(index) || tradeRating(note.rating) == null) return;
      if (note.date !== trade.entryDate) return;
      if (!strategiesAgree(note.strategy, trade.strategy)) return;
      const gap = nearby(note.time, trade.entryTime);
      if (gap == null || gap >= bestGap) return;
      bestGap = gap;
      best = index;
    });
    if (best < 0) return { ...trade, rating: null };
    used.add(best);
    return { ...trade, rating: tradeRating(notes[best].rating) };
  });
}
