import { parseJournalFills, type JournalFill } from '@/lib/journal-fills';
import { accountCountFromNote, fundedAccountCount } from '@/lib/copy-accounts';
import { ratingFromText, tradeRating } from '@/lib/trade-rating';

/** Parse pasted journal dumps (CSV, pipe tables, MNQ session notes) into trade rows. */

export interface PasteTrade {
  ticker: string;
  direction: 'long' | 'short';
  tradeType: 'intraday' | 'swing';
  entryDate: string;
  exitDate: string | null;
  entryTime: string | null;
  exitTime: string | null;
  exit2Time: string | null;
  entryPrice: number;
  exitPrice: number | null;
  exit2Price: number | null;
  fills: JournalFill[] | null;
  qty: number | null;
  amount: number;
  profitLoss: number | null;
  returnPct: number | null;
  strategy: string | null;
  strategyId: string | null;
  notes: string | null;
  exitReason: 'hit_target' | 'stopped_out' | 'manual_exit' | 'time_exit' | null;
  broker: string;
  fundedAccounts: number;
  rating: number | null;
  holdingDays: number;
  isOpen: boolean;
  instrumentType: 'FUTURES' | 'EQUITY' | null;
}

export interface StrategyRef {
  id: string;
  name: string;
}

export interface BrokerRef {
  slug: string;
  name: string;
}

export interface ParseResult {
  trades: PasteTrade[];
  inferredBroker: string | null;
  defaultTicker: string | null;
  sessionNotes: string | null;
  parser: 'deterministic' | 'llm' | 'hybrid';
  warnings: string[];
}

const FUTURES_MULT: Record<string, number> = {
  MNQ: 2,
  MNQU: 2,
  MNQZ: 2,
  MES: 5,
  ES: 50,
  NQ: 20,
  MYM: 0.5,
  YM: 5,
  M2K: 0.5,
  RTY: 50,
};

const STRATEGY_ALIASES: Record<string, string> = {
  'lod reversal': 'LOD-A Reversal',
  'lod-a reversal': 'LOD-A Reversal',
  'lod-a': 'LOD-A Reversal',
  'hod-short': '[Bearish] HOD Reversal',
  'hod short': '[Bearish] HOD Reversal',
  'hod-short rejection': '[Bearish] HOD Reversal',
  'hod short rejection': '[Bearish] HOD Reversal',
  'micro pullback': 'Micro Pullback [Flag]',
  'micropb': 'Micro Pullback [Flag]',
  'origin zone reload': '[BULLISH] Origin Zone - Reload',
  'origin zone - reload': '[BULLISH] Origin Zone - Reload',
  'origin zone reload (bull)': '[BULLISH] Origin Zone - Reload',
  'origin demand reload': '[BULLISH] Origin Zone - Reload',
  'break & retest': '[Scalp] Break & Retest',
  'b&r': '[Scalp] Break & Retest',
  'heatmap reaction': '[OrderFlow] Heatmap Reaction',
  '[orderflow] heatmap reaction': '[OrderFlow] Heatmap Reaction',
  'model 1': '[Model 1]: Failed Extreme',
  'model 1 (attempt)': '[Model 1]: Failed Extreme',
  'model 1 attempt': '[Model 1]: Failed Extreme',
  'morning drive': 'Model 2: Demand/Supply Zone Retest',
  'morning drive - continuation': 'Model 2: Demand/Supply Zone Retest',
  'model 3': 'Model 3: Box-Edge Absorption',
  'box-edge absorption': 'Model 3: Box-Edge Absorption',
  'box edge absorption': 'Model 3: Box-Edge Absorption',
  'vwap bounce': 'VWAP Bounce',
  'breakout': 'Breakout',
};

export function futuresRoot(ticker: string): string {
  const t = ticker.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (t.startsWith('MNQ')) return 'MNQ';
  if (t.startsWith('MES')) return 'MES';
  if (t.startsWith('MYM')) return 'MYM';
  if (t.startsWith('M2K')) return 'M2K';
  if (t.startsWith('NQ')) return 'NQ';
  if (t.startsWith('ES')) return 'ES';
  if (t.startsWith('YM')) return 'YM';
  if (t.startsWith('RTY')) return 'RTY';
  return t;
}

export function isFuturesTicker(ticker: string): boolean {
  const root = futuresRoot(ticker);
  return root in FUTURES_MULT || /^MNQ[A-Z]?\d?$/.test(ticker.toUpperCase());
}

export function pointValue(ticker: string): number {
  const root = futuresRoot(ticker);
  return FUTURES_MULT[root] ?? (isFuturesTicker(ticker) ? 2 : 1);
}

