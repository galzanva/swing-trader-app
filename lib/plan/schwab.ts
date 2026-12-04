import { PlanSourceError } from './errors';
import { refreshSchwabAccess, schwabAccessToken } from '@/lib/schwab/oauth';
import { OptionContract, OptionsBook, PlanTicker, PriceScale, Underlying } from './types';

const MARKET = 'https://api.schwabapi.com/marketdata/v1';

const INDEX_SYMBOL: Record<Underlying, string> = { SPX: '$SPX', NDX: '$NDX' };
const PROXY_SYMBOL: Record<Underlying, string> = { SPX: 'SPY', NDX: 'QQQ' };
const FUTURES_SYMBOL: Record<'ES' | 'NQ', string> = { ES: '/ES', NQ: '/NQ' };

export interface SchwabMarket {
  book: OptionsBook;
  indexSpot: number;
  indexPriorClose: number;
  priorSettle: number;
  referencePrice: number;
  scale: PriceScale;
  contract: string | null;
  vix: number | null;
}

interface Quote {
  last: number | null;
  close: number | null;
}

export async function marketGet(userId: string, path: string, params: Record<string, string>): Promise<any> {
  const load = async (token: string) => {
    const url = new URL(`${MARKET}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      cache: 'no-store',
    });
    const text = await response.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { response, body, text };
  };

  let token = await schwabAccessToken(userId);
  let result = await load(token);
  if (result.response.status === 401) {
    token = await refreshSchwabAccess(userId);
    result = await load(token);
  }
  if (!result.response.ok) {
    const detail = result.body?.message || result.body?.error_description || result.body?.error || result.text.slice(0, 180) || result.response.statusText;
    throw new PlanSourceError(`Schwab market data failed (${result.response.status}): ${detail}`);
  }
  return result.body;
}

function positive(...values: unknown[]): number | null {
  for (const value of values) {
    const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    if (Number.isFinite(number) && number > 0) return number;
  }
  return null;
}

function readQuote(node: any): Quote {
  const quote = node?.quote ?? {};
  const reference = node?.reference ?? {};
  return {
    last: positive(quote.lastPrice, quote.mark, quote.last, node?.lastPrice, node?.mark, node?.last),
    close: positive(
      quote.settlementPrice,
      reference.futureSettlementPrice,
      quote.closePrice,
      quote.close,
      node?.closePrice,
      node?.close,
      reference.previousClose,
    ),
  };
}

function rootSymbol(symbol: string): string {
  return symbol.replace(/^\//, '').replace(/^\$/, '').toUpperCase();
}

/** Schwab answers a root like /ES with the active contract, for example /ESZ26. */
function quoteFor(payload: any, symbol: string): { quote: Quote; contract: string | null } {
  const missing = { quote: { last: null, close: null }, contract: null };
  if (!payload || typeof payload !== 'object') return missing;
  const entries = Object.entries(payload as Record<string, any>);
  const wanted = rootSymbol(symbol);
  const match = entries.find(([key, node]) => {
    if (key === symbol || rootSymbol(key) === wanted || rootSymbol(String(node?.symbol || '')) === wanted) return true;
    const product = rootSymbol(String(node?.reference?.product || ''));
    return product === wanted || (symbol.startsWith('/') && key.toUpperCase().startsWith(symbol.toUpperCase()));
  });
  if (!match) return missing;
  const [key, node] = match;
  return { quote: readQuote(node), contract: typeof node?.symbol === 'string' ? node.symbol : key };
}

function contractsFromMap(map: any, type: 'call' | 'put', from: string, to: string): OptionContract[] {
  const contracts: OptionContract[] = [];
  if (!map || typeof map !== 'object') return contracts;
  for (const [expirationKey, strikes] of Object.entries(map as Record<string, any>)) {
    const expiration = expirationKey.split(':')[0];
    if (expiration < from || expiration > to) continue;
    if (!strikes || typeof strikes !== 'object') continue;
    for (const [strikeKey, rows] of Object.entries(strikes as Record<string, any>)) {
      const row = Array.isArray(rows) ? rows[0] : rows;
      const gamma = Number(row?.gamma);
      const openInterest = Number(row?.openInterest);
      contracts.push({
        strike: positive(row?.strikePrice, strikeKey) ?? Number(strikeKey),
        expiration,
        type,
        gamma: Number.isFinite(gamma) ? gamma : null,
        openInterest: Number.isFinite(openInterest) ? openInterest : null,
      });
    }
  }
  return contracts.filter((contract) => Number.isFinite(contract.strike));
}

function chainBook(body: any, underlying: Underlying, from: string, to: string): { book: OptionsBook; openInterest: number } {
  const quote = body?.underlying ?? {};
  const spot = positive(quote.last, quote.mark, quote.lastPrice, body?.underlyingPrice);
  const priorClose = positive(quote.close, quote.closePrice) ?? spot;
  if (spot == null || priorClose == null) {
    throw new PlanSourceError(`Schwab did not return a price for ${underlying}.`);
  }
  if (body?.status && body.status !== 'SUCCESS') {
    throw new PlanSourceError(`Schwab option chain for ${underlying} returned ${body.status}.`);
  }
  const contracts = [
    ...contractsFromMap(body?.callExpDateMap, 'call', from, to),
    ...contractsFromMap(body?.putExpDateMap, 'put', from, to),
  ];
  const openInterest = contracts.reduce((sum, contract) => sum + (contract.openInterest || 0), 0);
  return {
    openInterest,
    book: {
      provider: 'schwab',
      underlying,
      spot,
      priorClose,
      asOf: null,
      contracts,
    },
  };
}

async function optionalChain(userId: string, symbol: string, underlying: Underlying, from: string, to: string) {
  try {
    return await fetchChain(userId, symbol, underlying, from, to);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/Connect Schwab|expired|did not return a token|\(401\)/.test(message)) throw error;
    return null;
  }
}

async function fetchChain(userId: string, symbol: string, underlying: Underlying, from: string, to: string) {
  const body = await marketGet(userId, '/chains', {
    symbol,
    contractType: 'ALL',
    strategy: 'SINGLE',
    includeUnderlyingQuote: 'true',
    strikeCount: '40',
    fromDate: from,
    toDate: to,
  });
  return chainBook(body, underlying, from, to);
}

function requirePrice(quote: Quote, label: string): { last: number; close: number } {
  const close = quote.close ?? quote.last;
  const last = quote.last ?? quote.close;
  if (last == null || close == null) throw new PlanSourceError(`Schwab did not return a ${label} quote.`);
  return { last, close };
}

export async function fetchSchwabMarket(userId: string, ticker: PlanTicker, from: string, to: string): Promise<SchwabMarket> {
  const underlying: Underlying = ticker === 'NQ' || ticker === 'QQQ' ? 'NDX' : 'SPX';
  const indexSymbol = INDEX_SYMBOL[underlying];
  const proxySymbol = PROXY_SYMBOL[underlying];
  const futuresSymbol = ticker === 'ES' || ticker === 'NQ' ? FUTURES_SYMBOL[ticker] : null;
  const quoteSymbols = [indexSymbol, '$VIX', proxySymbol, futuresSymbol].filter((symbol): symbol is string => Boolean(symbol));
  const quotes = await marketGet(userId, '/quotes', { symbols: quoteSymbols.join(',') });
  const index = requirePrice(quoteFor(quotes, indexSymbol).quote, indexSymbol);
  const vix = quoteFor(quotes, '$VIX').quote.last;

  const indexChain = await optionalChain(userId, indexSymbol, underlying, from, to);
  if (futuresSymbol && (!indexChain || indexChain.openInterest <= 0)) {
    throw new PlanSourceError(`Schwab returned no open interest for ${indexSymbol}. SPY is not used as the ES or NQ book.`);
  }
  const useProxy = !indexChain || indexChain.openInterest <= 0;
  const proxyChain = useProxy ? await optionalChain(userId, proxySymbol, underlying, from, to) : null;
  const selected = useProxy ? proxyChain : indexChain;
  if (!selected || selected.openInterest <= 0) {
    throw new PlanSourceError(`Schwab returned no open interest for ${indexSymbol} or ${proxySymbol}.`);
  }

  if (futuresSymbol) {
    const futuresQuote = quoteFor(quotes, futuresSymbol);
    const futures = requirePrice(futuresQuote.quote, futuresSymbol);
    return {
      book: selected.book,
      indexSpot: index.last,
      indexPriorClose: index.close,
      priorSettle: futures.close,
      referencePrice: futures.last,
      scale: { mode: 'add', value: futures.close - index.close },
      contract: futuresQuote.contract,
      vix,
    };
  }

  const etf = requirePrice(quoteFor(quotes, ticker).quote, ticker);
  if (useProxy) {
    return {
      book: { ...selected.book, spot: etf.last, priorClose: etf.close },
      indexSpot: index.last,
      indexPriorClose: index.close,
      priorSettle: etf.close,
      referencePrice: etf.last,
      scale: { mode: 'ratio', value: 1 },
      contract: null,
      vix,
    };
  }
  const ratio = index.close > 0 ? etf.close / index.close : 0;
  if (!Number.isFinite(ratio) || ratio <= 0) {
    throw new PlanSourceError(`Could not scale ${underlying} strikes into ${ticker}.`);
  }
  return {
    book: selected.book,
    indexSpot: index.last,
    indexPriorClose: index.close,
    priorSettle: etf.close,
    referencePrice: etf.last,
    scale: { mode: 'ratio', value: ratio },
    contract: null,
    vix,
  };
}
