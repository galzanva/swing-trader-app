import { refreshSchwabAccess, schwabAccessToken } from '@/lib/schwab/oauth';
import { addCalendarDays, weekday } from './dates';
import { isHalfDay, isSession, nextSession, previousSession, sessionCloseMinute } from './market-calendar';
import { PlanInputs, withPrice } from './plan-inputs-format';

export type { PlanInputs };
export { formatPlanInputs, pricePlanInputs } from './plan-inputs-format';

const MARKET = 'https://api.schwabapi.com/marketdata/v1';
const SESSION_COUNT = 20;
const RTH_OPEN = 9 * 60 + 30;
const RTH_CLOSE = 16 * 60;
const ON_OPEN = 18 * 60;
const TWO_HOUR_END = 11 * 60 + 30;
const SPIKE_BAR = 8 * 60 + 30;
const BAR = 5;
const CAL = 'CME_Equity' as const;

/** Half days and full closes that do not reopen Globex at 18:00 ET the same evening. */
const NO_EVENING = new Set([
  '2025-01-01', '2025-01-09', '2025-04-18', '2025-06-19', '2025-07-04', '2025-11-28', '2025-12-24', '2025-12-25',
  '2026-01-01', '2026-04-03', '2026-06-19', '2026-07-03', '2026-11-27', '2026-12-24', '2026-12-25',
  '2027-01-01', '2027-03-26', '2027-06-18', '2027-07-05', '2027-11-26', '2027-12-24',
]);

interface Bar {
  date: string;
  minutes: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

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
  };
}