export function padTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = String(raw).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const hh = String(Math.min(23, parseInt(m[1], 10))).padStart(2, '0');
  const mm = String(Math.min(59, parseInt(m[2], 10))).padStart(2, '0');
  const ss = String(Math.min(59, parseInt(m[3] || '0', 10))).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function splitParts(raw: unknown): string[] {
  if (raw == null) return [];
  return String(raw).split(/\s*\/\s*/).map((p) => p.trim()).filter(Boolean);
}

function clocksIn(raw: string): string[] {
  const out: string[] = [];
  const re = /(\d{1,2}:\d{2})(?::\d{2})?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw))) {
    const padded = padTime(match[0]);
    if (padded) out.push(padded);
  }
  return out;
}

/** "10:21 / 10:26 → 10:46 / 10:50 / 11:02" → adds and every trim. */
function scaleFromText(timeRaw: unknown, priceRaw: unknown): {
  entryTime: string | null;
  entryPrice: number | null;
  adds: JournalFill[];
  exits: { time: string | null; price: number | null }[];
} {
  const timeText = timeRaw == null ? '' : String(timeRaw);
  const priceText = priceRaw == null ? '' : String(priceRaw);
  const timeSides = timeText.split(/\s*(?:→|->)\s*/);
  const priceSides = priceText.split(/\s*(?:→|->)\s*/);
  const entryTimes = timeSides.length > 1 ? clocksIn(timeSides[0]) : clocksIn(timeText);
  const exitTimes = timeSides.length > 1 ? clocksIn(timeSides.slice(1).join(' ')) : [];
  const entryPrices = (priceSides.length > 1 ? splitParts(priceSides[0]) : splitParts(priceText)).map(parseNum);
  const exitPrices = priceSides.length > 1 ? splitParts(priceSides.slice(1).join(' ')).map(parseNum) : [];
  const adds: JournalFill[] = [];
  for (let i = 1; i < Math.max(entryTimes.length, entryPrices.length); i++) {
    const time = entryTimes[i];
    const price = entryPrices[i];
    if (time && price != null) adds.push({ side: 'entry', time, price });
  }
  const exitCount = Math.max(exitTimes.length, exitPrices.length);
  const exits: { time: string | null; price: number | null }[] = [];
  for (let i = 0; i < exitCount; i++) {
    exits.push({ time: exitTimes[i] || null, price: exitPrices[i] ?? null });
  }
  return {
    entryTime: entryTimes[0] || null,
    entryPrice: entryPrices[0] ?? null,
    adds,
    exits,
  };
}

function parseNum(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/[$,+\s]/g, '').replace(/−/g, '-');
  if (!s || s === '—' || s === '-') return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

function parseSide(raw: string): 'long' | 'short' | null {
  const s = raw.trim().toLowerCase();
  if (['long', 'buy', 'l', 'b'].includes(s)) return 'long';
  if (['short', 'sell', 's'].includes(s)) return 'short';
  return null;
}

export function matchStrategy(
  raw: string | null | undefined,
  strategies: StrategyRef[],
): { name: string | null; id: string | null } {
  if (!raw) return { name: null, id: null };
  const cleaned = raw.replace(/^\[(BULLISH|BEARISH)\]\s*/i, '').trim();
  if (!cleaned || /^no strategy$/i.test(cleaned)) return { name: null, id: null };

  const key = cleaned.toLowerCase().replace(/[\[\]]/g, '').replace(/\s+/g, ' ').trim();
  const aliased = STRATEGY_ALIASES[key] || STRATEGY_ALIASES[raw.trim().toLowerCase()];
  const target = (aliased || cleaned).toLowerCase();

  const exact = strategies.find((s) => s.name.toLowerCase() === target)
    || strategies.find((s) => s.name.toLowerCase() === cleaned.toLowerCase())
    || strategies.find((s) => aliased && s.name === aliased);
  if (exact) return { name: exact.name, id: exact.id };

  const contains = strategies.find((s) => {
    const n = s.name.toLowerCase().replace(/[\[\]]/g, '');
    return n.includes(key) || key.includes(n);
  });
  if (contains) return { name: contains.name, id: contains.id };

  return { name: aliased || cleaned, id: null };
}

