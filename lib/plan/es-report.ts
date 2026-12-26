import { refreshSchwabAccess, schwabAccessToken } from '@/lib/schwab/oauth';
import { addCalendarDays, nextWeekday, nyDate, previousWeekday } from './dates';
import { lastCompletedSession, previousSession, sessionCloseMinute, sessionInProgress } from './market-calendar';
import { PlanSourceError } from './errors';
import { EsGexReport, EsLevel, formatReport } from './es-format';
import { buildPlanInputs } from './plan-inputs';
import { formatPlanInputs } from './plan-inputs-format';
import {
  chooseLevels,
  GEX_THRESHOLD,
  GexExpiryScope,
  GexGammaModel,
  GexContract,
  gammaAt,
  nextMonthlyOpex,
  regimeAt,
  roundQuarter,
  sandEdges,
  strikeRows,
  strikesFromContracts,
  zeroGammaSpot,
} from './gex-math';

const MARKET = 'https://api.schwabapi.com/marketdata/v1';
const YEAR_MS = 365.25 * 24 * 60 * 60 * 1000;

export type { EsGexReport } from './es-format';

async function getJson(userId: string, apiPath: string, params: Record<string, string>) {
  const load = async (token: string) => {
    const url = new URL(`${MARKET}${apiPath}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
      cache: 'no-store',
    });
    const text = await response.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 500) }; }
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

function nyParts(ms: number) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    minutes: Number(pick('hour')) * 60 + Number(pick('minute')),
    stamp: `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}:${pick('second')} ET`,
  };
}

function stamp(value: unknown): string {
  const ms = epochMs(value);
  if (ms == null || ms <= 0) return 'MISSING';
  return nyParts(ms).stamp;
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

function contractsFromChain(body: any, now: number): GexContract[] {
  const contracts: GexContract[] = [];
  const sides: Array<['call' | 'put', any]> = [['call', body?.callExpDateMap], ['put', body?.putExpDateMap]];
  for (const [type, map] of sides) {
    if (!map || typeof map !== 'object') continue;
    for (const [expKey, strikes] of Object.entries(map as Record<string, any>)) {
      const expiration = expKey.split(':')[0];
      if (!strikes || typeof strikes !== 'object') continue;
      for (const rows of Object.values(strikes as Record<string, any>)) {
        const row = Array.isArray(rows) ? rows[0] : rows;
        const strike = positive(row?.strikePrice);
        const openInterest = num(row?.openInterest) ?? 0;
        const gamma = num(row?.gamma) ?? 0;
        const rawIv = num(row?.volatility) ?? 0;
        const iv = rawIv > 3 ? rawIv / 100 : rawIv;
        const expiryMs = row?.expirationDate ? Date.parse(row.expirationDate) : NaN;
        const years = Number.isFinite(expiryMs) ? (expiryMs - now) / YEAR_MS : 0;
        if (strike == null) continue;
        contracts.push({ strike, expiration, type, root: contractRoot(row), openInterest, gamma, iv, years });
      }
    }
  }
  return contracts;
}

function openInterest(contracts: GexContract[]): number {
  return contracts.reduce((sum, contract) => sum + Math.max(0, contract.openInterest), 0);
}

const OCC_SYMBOL = /^([A-Z]+)(\d{6})([CP])(\d{8})$/;

function contractRoot(row: any): string {
  const named = String(row?.optionRoot || '').toUpperCase();
  if (named) return named;
  const match = OCC_SYMBOL.exec(String(row?.symbol || '').replace(/\s+/g, ''));
  return match ? match[1] : '';
}

function oiKey(root: string, expiration: string, type: 'call' | 'put', strike: number): string {
  return `${root}|${expiration}|${type}|${Math.round(strike * 1000)}`;
}

/** Schwab often returns SPX open interest as 0. Cboe's delayed chain is the same OCC figure. */
async function cboeOpenInterest(): Promise<Map<string, number> | null> {
  try {
    const response = await fetch('https://cdn.cboe.com/api/global/delayed_quotes/options/_SPX.json', {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://www.cboe.com/',
      },
      cache: 'no-store',
      redirect: 'follow',
    });
    if (!response.ok) return null;
    const body = await response.json();
    const options = body?.data?.options;
    if (!Array.isArray(options)) return null;
    const table = new Map<string, number>();
    for (const row of options) {
      const match = OCC_SYMBOL.exec(String(row?.option || ''));
      const interest = num(row?.open_interest);
      if (!match || interest == null || interest <= 0) continue;
      const ymd = match[2];
      const expiration = `20${ymd.slice(0, 2)}-${ymd.slice(2, 4)}-${ymd.slice(4, 6)}`;
      const type = match[3] === 'C' ? 'call' as const : 'put' as const;
      table.set(oiKey(match[1], expiration, type, Number(match[4]) / 1000), interest);
    }
    return table.size ? table : null;
  } catch {
    return null;
  }
}

async function fillCboeOpenInterest(contracts: GexContract[]): Promise<boolean> {
  const table = await cboeOpenInterest();
  if (!table) return false;
  let filled = 0;
  for (const contract of contracts) {
    if (contract.openInterest > 0 || !contract.root) continue;
    const interest = table.get(oiKey(contract.root, contract.expiration, contract.type, contract.strike));
    if (interest == null || interest <= 0) continue;
    contract.openInterest = interest;
    filled += 1;
  }
  return filled > 0;
}

function quoteNode(payload: any, symbol: string): any {
  if (!payload || typeof payload !== 'object') return null;
  if (payload[symbol]) return payload[symbol];
  const wanted = symbol.replace(/^\//, '').replace(/^\$/, '').toUpperCase();
  const key = Object.keys(payload).find((item) => {
    const node = payload[item];
    const product = String(node?.reference?.product || '').replace(/^\//, '').toUpperCase();
    const bare = item.replace(/^\//, '').replace(/^\$/, '').toUpperCase();
    return bare === wanted || product === wanted || (symbol.startsWith('/') && item.toUpperCase().startsWith(symbol.toUpperCase()));
  });
  return key ? payload[key] : null;
}

function priceOf(node: any): { last: number | null; close: number | null; time: unknown; symbol: string | null } {
  const quote = node?.quote ?? {};
  const reference = node?.reference ?? {};
  return {
    last: positive(quote.lastPrice, quote.mark, node?.last),
    close: positive(quote.settlementPrice, reference.futureSettlementPrice, quote.closePrice, node?.close),
    time: quote.tradeTime ?? quote.quoteTime ?? node?.quoteTime ?? node?.tradeTime,
    symbol: typeof node?.symbol === 'string' ? node.symbol : null,
  };
}

function bn(value: number): string {
  return (value / 1e9).toFixed(2);
}

function sessionStats(candles: any[], accept: (date: string, minutes: number) => boolean) {
  let high: number | null = null;
  let low: number | null = null;
  let volume = 0;
  let weighted = 0;
  for (const candle of candles) {
    const when = nyParts(Number(candle.datetime));
    if (!accept(when.date, when.minutes)) continue;
    const barHigh = num(candle.high);
    const barLow = num(candle.low);
    const close = num(candle.close);
    const barVolume = num(candle.volume) ?? 0;
    if (barHigh != null) high = high == null ? barHigh : Math.max(high, barHigh);
    if (barLow != null) low = low == null ? barLow : Math.min(low, barLow);
    if (close != null && barVolume > 0 && barHigh != null && barLow != null) {
      weighted += ((barHigh + barLow + close) / 3) * barVolume;
      volume += barVolume;
    }
  }
  return {
    high: high == null ? null : roundQuarter(high),
    low: low == null ? null : roundQuarter(low),
    vwap: volume > 0 ? roundQuarter(weighted / volume) : null,
  };
}

async function esStructure(userId: string) {
  const missing = {
    priorRthHigh: null,
    priorRthLow: null,
    priorRthVwap: null,
    overnightHigh: null,
    overnightLow: null,
    overnightVwap: null,
  };
  const history = await getJson(userId, '/pricehistory', {
    symbol: '/ES',
    periodType: 'day',
    period: '5',
    frequencyType: 'minute',
    frequency: '1',
    needExtendedHoursData: 'true',
  });
  const candles = Array.isArray(history.body?.candles) ? history.body.candles : [];
  if (history.status !== 200 || candles.length === 0) return missing;
  const now = nyParts(Date.now());
  const rthDates = ([...new Set(candles.map((candle: any) => nyParts(Number(candle.datetime)).date))] as string[])
    .filter((date) => candles.some((candle: any) => {
      const when = nyParts(Number(candle.datetime));
      return when.date === date && when.minutes >= 9 * 60 + 30 && when.minutes < 16 * 60;
    }))
    .sort();
  const priorRth = rthDates.filter((date) => date < now.date || (date === now.date && now.minutes >= 16 * 60)).at(-1);
  const overnightDate = now.minutes >= 18 * 60 ? now.date : addCalendarDays(now.date, -1);
  const rth = priorRth
    ? sessionStats(candles, (date, minutes) => date === priorRth && minutes >= 9 * 60 + 30 && minutes < 16 * 60)
    : { high: null, low: null, vwap: null };
  const overnight = sessionStats(candles, (date, minutes) => {
    if (minutes >= 18 * 60) return date === overnightDate;
    if (minutes < 9 * 60 + 30) return date === addCalendarDays(overnightDate, 1);
    return false;
  });
  return {
    priorRthHigh: rth.high,
    priorRthLow: rth.low,
    priorRthVwap: rth.vwap,
    overnightHigh: overnight.high,
    overnightLow: overnight.low,
    overnightVwap: overnight.vwap,
  };
}

async function expirationDates(userId: string, symbol: string, today: string, opex: string, allExpirations: boolean): Promise<string[]> {
  const listed = await getJson(userId, '/expirationchain', { symbol });
  const expirationList = Array.isArray(listed.body?.expirationList) ? listed.body.expirationList : [];
  return expirationList
    .map((item: any) => String(item.expirationDate))
    .filter((date: string) => date >= today && (allExpirations || date <= opex));
}

async function readBook(userId: string, symbol: string, dates: string[], now: number) {
  const contracts: GexContract[] = [];
  const roots = new Set<string>();
  const expiries: string[] = [];
  let chainTime: unknown = null;
  let spot: number | null = null;
  let priorClose: number | null = null;
  let chainStatus = 'MISSING';
  let delayed: boolean | null = null;
  let sample: Record<string, unknown> | null = null;
  let oiSource: 'schwab' | 'cboe' = 'schwab';
  for (const date of dates) {
    let response = await getJson(userId, '/chains', {
      symbol,
      contractType: 'ALL',
      strategy: 'SINGLE',
      includeUnderlyingQuote: 'true',
      strikeCount: '80',
      fromDate: date,
      toDate: date,
    });
    if (response.status >= 500) {
      response = await getJson(userId, '/chains', {
        symbol,
        contractType: 'ALL',
        strategy: 'SINGLE',
        includeUnderlyingQuote: 'true',
        strikeCount: '40',
        fromDate: date,
        toDate: date,
      });
    }
    if (symbol === '$SPX') {
      chainStatus = String(response.body?.status ?? response.status);
      if (typeof response.body?.isDelayed === 'boolean') delayed = response.body.isDelayed;
    }
    if (response.status !== 200 || response.body?.status !== 'SUCCESS') continue;
    for (const map of [response.body.callExpDateMap, response.body.putExpDateMap]) {
      if (!map) continue;
      for (const strikes of Object.values(map as Record<string, any>)) {
        for (const rows of Object.values(strikes as Record<string, any>)) {
          const row = Array.isArray(rows) ? rows[0] : rows;
          if (symbol === '$SPX' && row && !sample) sample = row;
          if (row?.optionRoot) roots.add(String(row.optionRoot));
        }
      }
    }
    if (chainTime == null) chainTime = response.body?.underlying?.quoteTime;
    spot = spot ?? positive(response.body?.underlying?.last, response.body?.underlying?.mark);
    priorClose = priorClose ?? positive(response.body?.underlying?.close);
    const parsed = contractsFromChain(response.body, now);
    if (parsed.length > 0) expiries.push(date);
    contracts.push(...parsed);
  }
  if (symbol === '$SPX' && openInterest(contracts) <= 0 && await fillCboeOpenInterest(contracts)) {
    oiSource = 'cboe';
  }
  const oiSum = openInterest(contracts);
  const oiMax = contracts.reduce((max, contract) => Math.max(max, contract.openInterest), 0);
  return { contracts, roots, chainTime, spot, priorClose, oiSum, oiMax, expirations: dates.length, expiries, chainStatus, delayed, sample, oiSource };
}

function completedSession(now: number, calendar: 'CME_Equity' | 'NYSE'): string {
  const parts = nyParts(now);
  return lastCompletedSession(calendar, parts.date, parts.minutes) ?? previousWeekday(parts.date);
}

function cashSessionOpen(now: number): boolean {
  const parts = nyParts(now);
  return sessionInProgress('NYSE', parts.date, parts.minutes);
}

function epochMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 0 && value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return parsed > 0 && parsed < 1e12 ? parsed * 1000 : parsed;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function timeDate(value: unknown): string | null {
  const ms = epochMs(value);
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return null;
  return nyParts(ms).date;
}

function rolledClose(quote: any, session: string, liveField: 'last' | 'regular'): { price: number; source: string; date: string } | null {
  const tradeDate = timeDate(liveField === 'regular' ? quote?.regular?.regularMarketTradeTime : quote?.tradeTime);
  const live = positive(liveField === 'regular' ? quote?.regular?.regularMarketLastPrice : quote?.lastPrice);
  const close = positive(quote?.closePrice ?? quote?.quote?.closePrice);
  // The expected session is already complete, so that session's last trade is the close.
  // Schwab can leave securityStatus at Normal after a half-day close.
  if (liveField === 'last' && tradeDate === session && live != null) {
    return { price: live, source: 'quote.lastPrice', date: tradeDate };
  }
  if (liveField === 'regular' && tradeDate === session && live != null) {
    return { price: live, source: 'regular.regularMarketLastPrice', date: tradeDate };
  }
  if (tradeDate && tradeDate > session && close != null) {
    return { price: close, source: 'quote.closePrice', date: previousSession('NYSE', tradeDate) ?? previousWeekday(tradeDate) };
  }
  return null;
}

function selfCheck(rows: { label: string; pass: boolean; status?: 'PASS' | 'WARN' | 'FAIL'; detail: string }[]): { ok: boolean; text: string } {
  return {
    ok: rows.every((row) => (row.status ?? (row.pass ? 'PASS' : 'FAIL')) !== 'FAIL'),
    text: ['SELF_CHECK', ...rows.map((row) => {
      const status = row.status ?? (row.pass ? 'PASS' : 'FAIL');
      const [first, ...rest] = row.detail.split('\n');
      return [`${row.label.padEnd(18)}${status}  ${first}`, ...rest.map((line) => `${''.padEnd(18)}${line}`)].join('\n');
    })].join('\n'),
  };
}

/** A settleTime before that session's close is Schwab still showing the prior settlement. */
function esSettlement(quote: any, reference: any): { price: number; date: string; stamp: string; early: boolean } | null {
  const price = positive(reference?.futureSettlementPrice);
  const ms = epochMs(quote?.settleTime);
  if (price == null || ms == null) return null;
  const parts = nyParts(ms);
  const closeMinute = sessionCloseMinute('CME_Equity', parts.date);
  const early = parts.minutes < closeMinute;
  return {
    price,
    date: early ? (previousSession('CME_Equity', parts.date) ?? previousWeekday(parts.date)) : parts.date,
    stamp: parts.stamp,
    early,
  };
}

function sessionQuote(node: any, esSession: string, spxSession: string): { es: { price: number; source: string; date: string }; spx: { price: number; source: string; date: string }; spy: { price: number; source: string; date: string } } | null {
  const es = esSettlement(node.es?.quote, node.es?.reference);
  const spx = rolledClose(node.spx?.quote, spxSession, 'last');
  const spy = rolledClose({
    closePrice: node.spy?.quote?.closePrice,
    regular: node.spy?.regular,
  }, spxSession, 'regular');
  if (es == null || es.date !== esSession || !spx || !spy) return null;
  return {
    es: { price: es.price, source: 'reference.futureSettlementPrice', date: es.date },
    spx,
    spy,
  };
}

function spxOiReason(book: { chainStatus: string; roots: Set<string>; oiSum: number; sample: Record<string, unknown> | null }): string {
  if (book.chainStatus !== 'SUCCESS') return 'symbol';
  const roots = [...book.roots];
  if (!roots.includes('SPX') && !roots.includes('SPXW')) return 'root';
  if (book.oiSum <= 0 && book.sample && Number(book.sample.gamma) > 0) return 'entitlement';
  if (book.oiSum <= 0) return 'entitlement';
  return 'ok';
}

export async function buildEsGex(userId: string, options: { allExpirations?: boolean; proxy?: boolean; expiryScope?: GexExpiryScope; gammaModel?: GexGammaModel }): Promise<{ report: EsGexReport; contract: string | null }> {
  const today = nyDate();
  const opex = nextMonthlyOpex(today);
  const now = Date.now();
  const expiryScope: GexExpiryScope = options.expiryScope ?? (options.allExpirations === false ? 'monthly' : 'all');
  const gammaModel: GexGammaModel = options.gammaModel ?? 'intraday';
  const zeroDte = nyParts(now).minutes >= 16 * 60 ? nextWeekday(today) : today;
  const spxDates = await expirationDates(userId, '$SPX', zeroDte, opex, expiryScope === 'all');
  const scopeDates = expiryScope === '0dte' ? spxDates.filter((date) => date === zeroDte) : spxDates;
  const spxBook = await readBook(userId, '$SPX', scopeDates, now);
  let book = spxBook;
  let proxy = false;
  let bookFail: string | null = null;
  if (book.oiSum <= 0 || book.oiMax <= 0) {
    if (!options.proxy) {
      bookFail = 'SPX open interest is 0. Schwab returned the chain with no open interest, so there is no SPX book to calculate. SPY was not used.';
    } else {
      const spyDates = await expirationDates(userId, 'SPY', zeroDte, opex, expiryScope === 'all');
      const spyScope = expiryScope === '0dte' ? spyDates.filter((date) => date === zeroDte) : spyDates;
      const spy = await readBook(userId, 'SPY', spyScope, now);
      if (spy.oiSum <= 0 || spy.oiMax <= 0) {
        bookFail = 'SPX open interest is 0 and the SPY proxy chain is empty.';
      } else {
        book = spy;
        proxy = true;
      }
    }
  }
  const bookName = proxy ? 'SPY' as const : 'SPX' as const;
  const contracts = book.contracts.filter((contract) => contract.expiration >= zeroDte);
  const expiries = book.expiries.filter((date) => date >= zeroDte);

  const quotes = await getJson(userId, '/quotes', { symbols: '$SPX,$VIX,/ES,SPY' });
  const esNode = quoteNode(quotes.body, '/ES');
  const spxNode = quoteNode(quotes.body, '$SPX');
  const spyNode = quoteNode(quotes.body, 'SPY');
  const vixNode = quoteNode(quotes.body, '$VIX');
  const es = priceOf(esNode);
  const esLast = roundQuarter(es.last ?? es.close ?? NaN);
  const esSession = completedSession(now, 'CME_Equity');
  const spxSession = completedSession(now, 'NYSE');
  const settlement = esSettlement(esNode?.quote, esNode?.reference);
  const spxClose = rolledClose(spxNode?.quote, spxSession, 'last');
  const chainMs = epochMs(book.chainTime);
  const ageMin = chainMs == null ? null : (now - chainMs) / 60000;
  const chainClock = chainMs == null ? null : nyParts(chainMs);
  const sessionOpen = cashSessionOpen(now);
  const spxCloseMinute = sessionCloseMinute('NYSE', spxSession);
  const chainPass = chainClock != null && ageMin != null && (
    sessionOpen
      ? ageMin <= 15 && ageMin >= -2
      : chainClock.date === spxSession && chainClock.minutes >= spxCloseMinute
  );
  const settlePass = settlement != null && settlement.date === esSession;
  const spxPass = spxClose != null && spxClose.date === spxSession;
  const bookPass = bookFail == null && (!proxy || options.proxy === true);
  const planInputs = await buildPlanInputs(userId, {
    contract: es.symbol,
    last: Number.isFinite(esLast) ? esLast : (es.last ?? es.close ?? NaN),
    now,
  });
  const checked = selfCheck([
    {
      label: 'CHAIN_TIME',
      pass: chainPass,
      detail: chainMs == null || ageMin == null
        ? 'MISSING'
        : sessionOpen
          ? `${stamp(chainMs)} age ${Math.max(0, Math.round(ageMin))} min`
          : `${stamp(chainMs)} ${chainPass ? 'cash close' : `expected the ${spxSession} close`}`,
    },
    {
      label: 'ES_SETTLE_DATE',
      pass: settlePass,
      detail: settlement == null
        ? `MISSING expected ${esSession}`
        : `${settlement.date} ${settlement.price.toFixed(2)}${settlement.early ? ` settleTime ${settlement.stamp}` : ''} expected ${esSession}`,
    },
    {
      label: 'SPX_CLOSE_DATE',
      pass: spxPass,
      detail: spxClose == null ? `MISSING expected ${spxSession}` : `${spxClose.date} ${spxClose.price.toFixed(2)} expected ${spxSession}`,
    },
    {
      label: 'BOOK',
      pass: bookPass,
      detail: bookFail ?? (proxy ? 'SPY PROXY' : 'SPX'),
    },
    {
      label: 'PLAN_BARS',
      pass: planInputs.barsStatus !== 'FAIL',
      status: planInputs.barsStatus,
      detail: planInputs.barsDetail,
    },
  ]);
  if (!checked.ok) throw new PlanSourceError(`${checked.text}\n\n${formatPlanInputs(planInputs)}`);
  const session = sessionQuote({ es: esNode, spx: spxNode, spy: spyNode }, esSession, spxSession);
  if (!Number.isFinite(esLast) || !session) {
    throw new PlanSourceError(`${checked.text}\n\nSchwab did not return the ${esSession} CME settlement and the ${spxSession} cash close.\n\n${formatPlanInputs(planInputs)}`);
  }
  const esPriorSettle = roundQuarter(session.es.price);
  const spxPriorClose = session.spx.price;
  const spyPriorClose = session.spy.price;
  const basis = esPriorSettle - spxPriorClose;
  const ratio = spyPriorClose > 0 ? esPriorSettle / spyPriorClose : null;
  if (proxy && (ratio == null || ratio <= 0)) {
    throw new PlanSourceError('Schwab did not return the SPY prior close.');
  }
  const spotUsed = proxy ? esLast / ratio! : esLast - basis;
  const toEs = (strike: number) => roundQuarter(proxy ? strike * ratio! : strike + basis);
  const rows = strikesFromContracts(contracts, spotUsed, zeroDte, gammaModel);
  const flip = zeroGammaSpot(contracts, spotUsed, gammaModel);
  const flipExpiries = [...new Set(contracts.filter((contract) => gammaAt(contract, spotUsed, gammaModel) !== 0).map((contract) => contract.expiration))].sort();
  const flipEs = flip == null ? null : toEs(flip.price);
  const threshold = GEX_THRESHOLD[bookName];
  const priced = strikeRows(rows, toEs, threshold);
  const sand = sandEdges(priced, esLast);
  const selected = chooseLevels(priced, esLast);
  if (sand) {
    for (const edge of [sand.left, sand.right]) {
      if (!selected.some((level) => level.spx === edge.spx)) selected.push(edge);
    }
    selected.sort((a, b) => b.es - a.es);
  }
  const totals = rows.reduce((sum, row) => ({
    call: sum.call + row.call,
    put: sum.put + row.put,
  }), { call: 0, put: 0 });
  const levels: EsLevel[] = selected.map((level) => ({
    es: level.es,
    strike: level.spx,
    book: bookName,
    type: level.kind === 'magnet' ? 'MAGNET' : 'SPEED_BUMP',
    netBn: Number((level.net / 1e9).toFixed(2)),
    callBn: Number((level.call / 1e9).toFixed(2)),
    putBn: Number((level.put / 1e9).toFixed(2)),
    dteCall: Number((level.call0Share * 100).toFixed(1)),
    dtePut: Number((level.put0Share * 100).toFixed(1)),
    distance: Number((level.es - esLast).toFixed(2)),
    material: level.material,
  }));
  const report: Omit<EsGexReport, 'text'> = {
    selfCheck: checked.text,
    book: bookName,
    proxy,
    chainTime: stamp(book.chainTime),
    priceTime: stamp(es.time),
    oiDate: spxBook.oiSource === 'cboe' ? 'OI = Cboe delayed OCC. Schwab open interest was 0.' : `OI = prior close (OCC) ${today}`,
    expiries,
    zeroDte,
    expiryScope,
    gammaModel,
    esLast,
    esPriorSettle,
    esSettleDate: session.es.date,
    esSettleSource: session.es.source,
    spxPriorClose,
    spxCloseDate: session.spx.date,
    spxCloseSource: session.spx.source,
    spyPriorClose: proxy ? spyPriorClose : null,
    spyCloseDate: proxy ? session.spy.date : null,
    spyCloseSource: proxy ? session.spy.source : null,
    spxOiReason: spxBook.oiSource === 'cboe' ? 'cboe' : spxOiReason(spxBook),
    spxRoots: [...spxBook.roots].sort(),
    spxDelayed: spxBook.delayed,
    spxSample: {
      symbol: '$SPX',
      status: spxBook.chainStatus,
      isDelayed: spxBook.delayed,
      roots: [...spxBook.roots],
      contract: spxBook.sample,
    },
    spotUsed: Number(spotUsed.toFixed(2)),
    thresholdBn: threshold / 1e9,
    basis: proxy ? null : Number(basis.toFixed(2)),
    ratio: proxy ? ratio : null,
    flipStrike: flip == null ? null : Number(flip.price.toFixed(2)),
    flipEs,
    flipSlice: flipExpiries,
    flipSpot: Number(spotUsed.toFixed(2)),
    flipGrid: flip == null ? 'NONE' : `${flip.low}-${flip.high}`,
    flipContracts: flip?.contracts ?? 0,
    regime: regimeAt(esLast, flipEs),
    distanceToFlip: flipEs == null ? null : Number((esLast - flipEs).toFixed(2)),
    sandLow: sand?.low ?? null,
    sandHigh: sand?.high ?? null,
    levels,
    totals: {
      callBn: Number(bn(totals.call)),
      putBn: Number(bn(totals.put)),
      netBn: Number(bn(totals.call - totals.put)),
    },
    vix: positive(vixNode?.quote?.lastPrice, vixNode?.quote?.mark),
    structure: await esStructure(userId),
    planInputs,
  };
  const full = { ...report, text: formatReport(report) };
  const symbol = es.symbol ?? '/ES';
  const labeled = proxy ? `${symbol} via SPY` : symbol;
  return { report: full, contract: labeled.length <= 20 ? labeled : (proxy ? 'ES via SPY' : symbol) };
}

export function reportJson(report: EsGexReport): unknown {
  const { text: _text, ...data } = report;
  return data;
}

export async function liveEsQuote(userId: string): Promise<{ esLast: number; vix: number | null; priceTime: string } | null> {
  const quotes = await getJson(userId, '/quotes', { symbols: '$VIX,/ES' });
  const es = priceOf(quoteNode(quotes.body, '/ES'));
  const vixNode = quoteNode(quotes.body, '$VIX');
  const esLast = roundQuarter(es.last ?? NaN);
  if (!Number.isFinite(esLast)) return null;
  return {
    esLast,
    vix: positive(vixNode?.quote?.lastPrice, vixNode?.quote?.mark),
    priceTime: stamp(es.time),
  };
}
