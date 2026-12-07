import { marketGet } from './schwab';
import { addCalendarDays } from './dates';

export type Tone = 'risk-on' | 'risk-off' | 'mixed' | 'quiet';
export type RowTone = 'risk-on' | 'risk-off' | 'watch' | 'neutral';
export type NewsTone = 'bullish' | 'bearish' | 'neutral';

export type ContextRow = {
  label: string;
  tone: RowTone;
  text: string;
};

export type Headline = {
  title: string;
  url: string;
  source: string;
  time: string;
  summary: string | null;
  tone: NewsTone;
  tags: string[];
};

export type MarketContext = {
  asOf: string;
  tone: Tone;
  summary: string;
  rows: ContextRow[];
  headlines: Headline[];
};

const CALENDAR = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';

const TOPICS: { tag: string; weight: number; words: string[] }[] = [
  { tag: 'Fed', weight: 6, words: ['fed', 'fomc', 'powell', 'rate hike', 'rate cut', 'federal reserve'] },
  { tag: 'Jobs', weight: 6, words: ['payroll', 'jobs report', 'nonfarm', 'unemployment', 'jobless'] },
  { tag: 'Inflation', weight: 6, words: ['cpi', 'pce', 'inflation'] },
  { tag: 'Rates', weight: 5, words: ['yield', 'treasury', 'bond yield', '10-year', '10 year'] },
  { tag: 'Tech', weight: 4, words: ['nvidia', 'nasdaq', 'openai', 'semiconductor', 'apple', 'microsoft'] },
  { tag: 'Futures', weight: 4, words: ['s&p', 'futures', 'dow', 'wall street', 'stock market'] },
  { tag: 'Oil', weight: 3, words: ['crude', 'opec', 'oil price', 'wti'] },
];

function nyParts(ms: number) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    minutes: Number(pick('hour')) * 60 + Number(pick('minute')),
    label: `${pick('month')}/${pick('day')} ${pick('hour')}:${pick('minute')} ET`,
  };
}

function num(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function positive(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = num(value);
    if (parsed != null && parsed > 0) return parsed;
  }
  return null;
}

function px(value: number, digits = 2): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function signedPct(value: number): string {
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
}