export function inferBroker(text: string, brokers: BrokerRef[]): string | null {
  const t = text.toLowerCase();
  const rules: [RegExp, string][] = [
    [/topstep[^\n]{0,40}funded/i, 'topstep-funded'],
    [/topstep[^\n]{0,40}eval/i, 'topstep-eval'],
    [/acct\s*#?\s*5/i, 'topstep-eval'],
    [/tradethepool[^\n]{0,30}funded/i, 'tradethepool-funded'],
    [/tradethepool[^\n]{0,30}eval/i, 'tradethepool-eval'],
    [/tradethepool/i, 'tradethepool-eval'],
    [/webull/i, 'webull'],
    [/robinhood/i, 'robinhood'],
    [/lucid[^\n]{0,40}funded/i, 'lucid-funded'],
    [/lucid[^\n]{0,40}eval/i, 'lucid-eval'],
  ];
  for (const [re, slug] of rules) {
    if (re.test(t) && brokers.some((b) => b.slug === slug)) return slug;
  }
  if (/topstep/.test(t)) {
    const funded = brokers.find((b) => b.slug === 'topstep-funded');
    const evalAcc = brokers.find((b) => b.slug === 'topstep-eval');
    if (/funded/.test(t)) return funded?.slug ?? null;
    if (/eval/.test(t)) return evalAcc?.slug ?? null;
    return evalAcc?.slug || funded?.slug || null;
  }
  if (/lucid/.test(t)) {
    const funded = brokers.find((b) => b.slug === 'lucid-funded');
    const evalAcc = brokers.find((b) => b.slug === 'lucid-eval');
    if (/funded/.test(t)) return funded?.slug ?? null;
    if (/eval/.test(t)) return evalAcc?.slug ?? null;
    return funded?.slug || evalAcc?.slug || null;
  }
  const named = [...brokers].sort((a, b) => b.name.length - a.name.length);
  for (const broker of named) {
    const name = broker.name.toLowerCase();
    const words = broker.slug.replace(/-/g, ' ');
    if ((name.length > 3 && t.includes(name)) || (words.length > 3 && t.includes(words))) return broker.slug;
  }
  return null;
}

const FUTURES_SYM_RE = /\b(MNQ[A-Z]?\d?|MES[A-Z]?\d?|MYM[A-Z]?\d?|M2K[A-Z]?\d?|NQ[A-Z]?\d?|ES[A-Z]?\d?|YM[A-Z]?\d?|RTY[A-Z]?\d?)\b/gi;

function normalizeTicker(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Use a cell as a ticker only if it looks like a symbol, not a qty. */
function cellTicker(raw: string | undefined): string {
  if (!raw) return '';
  const t = normalizeTicker(raw);
  if (!t || parseNum(t) != null) return '';
  if (/^[A-Z]{1,6}[A-Z]?\d{0,2}$/.test(t)) return t;
  return '';
}

function lookTicker(row: Record<string, string>): string {
  for (const k of ['symbol', 'ticker', 'contract', 'instrument', 'product', 'underlying']) {
    const t = cellTicker(row[k]);
    if (t) return t;
  }
  const contracts = cellTicker(row.contracts);
  if (contracts && /[A-Z]/.test(contracts)) return contracts;
  return '';
}

function inferTickerFromPrice(price: number): string | null {
  // NQ/MNQ prints sit well above equity-index micros. ES vs MES cannot be told
  // apart from price — never guess those.
  if (price >= 15000) return 'MNQZ6';
  return null;
}

function inferTicker(text: string): string | null {
  const labeled = text.match(/Contract:\s*([A-Z0-9]+)/i);
  if (labeled) return normalizeTicker(labeled[1]);
  const header = text.match(/===\s*(MNQ[A-Z0-9]*|MES[A-Z0-9]*|ES[A-Z0-9]*|NQ[A-Z0-9]*)/i);
  if (header) {
    const t = normalizeTicker(header[1]);
    if (t === 'MNQ' || t === 'MNQZ') return 'MNQZ6';
    if (t === 'MES' || t === 'MESZ') return 'MESZ6';
    if (t === 'ES' || t === 'ESZ') return 'ESZ6';
    return t;
  }
  const found = [...text.matchAll(FUTURES_SYM_RE)].map((m) => {
    const t = normalizeTicker(m[1]);
    if (t === 'MNQ' || t === 'MNQZ') return 'MNQZ6';
    return t;
  });
  const unique = [...new Set(found)];
  if (unique.length === 1) return unique[0];
  return null;
}

function headerDate(text: string): string | null {
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const named = text.match(
    /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)?\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),?\s+(20\d{2})/i,
  );
  if (!named) return null;
  const months: Record<string, string> = {
    jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
    jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
  };
  const mo = months[named[1].slice(0, 3).toLowerCase()];
  if (!mo) return null;
  return `${named[3]}-${mo}-${String(named[2]).padStart(2, '0')}`;
}