function num(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function isFullSession(date: string) {
  return isSession(CAL, date) && !isHalfDay(CAL, date);
}

function cashClose(date: string) {
  return sessionCloseMinute(CAL, date);
}

function hasCashSession(date: string) {
  return isSession(CAL, date);
}

function eveningOpen(date: string) {
  const day = weekday(date);
  if (day === 5 || day === 6) return false;
  if (NO_EVENING.has(date)) return false;
  return day === 0 || isSession(CAL, date);
}

function previousCashSession(date: string) {
  return previousSession(CAL, date);
}

function nextCashSession(date: string) {
  return nextSession(CAL, date);
}

/** Overnight for a cash session starts at the latest 18:00 ET Globex open before that session. */
function overnightStart(sessionDate: string): string | null {
  let cursor = addCalendarDays(sessionDate, -1);
  for (let i = 0; i < 10; i++) {
    if (eveningOpen(cursor)) return cursor;
    cursor = addCalendarDays(cursor, -1);
  }
  return null;
}

function planSession(nowDate: string, nowMinutes: number) {
  if (hasCashSession(nowDate) && nowMinutes < cashClose(nowDate)) return nowDate;
  return nextCashSession(addCalendarDays(nowDate, 1));
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function key(date: string, minutes: number) {
  return `${date}|${minutes}`;
}

function indexBars(bars: Bar[]) {
  const map = new Map<string, Bar>();
  for (const bar of bars) map.set(key(bar.date, bar.minutes), bar);
  return map;
}

function slots(startMinute: number, endMinute: number) {
  const out: number[] = [];
  for (let minute = startMinute; minute < endMinute; minute += BAR) out.push(minute);
  return out;
}

function overnightSlots(sessionDate: string): { date: string; minutes: number }[] {
  const start = overnightStart(sessionDate);
  if (!start) return [];
  const out: { date: string; minutes: number }[] = [];
  for (const minutes of slots(ON_OPEN, 24 * 60)) out.push({ date: start, minutes });
  let cursor = addCalendarDays(start, 1);
  while (cursor < sessionDate) {
    for (const minutes of slots(0, 24 * 60)) out.push({ date: cursor, minutes });
    cursor = addCalendarDays(cursor, 1);
  }
  for (const minutes of slots(0, RTH_OPEN)) out.push({ date: sessionDate, minutes });
  return out;
}

function missingSlots(map: Map<string, Bar>, wanted: { date: string; minutes: number }[]) {
  return wanted.filter((slot) => !map.has(key(slot.date, slot.minutes)));
}

function rangeOf(map: Map<string, Bar>, wanted: { date: string; minutes: number }[]) {
  let high: number | null = null;
  let low: number | null = null;
  let seen = 0;
  for (const slot of wanted) {
    const bar = map.get(key(slot.date, slot.minutes));
    if (!bar) continue;
    seen += 1;
    high = high == null ? bar.high : Math.max(high, bar.high);
    low = low == null ? bar.low : Math.min(low, bar.low);
  }
  if (high == null || low == null || seen === 0) return null;
  return { high, low, range: high - low };
}

function hhmm(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function slotLabel(slot: { date: string; minutes: number }) {
  return `${slot.date} ${hhmm(slot.minutes)}`;
}

function rthSlots(date: string) {
  return slots(RTH_OPEN, cashClose(date)).map((minutes) => ({ date, minutes }));
}

function twoHourSlots(date: string) {
  return slots(RTH_OPEN, TWO_HOUR_END).map((minutes) => ({ date, minutes }));
}

function lastClose(map: Map<string, Bar>, date: string) {
  const wanted = rthSlots(date);
  for (let i = wanted.length - 1; i >= 0; i--) {
    const bar = map.get(key(wanted[i].date, wanted[i].minutes));
    if (bar) return bar.close;
  }
  return null;
}

function completedFullSessions(before: string) {
  const dates: string[] = [];
  let cursor = addCalendarDays(before, -1);
  for (let i = 0; i < 60 && dates.length < SESSION_COUNT; i++) {
    if (isFullSession(cursor)) dates.push(cursor);
    cursor = addCalendarDays(cursor, -1);
  }
  return dates.reverse();
}

function finishedSlots(wanted: { date: string; minutes: number }[], nowDate: string, nowMinutes: number) {
  return wanted.filter((slot) => slot.date < nowDate || (slot.date === nowDate && slot.minutes + BAR <= nowMinutes));
}

async function getHistory(userId: string, symbol: string, startMs: number, endMs: number) {
  const load = async (token: string) => {
    const url = new URL(`${MARKET}/pricehistory`);
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('periodType', 'day');
    url.searchParams.set('frequencyType', 'minute');
    url.searchParams.set('frequency', '5');
    url.searchParams.set('needExtendedHoursData', 'true');
    url.searchParams.set('startDate', String(startMs));
    url.searchParams.set('endDate', String(endMs));
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Cache-Control': 'no-cache' },
      cache: 'no-store',
    });
    const text = await response.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: response.status, body };
  };
  let token = await schwabAccessToken(userId);
  let result = await load(token);
  if (result.status === 401) {
    token = await refreshSchwabAccess(userId);
    result = await load(token);
  }
  return result;
}

function readBars(body: any): Bar[] {
  const candles = Array.isArray(body?.candles) ? body.candles : [];
  const bars: Bar[] = [];
  for (const candle of candles) {
    const ms = Number(candle?.datetime);
    const open = num(candle?.open);
    const high = num(candle?.high);
    const low = num(candle?.low);
    const close = num(candle?.close);
    if (!Number.isFinite(ms) || open == null || high == null || low == null || close == null) continue;
    const when = nyParts(ms);
    bars.push({ date: when.date, minutes: when.minutes, open, high, low, close });
  }
  return bars;
}

async function loadBars(userId: string, symbol: string, now: number) {
  const bars: Bar[] = [];
  let end = now;
  for (let chunk = 0; chunk < 8; chunk++) {
    const start = end - 10 * 24 * 60 * 60 * 1000;
    const result = await getHistory(userId, symbol, start, end);
    if (result.status !== 200) break;
    const next = readBars(result.body);
    if (next.length === 0) break;
    bars.push(...next);
    const oldest = next.reduce((min, bar) => (bar.date < min ? bar.date : min), next[0].date);
    const map = indexBars(bars);
    const probeSession = planSession(nyParts(now).date, nyParts(now).minutes);
    if (probeSession) {
      const sessions = completedFullSessions(probeSession);
      if (sessions.length === SESSION_COUNT && sessions.every((date) => missingSlots(map, [...overnightSlots(date), ...rthSlots(date)]).length === 0)) {
        break;
      }
      if (sessions.length === SESSION_COUNT && oldest <= (overnightStart(sessions[0]) || sessions[0])) break;
    }
    end = start;
  }
  const unique = new Map<string, Bar>();
  for (const bar of bars) unique.set(key(bar.date, bar.minutes), bar);
  return [...unique.values()];
}

