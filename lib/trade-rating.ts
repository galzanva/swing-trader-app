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

/** Attach a star rating from the paste to the trade whose time matches that note. */
export function attachPasteRatings<T extends RatedTrade>(trades: T[], text: string): Array<T & { rating: number | null }> {
  const blocks: { time: string | null; rating: number | null }[] = [];
  let current: { time: string | null; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    blocks.push({ time: current.time, rating: ratingFromText(current.lines.join('\n')) });
    current = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*(?:T\d+[a-z]?\s+)?(\d{1,2}:\d{2})\b/);
    if (header && (/·/.test(line) || /^\s*T\d+/i.test(line) || /^\s*\d{1,2}:\d{2}\s*·/.test(line))) {
      flush();
      current = { time: clockKey(header[1]), lines: [line] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  flush();

  const used = new Set<number>();
  const only = trades.length === 1 ? ratingFromText(text) : null;

  return trades.map((trade) => {
    const time = clockKey(trade.entryTime);
    let fromBlock: number | null = null;
    if (time) {
      const index = blocks.findIndex((block, i) => !used.has(i) && block.time === time && block.rating != null);
      if (index >= 0) {
        used.add(index);
        fromBlock = blocks[index].rating;
      }
    }
    const rating = fromBlock ?? ratingFromText(trade.notes) ?? tradeRating(trade.rating) ?? only;
    return { ...trade, rating };
  });
}
