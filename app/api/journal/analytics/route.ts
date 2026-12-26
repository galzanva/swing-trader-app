/**
 * GET /api/journal/analytics — Compute analytics from trade data with optional date filtering.
 * Query params: from (YYYY-MM-DD), to (YYYY-MM-DD), tz (optional; client may send for compatibility — day/dow buckets use stored calendar dates, not tz-shifted instants)
 */
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db/prisma';
import { journalStoredWeekdayShort, journalStoredYmd } from '@/lib/trade-dates';

interface BucketStats {
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPL: number;
  avgPL: number;
  avgReturn: number;
  profitFactor: number | null;
  avgR: number | null;
  totalR: number | null;
}

function computeBucket(label: string, trades: any[]): BucketStats {
  const closed = trades.filter(t => !t.isOpen && t.returnPct !== null);
  const wins = closed.filter(t => (t.profitLoss ?? 0) > 0).length;
  const losses = closed.filter(t => (t.profitLoss ?? 0) < 0).length;
  const totalPL = closed.reduce((s, t) => s + (t.profitLoss ?? 0), 0);
  const avgPL = closed.length > 0 ? totalPL / closed.length : 0;
  const avgReturn = closed.length > 0
    ? closed.reduce((s, t) => s + (t.returnPct ?? 0), 0) / closed.length
    : 0;
  const grossProfit = closed.reduce((s, t) => s + ((t.profitLoss ?? 0) > 0 ? (t.profitLoss ?? 0) : 0), 0);
  const grossLoss = Math.abs(closed.reduce((s, t) => s + ((t.profitLoss ?? 0) < 0 ? (t.profitLoss ?? 0) : 0), 0));
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? Infinity : 0);

  const rTrades = closed.filter(t => t.rMultiple !== null);
  const avgR = rTrades.length > 0
    ? rTrades.reduce((s, t) => s + (t.rMultiple ?? 0), 0) / rTrades.length
    : null;
  const totalR = rTrades.length > 0
    ? rTrades.reduce((s, t) => s + (t.rMultiple ?? 0), 0)
    : null;

  return {
    label,
    trades: closed.length,
    wins,
    losses,
    winRate: closed.length > 0 ? Math.round((wins / closed.length) * 10000) / 100 : 0,
    totalPL: Math.round(totalPL * 100) / 100,
    avgPL: Math.round(avgPL * 100) / 100,
    avgReturn: Math.round(avgReturn * 100) / 100,
    profitFactor: isFinite(profitFactor) ? Math.round(profitFactor * 100) / 100 : null,
    avgR: avgR !== null ? Math.round(avgR * 100) / 100 : null,
    totalR: totalR !== null ? Math.round(totalR * 100) / 100 : null,
  };
}

function getHourBucket(timeStr: string | null): string {
  if (!timeStr) return 'Unknown';
  const h = parseInt(timeStr.split(':')[0], 10);
  if (isNaN(h)) return 'Unknown';
  if (h < 10) return '9:30-10:00';
  if (h < 11) return '10:00-11:00';
  if (h < 12) return '11:00-12:00';
  if (h < 13) return '12:00-13:00';
  if (h < 14) return '13:00-14:00';
  if (h < 15) return '14:00-15:00';
  if (h < 16) return '15:00-16:00';
  if (h < 18) return '16:00-18:00';
  if (h < 20) return '18:00-20:00';
  return '20:00+';
}

function getPriceRange(price: number): string {
  if (price < 2) return 'Under $2';
  if (price < 5) return '$2-$5';
  if (price < 10) return '$5-$10';
  if (price < 20) return '$10-$20';
  if (price < 50) return '$20-$50';
  return '$50+';
}

const FLOAT_BUCKET_ORDER = [
  'Under 1M', '1M–5M', '6M–9M', '10M–15M', '16M–20M',
  '20M–30M', '31M–40M', '41M–50M', '51M–100M', '101M–200M', '200M+', 'Unknown',
];

function getFloatRange(floatM: number | null): string {
  if (floatM === null || floatM === undefined || Number.isNaN(floatM)) return 'Unknown';
  if (floatM < 1) return 'Under 1M';
  if (floatM < 6) return '1M–5M';
  if (floatM < 10) return '6M–9M';
  if (floatM < 16) return '10M–15M';
  if (floatM < 20) return '16M–20M';
  if (floatM < 31) return '20M–30M';
  if (floatM < 41) return '31M–40M';
  if (floatM < 51) return '41M–50M';
  if (floatM < 101) return '51M–100M';
  if (floatM < 201) return '101M–200M';
  return '200M+';
}

function getHoldingBucket(holdingDays: number | null): string {
  if (holdingDays === null || holdingDays === undefined) return 'Unknown';
  if (holdingDays === 0) return 'Same Day';
  if (holdingDays <= 1) return '1 Day';
  if (holdingDays <= 3) return '2-3 Days';
  if (holdingDays <= 7) return '4-7 Days';
  if (holdingDays <= 14) return '1-2 Weeks';
  if (holdingDays <= 30) return '2-4 Weeks';
  return '1+ Month';
}