function nodeFor(body: any, symbol: string): any {
  if (!body || typeof body !== 'object') return null;
  if (body[symbol]) return body[symbol];
  const wanted = symbol.replace(/^\//, '').replace(/^\$/, '').toUpperCase();
  const key = Object.keys(body).find((item) => {
    if (item === 'errors') return false;
    const product = String(body[item]?.reference?.product || '').replace(/^\//, '').toUpperCase();
    const bare = item.replace(/^\//, '').replace(/^\$/, '').toUpperCase();
    return bare === wanted || product === wanted || (symbol.startsWith('/') && item.toUpperCase().startsWith(symbol.toUpperCase()));
  });
  return key ? body[key] : null;
}

type Snap = {
  last: number | null;
  close: number | null;
  settle: number | null;
  high: number | null;
  low: number | null;
  pct: number | null;
  status: string;
  time: number | null;
};

function snap(node: any, yieldIndex = false): Snap {
  const quote = node?.quote ?? {};
  const reference = node?.reference ?? {};
  const last = positive(quote.lastPrice, quote.mark);
  const close = positive(quote.closePrice);
  const settle = positive(reference.futureSettlementPrice, quote.closePrice);
  const reported = num(quote.netPercentChange);
  let pct = reported;
  const base = settle ?? close;
  if (pct == null && last != null && base != null && base > 0) pct = ((last - base) / base) * 100;
  if (String(quote.securityStatus) === 'Unknown' && pct != null && Math.abs(pct) > 5) pct = null;
  const scale = yieldIndex ? 0.1 : 1;
  return {
    last: last == null ? null : last * scale,
    close: close == null ? null : close * scale,
    settle: settle == null ? null : settle * scale,
    high: positive(quote.highPrice) == null ? null : positive(quote.highPrice)! * scale,
    low: positive(quote.lowPrice) == null ? null : positive(quote.lowPrice)! * scale,
    pct,
    status: String(quote.securityStatus || ''),
    time: num(quote.tradeTime) ?? num(quote.quoteTime),
  };
}

function sessionBars(candles: any[], accept: (date: string, minutes: number) => boolean) {
  const bars: { ms: number; high: number; low: number; close: number; volume: number }[] = [];
  for (const candle of candles) {
    const ms = Number(candle.datetime);
    if (!Number.isFinite(ms)) continue;
    const when = nyParts(ms);
    if (!accept(when.date, when.minutes)) continue;
    const high = num(candle.high);
    const low = num(candle.low);
    const close = num(candle.close);
    const volume = num(candle.volume) ?? 0;
    if (high == null || low == null || close == null) continue;
    bars.push({ ms, high, low, close, volume });
  }
  return bars;
}

function stats(bars: { high: number; low: number; close: number; volume: number }[]) {
  let high: number | null = null;
  let low: number | null = null;
  let volume = 0;
  let weighted = 0;
  for (const bar of bars) {
    high = high == null ? bar.high : Math.max(high, bar.high);
    low = low == null ? bar.low : Math.min(low, bar.low);
    if (bar.volume > 0) {
      weighted += ((bar.high + bar.low + bar.close) / 3) * bar.volume;
      volume += bar.volume;
    }
  }
  return {
    high,
    low,
    vwap: volume > 0 ? weighted / volume : null,
    volume,
  };
}

function atr14(candles: any[]): number | null {
  const rows = candles
    .map((candle) => ({ high: num(candle.high), low: num(candle.low), close: num(candle.close) }))
    .filter((row): row is { high: number; low: number; close: number } => row.high != null && row.low != null && row.close != null);
  const ranges: number[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const previous = rows[i - 1].close;
    ranges.push(Math.max(rows[i].high - rows[i].low, Math.abs(rows[i].high - previous), Math.abs(rows[i].low - previous)));
  }
  const window = ranges.slice(-14);
  if (!window.length) return null;
  return window.reduce((sum, value) => sum + value, 0) / window.length;
}

type CalendarEvent = { title: string; date: string; impact: string; forecast: string; previous: string };

let cachedEvents: { at: number; text: string } | null = null;

async function calendarEvents(now: number): Promise<string | null> {
  if (cachedEvents && Date.now() - cachedEvents.at < 15 * 60 * 1000) return cachedEvents.text;
  try {
    const load = () => fetch(CALENDAR, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json', 'User-Agent': 'swing-advisor' },
    });
    let response = await load();
    if (response.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      response = await load();
    }
    if (!response.ok) return cachedEvents?.text ?? null;
    const body = await response.json();
    if (!Array.isArray(body)) return null;
    const upcoming = (body as any[])
      .filter((event) => event?.country === 'USD' && event?.impact === 'High' && typeof event.date === 'string')
      .map((event): CalendarEvent => ({
        title: String(event.title),
        date: event.date,
        impact: String(event.impact),
        forecast: event.forecast ? String(event.forecast) : '',
        previous: event.previous ? String(event.previous) : '',
      }))
      .filter((event) => new Date(event.date).getTime() >= now - 60 * 60 * 1000)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const groups = new Map<string, CalendarEvent[]>();
    for (const event of upcoming) {
      const key = event.date.slice(0, 13);
      groups.set(key, [...(groups.get(key) || []), event]);
    }
    const lines = [...groups.values()].slice(0, 2).map((group) => {
      const when = nyParts(new Date(group[0].date).getTime()).label;
      const label = group.some((event) => /fomc|federal funds/i.test(event.title))
        ? 'FOMC'
        : group.some((event) => /cpi/i.test(event.title))
          ? 'CPI'
          : group.map((event) => event.title).slice(0, 3).join(', ');
      const lead = group.find((event) => /funds rate|cpi m\/m$/i.test(event.title) && event.forecast)
        || group.find((event) => event.forecast);
      const forecast = lead?.forecast
        ? ` ${lead.title} forecast ${lead.forecast}${lead.previous ? `, previous ${lead.previous}` : ''}.`
        : '';
      return `${when} ${label}.${forecast}`;
    });
    const text = lines.length ? lines.join(' ') : 'No high-impact US release left on this week’s calendar.';
    cachedEvents = { at: Date.now(), text };
    return text;
  } catch {
    return null;
  }
}

function scoreArticle(title: string, summary: string) {
  const hay = `${title} ${summary}`.toLowerCase();
  if (/how to|could turn \$|buy the dip|billionaire|coaches council|autocallable|price target/.test(hay)) {
    return { score: 0, tags: [] as string[], tone: 'neutral' as NewsTone };
  }
  const tags: string[] = [];
  let score = 0;
  for (const topic of TOPICS) {
    if (topic.words.some((word) => hay.includes(word))) {
      tags.push(topic.tag);
      score += topic.weight;
    }
  }
  let tone: NewsTone = 'neutral';
  const bear = /drop|falls?|fear|selloff|sell-off|hike|tumble|slumps?|sinks?|slides?|plunge|warning|lost jobs|lower/.test(hay);
  const bull = /rally|gains?|beats?|rises?|surge|record high|cuts rates/.test(hay);
  if (bear && !bull) tone = 'bearish';
  if (bull && !bear) tone = 'bullish';
  return { score, tags: tags.slice(0, 2), tone };
}

async function news(): Promise<Headline[]> {
  const key = process.env.FINNHUB_API_KEY;
  if (!key) return [];
  try {
    const response = await fetch(`https://finnhub.io/api/v1/news?category=general&token=${key}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return [];
    const body = await response.json();
    if (!Array.isArray(body)) return [];
    const seen = new Set<string>();
    const ranked = body.flatMap((article) => {
      const title = String(article?.headline || '').trim();
      const url = String(article?.url || '');
      const summary = String(article?.summary || '').trim();
      if (!title || !url.startsWith('http')) return [];
      let host = '';
      try { host = new URL(url).host; } catch { return []; }
      if (/news\.google\.com|finnhub\.io|globenewswire\.com|prnewswire\.com/.test(host)) return [];
      const keyTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (seen.has(keyTitle)) return [];
      seen.add(keyTitle);
      const scored = scoreArticle(title, '');
      if (scored.score < 4) return [];
      const sourceBonus = /cnbc|reuters|bloomberg|wsj|marketwatch|barrons|ft\.com|apnews/.test(host) ? 2 : 0;
      const when = num(article.datetime);
      return [{
        title,
        url,
        source: String(article.source || host),
        time: when ? nyParts(when * 1000).label : '',
        summary: summary && summary !== title ? summary.slice(0, 180) : null,
        tone: scored.tone,
        tags: scored.tags,
        rank: scored.score + sourceBonus,
      }];
    });
    return ranked
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 4)
      .map(({ rank: _rank, ...headline }) => headline);
  } catch {
    return [];
  }
}

export async function buildMarketContext(userId: string): Promise<MarketContext> {
  const now = Date.now();
  const clock = nyParts(now);
  let quotes: any = null;
  let minute: any[] = [];
  let daily: any[] = [];
  try {
    const [quoteBody, minuteBody, dailyBody] = await Promise.all([
      marketGet(userId, '/quotes', { symbols: '/ES,/NQ,$VIX,$TNX,$SPX,$N225,$DAX,$HSI' }),
      marketGet(userId, '/pricehistory', {
        symbol: '/ES',
        periodType: 'day',
        period: '5',
        frequencyType: 'minute',
        frequency: '1',
        needExtendedHoursData: 'true',
      }),
      marketGet(userId, '/pricehistory', {
        symbol: '/ES',
        periodType: 'month',
        period: '1',
        frequencyType: 'daily',
        frequency: '1',
      }),
    ]);
    quotes = quoteBody;
    minute = Array.isArray(minuteBody?.candles) ? minuteBody.candles : [];
    daily = Array.isArray(dailyBody?.candles) ? dailyBody.candles : [];
  } catch {
    quotes = null;
  }

  const [events, headlines] = await Promise.all([calendarEvents(now), news()]);
  const rows: ContextRow[] = [];
  const es = snap(nodeFor(quotes, '/ES'));
  const nq = snap(nodeFor(quotes, '/NQ'));
  const vix = snap(nodeFor(quotes, '$VIX'));
  const tnx = snap(nodeFor(quotes, '$TNX'), true);
  const spx = snap(nodeFor(quotes, '$SPX'));
  const nikkei = snap(nodeFor(quotes, '$N225'));
  const dax = snap(nodeFor(quotes, '$DAX'));
  const hsi = snap(nodeFor(quotes, '$HSI'));
  const range = atr14(daily);

  const overnightDate = clock.minutes >= 18 * 60 ? clock.date : addCalendarDays(clock.date, -1);
  const overnight = sessionBars(minute, (date, minutes) => {
    if (minutes >= 18 * 60) return date === overnightDate;
    if (minutes < 9 * 60 + 30) return date === addCalendarDays(overnightDate, 1);
    return false;
  });
  const rthDates = [...new Set(minute.map((candle) => nyParts(Number(candle.datetime)).date))]
    .filter((date) => minute.some((candle) => {
      const when = nyParts(Number(candle.datetime));
      return when.date === date && when.minutes >= 9 * 60 + 30 && when.minutes < 16 * 60;
    }))
    .sort();
  const priorRthDate = rthDates.filter((date) => date < clock.date || (date === clock.date && clock.minutes >= 16 * 60)).at(-1) ?? null;
  const rth = priorRthDate
    ? sessionBars(minute, (date, minutes) => date === priorRthDate && minutes >= 9 * 60 + 30 && minutes < 16 * 60)
    : [];
  const rthStats = stats(rth);

  if (overnight.length) {
    const book = stats(overnight);
    const low = overnight.reduce((best, bar) => (bar.low < best.low ? bar : best), overnight[0]);
    const first = overnight[0];
    const last = overnight[overnight.length - 1];
    const width = book.high != null && book.low != null ? book.high - book.low : null;
    const versus = width != null && range ? ` (${(width / range).toFixed(2)}× ATR14 ${px(range)})` : '';
    rows.push({
      label: 'Overnight',
      tone: 'neutral',
      text: `ES ${px(first.close)} at ${nyParts(first.ms).label} → ${px(low.low)} low at ${nyParts(low.ms).label} → ${px(last.close)} at ${nyParts(last.ms).label}. ON range ${width == null ? '—' : px(width)}${versus}, ON VWAP ${book.vwap == null ? '—' : px(book.vwap)}, ${Math.round(book.volume).toLocaleString('en-US')} contracts.`,
    });
  } else if (rthStats.high != null && rthStats.low != null) {
    rows.push({
      label: 'Overnight',
      tone: 'neutral',
      text: `ES futures are closed until 18:00 ET. Prior RTH ${priorRthDate ? `${priorRthDate.slice(5, 7)}/${priorRthDate.slice(8)}` : ''} high ${px(rthStats.high)}, low ${px(rthStats.low)}, VWAP ${rthStats.vwap == null ? '—' : px(rthStats.vwap)}${rthStats.volume > 0 ? ` on ${Math.round(rthStats.volume).toLocaleString('en-US')} contracts` : ''}.`,
    });
  }

  if (events) rows.push({ label: 'Events', tone: 'watch', text: events });

  if (es.last != null && nq.last != null && es.pct != null && nq.pct != null) {
    const gap = nq.pct - es.pct;
    const lead = Math.abs(gap) >= 0.4
      ? gap < 0 ? ' Tech is leading the move down.' : ' Tech is leading the move up.'
      : ' Neither book is leading.';
    const tone: RowTone = es.pct <= -0.3 && nq.pct <= -0.3 ? 'risk-off' : es.pct >= 0.3 && nq.pct >= 0.3 ? 'risk-on' : 'neutral';
    rows.push({
      label: 'ES vs NQ',
      tone,
      text: `ES ${px(es.last)} is ${signedPct(es.pct)} vs its ${px(es.settle ?? es.close ?? es.last)} settle. NQ ${px(nq.last, 2)} is ${signedPct(nq.pct)} vs its ${px(nq.settle ?? nq.close ?? nq.last)} settle.${lead}`,
    });
  }

  if (vix.last != null || tnx.last != null) {
    const vixText = vix.last == null
      ? null
      : `VIX ${vix.last.toFixed(2)}${vix.pct == null || Math.abs(vix.pct) < 0.05 ? ' unchanged vs the prior close' : ` ${signedPct(vix.pct)} vs ${vix.close?.toFixed(2) ?? 'the prior close'}`}`;
    const rateText = tnx.last == null ? null : `US 10Y ${tnx.last.toFixed(3)}%${tnx.pct != null && Math.abs(tnx.pct) >= 0.05 ? ` (${signedPct(tnx.pct)} vs prior)` : ''}`;
    const tone: RowTone = (vix.pct ?? 0) >= 3 ? 'risk-off' : (vix.pct ?? 0) <= -3 ? 'risk-on' : 'neutral';
    rows.push({
      label: 'Vol / rates',
      tone,
      text: [vixText, rateText].filter(Boolean).join('. ') + '.',
    });
  }

  const world = [
    nikkei.last != null ? `Nikkei ${px(nikkei.last)}${nikkei.pct != null && Math.abs(nikkei.pct) >= 0.15 ? ` ${signedPct(nikkei.pct)}` : ' flat'}` : null,
    hsi.last != null && hsi.pct != null ? `HSI ${signedPct(hsi.pct)}` : null,
    dax.last != null ? `DAX ${dax.pct != null && Math.abs(dax.pct) >= 0.15 ? signedPct(dax.pct) : 'flat'}` : null,
  ].filter(Boolean);
  if (world.length) {
    const moves = [nikkei.pct, hsi.pct, dax.pct].filter((value): value is number => value != null && Math.abs(value) >= 0.15);
    const tone: RowTone = moves.length && moves.every((value) => value <= -1) ? 'risk-off' : moves.length && moves.every((value) => value >= 1) ? 'risk-on' : 'neutral';
    rows.push({ label: 'World', tone, text: `${world.join(' · ')}.` });
  }

  if (spx.close != null || es.settle != null || rthStats.vwap != null) {
    const parts = [
      spx.close != null ? `SPX prior close ${px(spx.close)}` : null,
      spx.high != null && spx.low != null ? `high ${px(spx.high)}, low ${px(spx.low)}` : null,
      es.settle != null ? `ES prior settle ${px(es.settle)}` : null,
      rthStats.vwap != null ? `prior RTH VWAP ${px(rthStats.vwap)}${rthStats.volume > 0 ? ` on ${Math.round(rthStats.volume).toLocaleString('en-US')} contracts` : ''}` : null,
    ].filter(Boolean);
    rows.push({ label: 'Structure', tone: 'neutral', text: `${parts.join(', ')}.` });
  }

  const esPct = es.pct ?? 0;
  const nqPct = nq.pct ?? 0;
  const vixPct = vix.pct ?? 0;
  let tone: Tone = 'mixed';
  let summary = 'Quotes are split. Read the rows before leaning on one print.';
  if (Math.abs(esPct) < 0.15 && Math.abs(nqPct) < 0.15 && Math.abs(vixPct) < 1) {
    tone = 'quiet';
    summary = 'ES, NQ, and VIX are barely changed. The quote is not leaning on the next open yet.';
  } else if ((esPct <= -0.3 && nqPct <= -0.3) || vixPct >= 3) {
    tone = 'risk-off';
    summary = 'Futures are offered or volatility is up. The tape is leaning risk-off.';
  } else if ((esPct >= 0.3 && nqPct >= 0.3) || vixPct <= -3) {
    tone = 'risk-on';
    summary = 'Futures are bid or volatility is down. The tape is leaning risk-on.';
  }

  const asOf = es.time ? nyParts(es.time).label : clock.label;
  return { asOf, tone, summary, rows, headlines };
}