function holdingDays(entry: string, exit: string | null): number {
  if (!exit) return 0;
  const a = Date.parse(`${entry}T00:00:00.000Z`);
  const b = Date.parse(`${exit}T00:00:00.000Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

function exitReasonFromPl(pl: number | null, notes: string | null): PasteTrade['exitReason'] {
  if (pl === null) return null;
  if (pl === 0 || /scratch/i.test(notes || '')) return 'manual_exit';
  if (pl > 0) return 'hit_target';
  return 'stopped_out';
}

export function finalizeTrade(
  partial: Partial<PasteTrade> & { ticker: string; direction: 'long' | 'short'; entryPrice: number; entryDate: string },
  defaultBroker: string,
): PasteTrade {
  const ticker = partial.ticker.toUpperCase();
  const qty = partial.qty ?? null;
  const fut = isFuturesTicker(ticker);
  const mult = fut ? pointValue(ticker) : 1;
  const amount = partial.amount && partial.amount > 0
    ? partial.amount
    : qty
      ? qty * partial.entryPrice * mult
      : partial.entryPrice;
  const exitPrice = partial.exitPrice ?? null;
  const hasExit = exitPrice != null;
  let profitLoss = partial.profitLoss ?? null;
  if (profitLoss == null && hasExit && qty != null) {
    const pts = partial.direction === 'long' ? exitPrice - partial.entryPrice : partial.entryPrice - exitPrice;
    profitLoss = Math.round(pts * qty * mult * 100) / 100;
  }
  const returnPct = amount && profitLoss != null ? (profitLoss / amount) * 100 : null;
  const notes = partial.notes ?? null;
  const exitDate = partial.exitDate || (hasExit ? partial.entryDate : null);

  return {
    ticker,
    direction: partial.direction,
    tradeType: partial.tradeType || 'intraday',
    entryDate: partial.entryDate,
    exitDate,
    entryTime: padTime(partial.entryTime),
    exitTime: padTime(partial.exitTime),
    exit2Time: padTime(partial.exit2Time),
    entryPrice: partial.entryPrice,
    exitPrice,
    exit2Price: partial.exit2Price ?? null,
    fills: partial.fills?.length ? partial.fills : null,
    qty,
    amount: Math.round(amount * 100) / 100,
    profitLoss: profitLoss != null ? Math.round(profitLoss * 100) / 100 : null,
    returnPct,
    strategy: partial.strategy ?? null,
    strategyId: partial.strategyId ?? null,
    notes,
    exitReason: partial.exitReason ?? exitReasonFromPl(profitLoss, notes),
    broker: partial.broker || defaultBroker,
    fundedAccounts: accountCountFromNote(notes) ?? fundedAccountCount(partial.fundedAccounts),
    rating: tradeRating(partial.rating) ?? ratingFromText(notes),
    holdingDays: holdingDays(partial.entryDate, exitDate),
    isOpen: partial.isOpen ?? !hasExit,
    instrumentType: fut ? 'FUTURES' : 'EQUITY',
  };
}

function splitCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      q = !q;
      continue;
    }
    if (!q && c === delim) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

function headerKey(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function look(row: Record<string, string>, ...keys: string[]): string {
  for (const k of keys) {
    if (row[k] != null && row[k] !== '') return row[k];
  }
  return '';
}

function parseClockRange(raw: string, fallbackDate: string | null, year: number): { date: string; entryTime: string | null; exitTime: string | null } {
  const range = raw.match(/(?:(\d{2})-(\d{2})\s+)?(\d{1,2}:\d{2})(?::\d{2})?(?:-(\d{1,2}:\d{2})(?::\d{2})?)?/);
  if (!range) return { date: fallbackDate || `${year}-01-01`, entryTime: padTime(raw), exitTime: null };
  const date = range[1] && range[2]
    ? `${year}-${range[1]}-${range[2]}`
    : (fallbackDate || `${year}-01-01`);
  return { date, entryTime: padTime(range[3]), exitTime: padTime(range[4] || range[3]) };
}

function parseTable(
  text: string,
  defaultBroker: string,
  strategies: StrategyRef[],
  year: number,
  warnings: string[],
): PasteTrade[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];

  const headerLine = lines.find((l) => /date|time|symbol|contract|ticker|side|entry|pnl|p&l|setup/i.test(l) && (l.includes(',') || l.includes('|')));
  if (!headerLine) return [];

  const delim = headerLine.includes('|') && (headerLine.split('|').length >= headerLine.split(',').length) ? '|' : ',';
  const headers = splitCsvLine(headerLine, delim).map(headerKey);
  if (headers.length < 4) return [];

  const trades: PasteTrade[] = [];
  const start = lines.indexOf(headerLine) + 1;
  const sessionDate = headerDate(text);
  const defaultTicker = inferTicker(text);

  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (/^===|^---|^NOTE|^SPLIT|^GUARD|^WIN:|^LEAK|^RULE|^FORWARD|^FIX:/i.test(line)) continue;
    const cols = splitCsvLine(line, delim);
    if (cols.length < 3) continue;
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => { row[h] = cols[idx] ?? ''; });

    const side = parseSide(look(row, 'side', 'direction'));
    const entry = parseNum(look(row, 'entry', 'entryprice', 'avgfill'));
    if (!side || entry == null) continue;

    const tradeDay = look(row, 'tradeday', 'date') || sessionDate;
    const timeField = look(row, 'time', 'timein', 'entrytime');
    const clock = parseClockRange(timeField || look(row, 'timeout'), tradeDay, year);
    const exitTimeRaw = look(row, 'timeout', 'exittime');
    const exitClock = exitTimeRaw ? parseClockRange(exitTimeRaw, clock.date, year) : clock;
    // Physical calendar date comes from the clock prefix (10-05 18:17 = Sunday
    // night). Trading/session day is trade_day (Monday Globex). Never mix the
    // two across entry vs exit.
    const physicalDate = clock.date || ((tradeDay && /^\d{4}-\d{2}-\d{2}$/.test(tradeDay)) ? tradeDay : null);
    const sessionDay = (tradeDay && /^\d{4}-\d{2}-\d{2}$/.test(tradeDay)) ? tradeDay : physicalDate;
    let exitPhysical = physicalDate;
    if (physicalDate && clock.entryTime && clock.exitTime && clock.exitTime < clock.entryTime) {
      const next = new Date(`${physicalDate}T00:00:00.000Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      exitPhysical = next.toISOString().slice(0, 10);
    }
    const clockNote = sessionDay && physicalDate && physicalDate !== sessionDay
      ? `Physical ${physicalDate} evening (Asia/Globex) · trading day ${sessionDay}`
      : '';

    const rawTicker = lookTicker(row) || defaultTicker || '';
    const setupName = look(row, 'strategy', 'setup');
    const looksFutures = (entry != null && entry > 5000)
      || /lod|hod-?short|micro\s*pullback|b&r|break\s*&\s*retest/i.test(setupName);
    const ticker = rawTicker || (looksFutures ? inferTickerFromPrice(entry) || '' : '');
    if (!ticker) {
      warnings.push(`Skipped row with no contract/ticker (entry ${entry}${clock.entryTime ? ` @ ${clock.entryTime}` : ''})`);
      continue;
    }
    const root = futuresRoot(ticker);
    if (root === 'MNQ' && entry < 12000) {
      warnings.push(`${ticker} @ ${entry} looks like ES/MES, not MNQ. Check the contract column.`);
    }
    if ((root === 'MES' || root === 'ES') && entry >= 15000) {
      warnings.push(`${ticker} @ ${entry} looks like MNQ/NQ, not ${root}. Check the contract column.`);
    }

    const strat = matchStrategy(look(row, 'strategy', 'setup') || null, strategies);
    const notesParts = [
      look(row, 'note', 'notes', 'execution'),
      look(row, 'grade') ? `Grade: ${look(row, 'grade')}` : '',
      clockNote,
    ].filter(Boolean);

    trades.push(finalizeTrade({
      ticker,
      direction: side,
      entryPrice: entry,
      exitPrice: parseNum(look(row, 'exit', 'exitprice')),
      entryDate: physicalDate || sessionDay || clock.date,
      exitDate: exitPhysical || physicalDate || sessionDay || clock.date,
      entryTime: clock.entryTime,
      exitTime: exitClock.exitTime || clock.exitTime,
      qty: parseNum(look(row, 'qty', 'quantity', 'contracts', 'filledqty')),
      profitLoss: parseNum(look(row, 'pnl', 'pl', 'profitloss', 'pandl')),
      strategy: strat.name,
      strategyId: strat.id,
      notes: notesParts.join('. ') || null,
      rating: ratingFromText(look(row, 'rating', 'stars', 'grade')) ?? ratingFromText(Object.values(row).join(' ')),
    }, defaultBroker));
  }

  return trades;
}

