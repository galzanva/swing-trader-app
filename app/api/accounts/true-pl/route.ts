/**
 * GET /api/accounts/true-pl?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Daily true P/L: cash and margin trade results, plus payouts, minus eval spend.
 * Prop-account trade P/L is not included.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db/prisma';
import { inferFirmSlug, isPropAccountType } from '@/lib/prop-firms';
import { journalStoredYmd } from '@/lib/trade-dates';
import {
  addBrokerage,
  addLedger,
  finishDays,
  finishFirms,
  monthsFromDays,
  summarizeDays,
  type TruePlDay,
  type TruePlFirm,
} from '@/lib/true-pl';

function ymdBound(value: string | null, end: boolean): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  return new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
}

export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const from = ymdBound(request.nextUrl.searchParams.get('from'), false);
    const to = ymdBound(request.nextUrl.searchParams.get('to'), true);
    if (!from || !to) return NextResponse.json({ error: 'from and to are required (YYYY-MM-DD)' }, { status: 400 });

    const userId = session.user.id;
    const [brokers, trades, ledger] = await Promise.all([
      prisma.brokerAccount.findMany({
        where: { userId },
        select: { slug: true, accountType: true, firmSlug: true },
      }),
      prisma.tradeJournal.findMany({
        where: {
          userId,
          returnPct: { not: null },
          entryDate: { gte: from, lte: to },
        },
        select: { entryDate: true, profitLoss: true, broker: true },
      }),
      prisma.propLedgerEntry.findMany({
        where: { userId, date: { gte: from, lte: to } },
        select: { date: true, firmSlug: true, type: true, amount: true },
      }),
    ]);

    const propSlugs = new Set(
      brokers
        .filter((broker) => isPropAccountType(broker.accountType) || Boolean(inferFirmSlug(broker.slug, broker.accountType)))
        .map((broker) => broker.slug),
    );

    const days = new Map<string, TruePlDay>();
    const firms = new Map<string, TruePlFirm>();

    for (const trade of trades) {
      const slug = trade.broker || 'webull';
      if (propSlugs.has(slug)) continue;
      addBrokerage(days, journalStoredYmd(trade.entryDate), trade.profitLoss);
    }
    for (const entry of ledger) {
      addLedger(days, firms, journalStoredYmd(entry.date), entry.firmSlug, entry.type, entry.amount);
    }

    const dayRows = finishDays(days);
    return NextResponse.json({
      success: true,
      days: dayRows,
      summary: summarizeDays(dayRows),
      firms: finishFirms(firms),
      months: monthsFromDays(dayRows),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Could not load true P/L';
    console.error('[True P/L]', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
