import { prisma } from '@/lib/db/prisma';
import { buildEsGex, liveEsQuote } from './es-report';
import { applyLast, EsGexReport, formatReport } from './es-format';
import {
  bandsFor,
  materialLevels,
  netByStrike,
  readPlan,
  toDisplay,
  zeroGammaFlip,
} from './engine';
import { PlanSourceError } from './errors';
import { addCalendarDays, nyDate } from './dates';
import { fetchSchwabMarket } from './schwab';
import { PlanTicker, PlanView } from './types';

function isTicker(value: string): value is PlanTicker {
  return value === 'ES' || value === 'NQ' || value === 'SPY' || value === 'QQQ';
}

function toView(row: {
  id: string;
  ticker: string;
  underlying: string;
  provider: string;
  contract: string | null;
  indexSpot: number;
  indexPriorClose: number;
  priorSettle: number;
  referencePrice: number;
  scaleMode: string;
  scaleValue: number;
  vix: number | null;
  flip: number | null;
  lineInTheSand: number | null;
  regime: string;
  band: number;
  zone: number;
  createdAt: Date;
  report: unknown;
  levels: { indexStrike: number; price: number; netGamma: number; kind: string }[];
  dayPlan: { rules: unknown } | null;
}): PlanView {
  const levels = row.levels.map((level) => ({
    indexStrike: level.indexStrike,
    price: level.price,
    netGamma: level.netGamma,
    netBn: level.netGamma / 1e9,
    kind: level.kind === 'speed_bump' ? 'speed_bump' as const : 'magnet' as const,
  }));
  const rules = Array.isArray(row.dayPlan?.rules) ? row.dayPlan?.rules.filter((rule) => typeof rule === 'string') : [];
  return {
    id: row.id,
    ticker: row.ticker as PlanTicker,
    underlying: row.underlying as PlanView['underlying'],
    provider: row.provider,
    contract: row.contract,
    indexSpot: row.indexSpot,
    indexPriorClose: row.indexPriorClose,
    priorSettle: row.priorSettle,
    referencePrice: row.referencePrice,
    scale: { mode: row.scaleMode === 'ratio' ? 'ratio' : 'add', value: row.scaleValue },
    vix: row.vix,
    flip: row.flip,
    lineInTheSand: row.lineInTheSand,
    regime: row.regime as PlanView['regime'],
    band: row.band,
    zone: row.zone,
    levels,
    statements: rules as string[],
    createdAt: row.createdAt.toISOString(),
    report: row.report && typeof row.report === 'object' && !Array.isArray(row.report) && typeof (row.report as { text?: unknown }).text === 'string'
      ? row.report as PlanView['report']
      : null,
  };
}

const include = {
  levels: { orderBy: { price: 'desc' as const } },
  dayPlan: true,
};

export async function latestPlan(userId: string, ticker: PlanTicker): Promise<PlanView | null> {
  const row = await prisma.gammaSnapshot.findFirst({
    where: { userId, ticker },
    orderBy: { createdAt: 'desc' },
    include,
  });
  return row ? toView(row) : null;
}

export async function runPlan(userId: string, tickerRaw: string): Promise<PlanView> {
  if (!isTicker(tickerRaw)) throw new PlanSourceError('Ticker must be ES, NQ, SPY, or QQQ.');
  const ticker = tickerRaw;
  if (ticker === 'ES') return saveEsGex(userId);
  const today = nyDate();
  const through = addCalendarDays(today, 7);
  const market = await fetchSchwabMarket(userId, ticker, today, through);
  const nets = netByStrike(market.book.contracts, market.book.spot);
  const flipIndex = zeroGammaFlip(nets, market.book.spot);
  const flip = flipIndex == null ? null : toDisplay(flipIndex, market.scale);
  const { band, zone } = bandsFor(ticker, market.indexSpot, market.referencePrice);
  const levels = materialLevels(nets, market.scale);
  const reading = readPlan({ price: market.referencePrice, flip, band, zone, levels });

  const saved = await prisma.gammaSnapshot.create({
    data: {
      userId,
      ticker,
      underlying: market.book.underlying,
      provider: 'schwab',
      contract: market.contract,
      indexSpot: market.indexSpot,
      indexPriorClose: market.indexPriorClose,
      priorSettle: market.priorSettle,
      referencePrice: market.referencePrice,
      scaleMode: market.scale.mode,
      scaleValue: market.scale.value,
      vix: market.vix,
      flip,
      lineInTheSand: reading.lineInTheSand,
      regime: reading.regime,
      band,
      zone,
      levels: {
        create: levels.map((level) => ({
          indexStrike: level.indexStrike,
          price: level.price,
          netGamma: level.netGamma,
          kind: level.kind,
        })),
      },
      dayPlan: {
        create: {
          userId,
          ticker,
          regime: reading.regime,
          flip,
          lineInTheSand: reading.lineInTheSand,
          price: market.referencePrice,
          vix: market.vix,
          rules: reading.statements,
        },
      },
    },
    include,
  });

  return toView(saved);
}

async function saveEsGex(userId: string): Promise<PlanView> {
  try {
    const { report, contract } = await buildEsGex(userId, { allExpirations: false });
    return persistEs(userId, report, contract);
  } catch (error) {
    if (!(error instanceof PlanSourceError) || !error.message.includes('CME settlement')) throw error;
    const refreshed = await refreshSavedQuote(userId);
    if (!refreshed) throw error;
    return refreshed;
  }
}

async function refreshSavedQuote(userId: string): Promise<PlanView | null> {
  const current = await latestPlan(userId, 'ES');
  const stored = current?.report as unknown as EsGexReport | undefined;
  if (!current || !stored?.text || !Array.isArray(stored.levels)) return null;
  const live = await liveEsQuote(userId);
  if (!live) return null;
  const moved = applyLast(stored, live.esLast);
  const report = { ...moved, vix: live.vix, priceTime: live.priceTime, text: '' };
  report.text = formatReport(report);
  return persistEs(userId, report, current.contract);
}

async function persistEs(userId: string, report: EsGexReport, contract: string | null): Promise<PlanView> {
  const saved = await prisma.gammaSnapshot.create({
    data: {
      userId,
      ticker: 'ES',
      underlying: 'SPX',
      provider: 'schwab',
      contract,
      indexSpot: report.spotUsed,
      indexPriorClose: report.proxy ? (report.spyPriorClose ?? report.spxPriorClose) : report.spxPriorClose,
      priorSettle: report.esPriorSettle,
      referencePrice: report.esLast,
      scaleMode: report.proxy ? 'ratio' : 'add',
      scaleValue: report.proxy ? (report.ratio ?? 0) : (report.basis ?? 0),
      vix: report.vix,
      flip: report.flipEs,
      lineInTheSand: report.sandLow,
      regime: report.regime,
      band: 25,
      zone: 3,
      report: JSON.parse(JSON.stringify(report)),
      levels: {
        create: report.levels.map((level) => ({
          indexStrike: level.strike,
          price: level.es,
          netGamma: level.netBn * 1e9,
          kind: level.type === 'MAGNET' ? 'magnet' : 'speed_bump',
        })),
      },
      dayPlan: {
        create: {
          userId,
          ticker: 'ES',
          regime: report.regime,
          flip: report.flipEs,
          lineInTheSand: report.sandLow,
          price: report.esLast,
          vix: report.vix,
          rules: [],
        },
      },
    },
    include,
  });
  return toView(saved);
}