function parseTLines(text: string, defaultBroker: string, strategies: StrategyRef[], year: number): PasteTrade[] {
  const sessionDate = headerDate(text);
  const defaultTicker = inferTicker(text) || 'MNQZ6';
  const trades: PasteTrade[] = [];
  const lineRe = /^(T\d+[a-z]?|Asia)\s+(\d{1,2}:\d{2})(?:-(\d{1,2}:\d{2}))?\s[\s\S]*?\b(Long|Short|Buy|Sell|L|S)\b\s+(\d+)\s*c?\s+([\d.]+)\s*[>→]\s*([\d.]+)\s+([+-]?\$?[\d,.]+)/i;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(lineRe);
    if (!m) continue;
    const side = parseSide(m[4]);
    const entry = parseNum(m[6]);
    const exit = parseNum(m[7]);
    const pl = parseNum(m[8]);
    if (!side || entry == null) continue;

    const setupGuess = line.match(/\b(B&R|LOD-?A?(?:\s+Reversal)?|HOD-?Short(?:\s+Rejection)?|MicroPB|Micro Pullback|Origin Zone[^,]*)\b/i)?.[0] || null;
    const strat = matchStrategy(setupGuess, strategies);
    const note = line.replace(lineRe, '').replace(/^\s+/, '').slice(0, 400);

    trades.push(finalizeTrade({
      ticker: defaultTicker,
      direction: side,
      entryPrice: entry,
      exitPrice: exit,
      entryDate: sessionDate || `${year}-01-01`,
      entryTime: m[2],
      exitTime: m[3] || m[2],
      qty: parseNum(m[5]),
      profitLoss: pl,
      strategy: strat.name,
      strategyId: strat.id,
      notes: note || null,
      rating: ratingFromText(line),
    }, defaultBroker));
  }

  return trades;
}