function getDirectionLabel(dir: string): string {
  return dir === 'long' ? 'Long' : dir === 'short' ? 'Short' : dir;
}

export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const fromParam = searchParams.get('from');
    const toParam = searchParams.get('to');
    const brokerParam = searchParams.get('broker');
    const where: any = {
      userId: session.user.id,
      isOpen: false,
      returnPct: { not: null },
    };

    // entryDate is stored as midnight UTC (date-only), so filter with plain UTC boundaries
    if (fromParam) {
      where.entryDate = { ...where.entryDate, gte: new Date(fromParam + 'T00:00:00.000Z') };
    }
    if (toParam) {
      where.entryDate = { ...where.entryDate, lte: new Date(toParam + 'T23:59:59.999Z') };
    }
    if (brokerParam && brokerParam !== 'all') {
      where.broker = brokerParam;
    }

    const [trades, officialStrategies, strategyLinks] = await Promise.all([
      prisma.tradeJournal.findMany({
        where,
        orderBy: { entryDate: 'desc' },
      }),
      prisma.strategy.findMany({
        where: { userId: session.user.id },
        select: { id: true, name: true, isActive: true },
      }),
      prisma.tradeStrategy.findMany({
        where: { trade: { userId: session.user.id } },
        select: { tradeId: true, strategy: { select: { name: true, isActive: true } } },
      }),
    ]);

    if (trades.length === 0) {
      return NextResponse.json({ success: true, reports: null, message: 'No closed trades in selected range' });
    }

    const officialById = new Map(officialStrategies.map(s => [s.id, s.name]));
    const officialByName = new Map(officialStrategies.map(s => [s.name.trim().toLowerCase(), s.name]));
    const archivedNames = new Set(
      officialStrategies.filter(s => !s.isActive).map(s => s.name.trim().toLowerCase()),
    );

    const officialStrategyLabel = (t: { strategy?: string | null; strategyId?: string | null }) => {
      if (t.strategyId && officialById.has(t.strategyId)) return officialById.get(t.strategyId)!;
      const name = t.strategy?.trim();
      if (name) {
        const official = officialByName.get(name.toLowerCase());
        if (official) return official;
      }
      return 'No Strategy';
    };

    const overall = computeBucket('Overall', trades);
    const intradayTrades = trades.filter(t => t.tradeType === 'intraday');
    const swingTrades = trades.filter(t => t.tradeType === 'swing');

    const labelsByTrade = new Map<string, string[]>();
    const archivedOnlyTrades = new Set<string>();
    for (const link of strategyLinks) {
      if (!link.strategy.isActive) {
        archivedOnlyTrades.add(link.tradeId);
        continue;
      }
      const list = labelsByTrade.get(link.tradeId) || [];
      list.push(link.strategy.name);
      labelsByTrade.set(link.tradeId, list);
    }

    // By strategy — a trade tagged with several strategies counts in each.
    // Archived strategies stay on the trade and drop out of this breakdown.
    const stratMap = new Map<string, any[]>();
    for (const t of trades) {
      const linked = labelsByTrade.get(t.id);
      let keys: string[];
      if (linked?.length) {
        keys = [...new Set(linked)];
      } else if (archivedOnlyTrades.has(t.id)) {
        continue;
      } else {
        const label = officialStrategyLabel(t);
        if (label !== 'No Strategy' && archivedNames.has(label.trim().toLowerCase())) continue;
        keys = [label];
      }
      for (const key of keys) {
        if (!stratMap.has(key)) stratMap.set(key, []);
        stratMap.get(key)!.push(t);
      }
    }
    const byStrategy = [...stratMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => b.totalPL - a.totalPL);

    // By time of day (all trades with entryTime — includes futures evening sessions)
    const tradesWithTime = trades.filter(t => t.entryTime);
    const timeMap = new Map<string, any[]>();
    for (const t of tradesWithTime) {
      const key = getHourBucket(t.entryTime);
      if (!timeMap.has(key)) timeMap.set(key, []);
      timeMap.get(key)!.push(t);
    }
    const byTimeOfDay = [...timeMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => {
        const order = ['9:30-10:00', '10:00-11:00', '11:00-12:00', '12:00-13:00', '13:00-14:00', '14:00-15:00', '15:00-16:00', '16:00-18:00', '18:00-20:00', '20:00+', 'Unknown'];
        return order.indexOf(a.label) - order.indexOf(b.label);
      });

    // By price range
    const priceMap = new Map<string, any[]>();
    for (const t of trades) {
      const key = getPriceRange(t.entryPrice);
      if (!priceMap.has(key)) priceMap.set(key, []);
      priceMap.get(key)!.push(t);
    }
    const byPriceRange = [...priceMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => {
        const order = ['Under $2', '$2-$5', '$5-$10', '$10-$20', '$20-$50', '$50+'];
        return order.indexOf(a.label) - order.indexOf(b.label);
      });

    // By sector
    const sectorMap = new Map<string, any[]>();
    for (const t of trades) {
      const key = (t as any).sector || 'Unknown';
      if (!sectorMap.has(key)) sectorMap.set(key, []);
      sectorMap.get(key)!.push(t);
    }
    const bySector = [...sectorMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => b.totalPL - a.totalPL);

    // By float range
    const floatMap = new Map<string, any[]>();
    for (const t of trades) {
      const key = getFloatRange((t as any).floatShares);
      if (!floatMap.has(key)) floatMap.set(key, []);
      floatMap.get(key)!.push(t);
    }
    const byFloat = [...floatMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => {
        const ia = FLOAT_BUCKET_ORDER.indexOf(a.label);
        const ib = FLOAT_BUCKET_ORDER.indexOf(b.label);
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      });

    // By day of week (weekday of stored calendar date — not the instant in `tz`, which would shift UTC midnight into the prior local evening)
    const dowMap = new Map<string, any[]>();
    for (const t of trades) {
      const key = journalStoredWeekdayShort(t.entryDate);
      if (!dowMap.has(key)) dowMap.set(key, []);
      dowMap.get(key)!.push(t);
    }
    const byDayOfWeek = [...dowMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => {
        const order = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
        return order.indexOf(a.label) - order.indexOf(b.label);
      });

    // By direction (long vs short)
    const dirMap = new Map<string, any[]>();
    for (const t of trades) {
      const key = getDirectionLabel(t.direction);
      if (!dirMap.has(key)) dirMap.set(key, []);
      dirMap.get(key)!.push(t);
    }
    const byDirection = [...dirMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => b.totalPL - a.totalPL);

    // By holding period
    const holdMap = new Map<string, any[]>();
    for (const t of trades) {
      const key = getHoldingBucket(t.holdingDays);
      if (!holdMap.has(key)) holdMap.set(key, []);
      holdMap.get(key)!.push(t);
    }
    const byHoldingPeriod = [...holdMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => {
        const order = ['Same Day', '1 Day', '2-3 Days', '4-7 Days', '1-2 Weeks', '2-4 Weeks', '1+ Month', 'Unknown'];
        return order.indexOf(a.label) - order.indexOf(b.label);
      });

    // By ticker (top 15)
    const tickerMap = new Map<string, any[]>();
    for (const t of trades) {
      if (!tickerMap.has(t.ticker)) tickerMap.set(t.ticker, []);
      tickerMap.get(t.ticker)!.push(t);
    }
    const byTicker = [...tickerMap.entries()]
      .map(([k, v]) => computeBucket(k, v))
      .sort((a, b) => b.trades - a.trades)
      .slice(0, 15);

    // Cumulative P/L
    const sortedByDate = [...trades].sort(
      (a, b) => new Date(a.entryDate).getTime() - new Date(b.entryDate).getTime()
    );
    let cumPL = 0;
    const cumulativePL = sortedByDate.map(t => {
      cumPL += t.profitLoss ?? 0;
      return {
        date: journalStoredYmd(t.entryDate),
        ticker: t.ticker,
        pnl: Math.round((t.profitLoss ?? 0) * 100) / 100,
        cumulative: Math.round(cumPL * 100) / 100,
      };
    });

    // Daily P/L aggregation (keys = stored journal calendar days, aligned with filters / journal list)
    const dailyMap = new Map<string, number>();
    for (const t of sortedByDate) {
      const day = journalStoredYmd(t.entryDate);
      dailyMap.set(day, (dailyMap.get(day) || 0) + (t.profitLoss ?? 0));
    }
    const dailyPL = [...dailyMap.entries()].map(([date, pnl]) => ({
      date,
      pnl: Math.round(pnl * 100) / 100,
    }));

    // Enrichment coverage
    const withSector = trades.filter(t => (t as any).sector).length;
    const withFloat = trades.filter(t => (t as any).floatShares != null).length;

    return NextResponse.json({
      success: true,
      reports: {
        overall,
        intraday: computeBucket('Intraday', intradayTrades),
        swing: computeBucket('Swing', swingTrades),
        byStrategy,
        byTimeOfDay,
        byPriceRange,
        bySector,
        byFloat,
        byDayOfWeek,
        byDirection,
        byHoldingPeriod,
        byTicker,
        cumulativePL,
        dailyPL,
        enrichmentCoverage: {
          total: trades.length,
          withSector,
          withFloat,
          sectorPercent: trades.length > 0 ? Math.round((withSector / trades.length) * 100) : 0,
          floatPercent: trades.length > 0 ? Math.round((withFloat / trades.length) * 100) : 0,
        },
      },
    });
  } catch (error: any) {
    console.error('[Analytics] Error:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