export function planInputsFromBars(bars: Bar[], args: { contract: string; last: number; now: number }): PlanInputs {
  const now = nyParts(args.now);
  const session = planSession(now.date, now.minutes) || now.date;
  const sessions = completedFullSessions(session);
  const map = indexBars(bars);
  const lines: string[] = [];
  const check = { status: 'PASS' as PlanInputs['barsStatus'] };
  const fail = (line: string) => {
    check.status = 'FAIL';
    lines.push(line);
  };
  const warn = (line: string) => {
    if (check.status !== 'FAIL') check.status = 'WARN';
    lines.push(line);
  };
  if (sessions.length < SESSION_COUNT) fail(`only ${sessions.length} full sessions`);
  for (const date of sessions) {
    const wanted = rthSlots(date);
    const gaps = missingSlots(map, wanted);
    const have = wanted.length - gaps.length;
    lines.push(`${date} RTH ${have}/${wanted.length}`);
    if (gaps.length > 3) fail(`${date} missing ${gaps.length} RTH bars: ${gaps.map(slotLabel).join(', ')}`);
    else if (gaps.length > 0) warn(`${date} missing ${gaps.length} RTH bars: ${gaps.map(slotLabel).join(', ')}`);
    const onGaps = missingSlots(map, overnightSlots(date));
    if (onGaps.length > 6) fail(`${date} overnight missing ${onGaps.length}: ${onGaps.map(slotLabel).join(', ')}`);
    else if (onGaps.length > 0) warn(`${date} overnight missing ${onGaps.length}: ${onGaps.map(slotLabel).join(', ')}`);
  }

  const onStart = overnightStart(session);
  const onWanted = overnightSlots(session);
  const onStarted = onStart != null && (now.date > onStart || (now.date === onStart && now.minutes >= ON_OPEN));
  const onFinished = now.date > session || (now.date === session && now.minutes >= RTH_OPEN);
  if (!onStarted) {
    lines.push(`ON ${session} not open`);
  } else {
    const due = onFinished ? onWanted : finishedSlots(onWanted, now.date, now.minutes);
    const gaps = missingSlots(map, due);
    lines.push(`ON ${session} ${due.length - gaps.length}/${due.length}`);
    if (gaps.length > 6) fail(`ON ${session} missing ${gaps.length}: ${gaps.map(slotLabel).join(', ')}`);
    else if (gaps.length > 0) warn(`ON ${session} missing ${gaps.length}: ${gaps.map(slotLabel).join(', ')}`);
  }

  const twoHour = sessions.map((date) => rangeOf(map, twoHourSlots(date))?.range).filter((value): value is number => value != null);
  const onRanges = sessions.map((date) => rangeOf(map, overnightSlots(date))?.range).filter((value): value is number => value != null);
  const dayRanges = sessions.map((date) => rangeOf(map, rthSlots(date))?.range).filter((value): value is number => value != null);
  const spikeRanges = sessions.map((date) => map.get(key(date, SPIKE_BAR))).filter((bar): bar is Bar => bar != null).map((bar) => bar.high - bar.low);

  const prior = previousCashSession(session);
  const priorRange = prior ? rangeOf(map, rthSlots(prior)) : null;
  const priorClose = prior ? lastClose(map, prior) : null;
  const lastFullSession = sessions.at(-1) ?? null;
  const lastFullRange = lastFullSession ? rangeOf(map, rthSlots(lastFullSession)) : null;
  const onStats = onStarted ? rangeOf(map, onFinished ? onWanted : finishedSlots(onWanted, now.date, now.minutes)) : null;
  const spikeBar = map.get(key(session, SPIKE_BAR));
  const spikeReady = now.date > session || (now.date === session && now.minutes >= SPIKE_BAR + BAR);
  if (spikeReady && !spikeBar) fail(`08:30-08:35 bar missing for ${session}`);
  const bar0830 = spikeReady && spikeBar ? spikeBar.high - spikeBar.low : null;
  const median0830 = median(spikeRanges);
  const spike = bar0830 == null || median0830 == null ? null : bar0830 > 2.5 * median0830;
  if (spike == null) lines.push('spike: unavailable');

  const openBar = map.get(key(session, RTH_OPEN));
  const opened = now.date > session || (now.date === session && now.minutes >= RTH_OPEN);
  const price = opened && openBar ? openBar.open : args.last;
  const source = opened && openBar ? 'open0930' as const : 'last' as const;

  const base: PlanInputs = {
    contract: args.contract,
    planSession: session,
    sessions,
    m: median(twoHour) == null ? null : round2(median(twoHour)!),
    onRange: onStats ? round2(onStats.range) : null,
    medianOn: median(onRanges) == null ? null : round2(median(onRanges)!),
    priorRthRange: priorRange ? round2(priorRange.range) : null,
    medianDayRange: median(dayRanges) == null ? null : round2(median(dayRanges)!),
    bar0830: bar0830 == null ? null : round2(bar0830),
    median0830: median0830 == null ? null : round2(median0830),
    spike,
    price: null,
    priceSource: null,
    priorRthClose: priorClose == null ? null : round2(priorClose),
    gap: null,
    gapRatio: null,
    onHigh: onStats ? round2(onStats.high) : null,
    onLow: onStats ? round2(onStats.low) : null,
    onPositionPct: null,
    predicted: null,
    likelyLow: null,
    likelyHigh: null,
    wideLow: null,
    wideHigh: null,
    barsPass: check.status !== 'FAIL',
    barsStatus: check.status,
    barsDetail: lines.join('\n'),
    priorHalfDay: prior != null && isHalfDay(CAL, prior),
    priorSession: prior,
    lastFullSession,
    lastFullRange: lastFullRange ? round2(lastFullRange.range) : null,
    predictedHalf: null,
    likelyHalfLow: null,
    likelyHalfHigh: null,
    wideHalfLow: null,
    wideHalfHigh: null,
    predictedFull: null,
    likelyFullLow: null,
    likelyFullHigh: null,
    wideFullLow: null,
    wideFullHigh: null,
  };
  if (!Number.isFinite(price)) return base;
  return withPrice(base, price, source);
}