export function parseDeterministic(
  text: string,
  defaultBroker: string,
  strategies: StrategyRef[],
  year = new Date().getFullYear(),
  brokers: BrokerRef[] = [],
): ParseResult {
  const warnings: string[] = [];
  const inferredBroker = inferBroker(text, brokers);
  const broker = inferredBroker || defaultBroker;

  const table = parseTable(text, broker, strategies, year, warnings);
  const tlines = table.length ? [] : parseTLines(text, broker, strategies, year);
  const trades = table.length ? table : tlines;

  if (trades.some((t) => t.entryDate.endsWith('-01-01') && !text.includes('-01-01'))) {
    warnings.push('Some rows are missing a full date. Check the preview dates before importing.');
  }
  if (!trades.length) {
    warnings.push('No structured rows found. AI parse can still extract trades from free text.');
  }

  return {
    trades,
    inferredBroker,
    defaultTicker: inferTicker(text),
    sessionNotes: text.split(/\n/).slice(0, 8).join('\n').slice(0, 500),
    parser: trades.length ? 'deterministic' : 'deterministic',
    warnings,
  };
}

export function applyStrategyAndBroker(
  trades: PasteTrade[],
  strategies: StrategyRef[],
  defaultBroker: string,
): PasteTrade[] {
  return trades.map((t) => {
    const strat = matchStrategy(t.strategy, strategies);
    return {
      ...t,
      strategy: strat.name,
      strategyId: strat.id,
      broker: t.broker || defaultBroker,
    };
  });
}

