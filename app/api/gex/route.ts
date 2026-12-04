import { timingSafeEqual } from 'crypto';
import { getServerSession } from 'next-auth';
import { NextRequest, NextResponse } from 'next/server';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/db/prisma';
import { gexPayload } from '@/lib/plan/brief';
import { latestPlan } from '@/lib/plan/run';
import { PlanTicker } from '@/lib/plan/types';

export const dynamic = 'force-dynamic';

const TICKERS = new Set<PlanTicker>(['ES', 'NQ', 'SPY', 'QQQ']);

function bearerMatches(header: string | null): boolean {
  const expected = process.env.OPENCLAW_API_KEY || '';
  const token = header?.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!expected || !token || token.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

async function readerId(req: NextRequest): Promise<string | null> {
  const session = await getServerSession(authOptions);
  if (session?.user?.id) return session.user.id;
  if (!bearerMatches(req.headers.get('authorization'))) return null;
  if (process.env.OPENCLAW_USER_ID) return process.env.OPENCLAW_USER_ID;
  const connection = await prisma.schwabConnection.findFirst({
    select: { userId: true },
    orderBy: { updatedAt: 'desc' },
  });
  return connection?.userId ?? null;
}

export async function GET(req: NextRequest) {
  const userId = await readerId(req);
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const tickerRaw = (req.nextUrl.searchParams.get('ticker') || 'ES').toUpperCase();
  if (!TICKERS.has(tickerRaw as PlanTicker)) {
    return NextResponse.json({ error: 'Ticker must be ES, NQ, SPY, or QQQ.' }, { status: 400 });
  }
  const plan = await latestPlan(userId, tickerRaw as PlanTicker);
  if (!plan) return NextResponse.json({ error: `No GEX saved for ${tickerRaw}.` }, { status: 404 });

  const override = Number(req.nextUrl.searchParams.get('price'));
  const price = Number.isFinite(override) && override > 0 ? override : plan.referencePrice;
  return NextResponse.json(gexPayload(plan, price));
}