export async function buildPlanInputs(userId: string, args: { contract: string | null; last: number; now?: number }): Promise<PlanInputs> {
  const contract = args.contract && /^\/ES/i.test(args.contract) ? args.contract : '/ES';
  const now = args.now ?? Date.now();
  try {
    const bars = await loadBars(userId, contract, now);
    if (bars.length === 0 && contract !== '/ES') {
      const fallback = await loadBars(userId, '/ES', now);
      return planInputsFromBars(fallback, { contract: '/ES', last: args.last, now });
    }
    return planInputsFromBars(bars, { contract, last: args.last, now });
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Schwab 5-minute history failed';
    return {
      contract,
      planSession: '',
      sessions: [],
      m: null,
      onRange: null,
      medianOn: null,
      priorRthRange: null,
      medianDayRange: null,
      bar0830: null,
      median0830: null,
      spike: null,
      price: null,
      priceSource: null,
      priorRthClose: null,
      gap: null,
      gapRatio: null,
      onHigh: null,
      onLow: null,
      onPositionPct: null,
      predicted: null,
      likelyLow: null,
      likelyHigh: null,
      wideLow: null,
      wideHigh: null,
      barsPass: false,
      barsStatus: 'FAIL',
      barsDetail: detail.slice(0, 180),
      priorHalfDay: false,
      priorSession: null,
      lastFullSession: null,
      lastFullRange: null,
      predictedHalf: null,
      likelyHalfLow: null,
      likelyHalfHigh: null,
      wideHalfLow: null,
      wideHalfHigh: null,
      predictedFull: null,
      likelyFullLow: null,
      likelyFullHigh: null,
      wideFullLow: null,
      wideFullHigh: null,
    };
  }
}