export function llmParsePrompt(args: {
  text: string;
  brokers: BrokerRef[];
  strategies: StrategyRef[];
  defaultBroker: string;
  year: number;
  today: string;
}): { system: string; user: string } {
  return {
    system: `You extract trading journal rows from messy pasted notes. Return ONLY valid JSON:
{"inferredBroker":"slug-or-null","defaultTicker":"MNQZ6-or-null","sessionNotes":"short","trades":[...]}
Each trade:
{"ticker":"MNQZ6","direction":"long|short","tradeType":"intraday","entryDate":"YYYY-MM-DD","exitDate":"YYYY-MM-DD|null","entryTime":"HH:MM:SS|null","exitTime":"HH:MM:SS|null","exit2Time":"HH:MM:SS|null","entryPrice":0,"exitPrice":0,"exit2Price":null,"fills":[{"side":"entry|exit","time":"HH:MM:SS","price":0}],"qty":5,"profitLoss":-12.5,"strategy":"name or null","notes":"string or null","exitReason":"hit_target|stopped_out|manual_exit|null","broker":"slug or null","fundedAccounts":1,"rating":null}
Rules:
- Prefer explicit P/L from the paste over recalculating.
- Buy/Long = long. Sell/Short = short.
- Times are session-local, keep as written. Normalize to HH:MM:SS.
- A trim can have two, three, or four exits. Keep every fill in order. "10:40→10:46 / 10:50 / 10:55" with "7743→7750 / 7742.75 / 7748" means exitTime 10:46 at 7750, exit2Time 10:50 at 7742.75, then fills [{"side":"exit","time":"10:55:00","price":7748}]. Leave exit2 and fills null when there is one exit.
- An add is another entry before the exit. "10:21 / 10:26 → 10:30" with "7754 / 7758 → 7749.50" means entryTime 10:21 at 7754, then fills [{"side":"entry","time":"10:26:00","price":7758}], exitTime 10:30 at 7749.50. Do not drop later adds or trims.
- If the paste names a calendar date, use it. If it has no date at all, use ${args.year} only when a month and day are written; otherwise use today, ${args.today}. Never invent January 1.
- An Asia or Globex fill at 18:00 or later that is listed under the next session's trading day happened the night before. Monday's trading day at 19:42 is the previous calendar date, not Monday.
- ticker MUST come from that row's contract/symbol/ticker cell. Mixed dumps (MNQ then MES/ES) are common. Never copy MNQ onto a ~5k–8k ES/MES print, and never copy MES/ES onto a ~20k–30k MNQ/NQ print.
- ES = $50/pt, MES = $5/pt, MNQ = $2/pt, NQ = $20/pt.
- Map setup names onto these strategies when close: ${args.strategies.map((s) => s.name).join('; ')}
- Broker slugs: ${args.brokers.map((b) => `${b.slug} (${b.name})`).join('; ')}
- If a trade note or the top of the paste says how many funded accounts took it ("2 funded accounts", "copy traded across 2", "accounts: 2"), set fundedAccounts to that count. Otherwise 1. Do not multiply profitLoss.
- rating is optional. If that trade shows golden stars (⭐ or ★), set rating to the star count from 1 to 5. Five stars is an A+ setup, four is A, three is B. If there are no stars, rating is null. Do not invent a rating.
- Skip prose, totals, and rule lists that are not fills.
- Do not invent prices. Skip a row if entry price is missing.`,
    user: `Default broker: ${args.defaultBroker}\n\nPASTE:\n${args.text.slice(0, 24000)}`,
  };
}

export function tradesFromLlmJson(raw: string, defaultBroker: string, strategies: StrategyRef[]): ParseResult {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) {
    return { trades: [], inferredBroker: null, defaultTicker: null, sessionNotes: null, parser: 'llm', warnings: ['AI returned no JSON'] };
  }
  let parsed: any;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return { trades: [], inferredBroker: null, defaultTicker: null, sessionNotes: null, parser: 'llm', warnings: ['AI JSON parse failed'] };
  }

  const warnings: string[] = [];
  const inferredBroker = typeof parsed.inferredBroker === 'string' ? parsed.inferredBroker : null;
  const broker = inferredBroker || defaultBroker;
  const rows = Array.isArray(parsed.trades) ? parsed.trades : [];
  const trades: PasteTrade[] = [];

  for (const r of rows) {
    const side = parseSide(String(r.direction || r.side || ''));
    const entry = parseNum(r.entryPrice ?? r.entry);
    const ticker = normalizeTicker(String(r.ticker || r.symbol || r.contract || parsed.defaultTicker || ''));
    const date = String(r.entryDate || r.date || '');
    if (!side || entry == null || !ticker || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      warnings.push(`Skipped incomplete AI row: ${ticker || '?'} ${r.entryDate || ''}`);
      continue;
    }
    const strat = matchStrategy(r.strategy || r.setup, strategies);
    const entryScale = scaleFromText(r.entryTime, r.entryPrice ?? r.entry);
    const exitTimes = splitParts(r.exitTime).flatMap((part) => clocksIn(part));
    const exitPrices = splitParts(r.exitPrice ?? r.exit).map(parseNum);
    if (!exitTimes.length) {
      for (const exit of entryScale.exits) {
        if (exit.time) exitTimes.push(exit.time);
        if (!exitPrices.some((price) => price != null) && exit.price != null) exitPrices.push(exit.price);
      }
    }
    if (r.exit2Time && exitTimes.length < 2) {
      const padded = padTime(String(r.exit2Time));
      if (padded) exitTimes.push(padded);
    }
    if (r.exit2Price != null && exitPrices.length < 2) exitPrices.push(parseNum(r.exit2Price));
    const listed = parseJournalFills(r.fills);
    const seen = new Set<string>();
    const fills: JournalFill[] = [];
    const pushFill = (fill: JournalFill) => {
      const key = `${fill.side}|${fill.time}|${fill.price}`;
      if (seen.has(key)) return;
      seen.add(key);
      fills.push(fill);
    };
    for (const add of [...entryScale.adds, ...listed.filter((fill) => fill.side === 'entry')]) pushFill(add);
    exitTimes.slice(2).forEach((time, index) => {
      const price = exitPrices[index + 2];
      if (time && price != null) pushFill({ side: 'exit', time, price });
    });
    const primaryExits = new Set(
      [0, 1].filter((index) => exitTimes[index] && exitPrices[index] != null).map((index) => `${exitTimes[index]}|${exitPrices[index]}`),
    );
    for (const fill of listed.filter((item) => item.side === 'exit')) {
      if (!primaryExits.has(`${fill.time}|${fill.price}`)) pushFill(fill);
    }
    trades.push(finalizeTrade({
      ticker,
      direction: side,
      tradeType: r.tradeType === 'swing' ? 'swing' : 'intraday',
      entryPrice: entry,
      exitPrice: exitPrices[0] ?? null,
      exit2Price: exitPrices[1] ?? null,
      entryDate: date,
      exitDate: r.exitDate || date,
      entryTime: entryScale.entryTime || r.entryTime,
      exitTime: exitTimes[0] || null,
      exit2Time: exitTimes[1] || null,
      fills,
      qty: parseNum(r.qty ?? r.contracts),
      profitLoss: parseNum(r.profitLoss ?? r.pnl),
      strategy: strat.name,
      strategyId: strat.id,
      notes: r.notes || null,
      exitReason: r.exitReason || null,
      broker: r.broker || broker,
      fundedAccounts: accountCountFromNote(r.notes) ?? fundedAccountCount(r.fundedAccounts),
      rating: tradeRating(r.rating) ?? ratingFromText(r.notes),
    }, broker));
  }

  return {
    trades,
    inferredBroker,
    defaultTicker: parsed.defaultTicker || null,
    sessionNotes: parsed.sessionNotes || null,
    parser: 'llm',
    warnings,
  };
}

/** An undated paste must not be stored as January 1. Use the session day instead. */
export function applyUndatedFallback(result: ParseResult, text: string, fallbackDate: string): ParseResult {
  const dated = /\b20\d{2}-\d{2}-\d{2}\b/.test(text)
    || /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i.test(text);
  if (dated) return result;
  let changed = false;
  const trades = result.trades.map((t) => {
    const entry = t.entryDate.endsWith('-01-01');
    const exit = !!t.exitDate?.endsWith('-01-01');
    if (!entry && !exit) return t;
    changed = true;
    return {
      ...t,
      entryDate: entry ? fallbackDate : t.entryDate,
      exitDate: exit ? fallbackDate : t.exitDate,
    };
  });
  if (!changed) return result;
  return {
    ...result,
    trades,
    warnings: result.warnings.filter((w) => !w.startsWith('Some rows are missing a full date')),
  };
}

/** Evening Asia listed on the same date as that session's daytime trades belongs to the night before. */
export function shiftAsiaListedOnTradingDay(result: ParseResult): ParseResult {
  const daytime = new Set(
    result.trades
      .filter((t) => t.entryTime && t.entryTime < '16:00:00')
      .map((t) => t.entryDate),
  );
  if (!daytime.size) return result;
  let changed = false;
  const trades = result.trades.map((t) => {
    if (!t.entryTime || t.entryTime < '18:00:00' || !daytime.has(t.entryDate)) return t;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.entryDate)) return t;
    const prior = new Date(`${t.entryDate}T00:00:00.000Z`);
    prior.setUTCDate(prior.getUTCDate() - 1);
    const entryDate = prior.toISOString().slice(0, 10);
    const exitSameNight = !t.exitTime || t.exitTime >= '18:00:00';
    const exitDate = t.exitDate && exitSameNight && t.exitDate === t.entryDate ? entryDate : t.exitDate;
    changed = true;
    return { ...t, entryDate, exitDate };
  });
  if (!changed) return result;
  return {
    ...result,
    trades,
    warnings: result.warnings.some((w) => w.startsWith('Evening Asia'))
      ? result.warnings
      : [...result.warnings, 'Evening Asia fills were dated the night before the listed trading day.'],
  };
}

export function pasteFingerprint(t: Pick<PasteTrade, 'broker' | 'entryDate' | 'entryTime' | 'ticker' | 'direction' | 'entryPrice' | 'qty'>): string {
  return [
    'paste',
    t.broker,
    t.entryDate,
    t.entryTime || '',
    t.ticker,
    t.direction,
    t.entryPrice,
    t.qty ?? '',
  ].join('-');
}
