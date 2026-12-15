'use server';

import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { PlanSourceError } from '@/lib/plan/errors';
import { buildMarketContext, MarketContext } from '@/lib/plan/market-context';
import { latestPlan, runPlan } from '@/lib/plan/run';
import { schwabConnected } from '@/lib/schwab/oauth';
import { GexExpiryScope, GexGammaModel } from '@/lib/plan/gex-math';
import { PlanTicker, PlanView } from '@/lib/plan/types';

async function userId(): Promise<string> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) throw new PlanSourceError('Sign in required.');
  return session.user.id;
}

export async function loadMarketContext(): Promise<MarketContext | null> {
  try {
    return await buildMarketContext(await userId());
  } catch {
    return null;
  }
}

export async function loadPlan(ticker: PlanTicker): Promise<PlanView | null> {
  return latestPlan(await userId(), ticker);
}

export async function schwabStatus(): Promise<{ connected: boolean }> {
  return { connected: await schwabConnected(await userId()) };
}

export async function analyzePlan(ticker: PlanTicker, gex?: { expiryScope?: GexExpiryScope; gammaModel?: GexGammaModel }): Promise<{ ok: true; plan: PlanView } | { ok: false; error: string }> {
  try {
    return { ok: true, plan: await runPlan(await userId(), ticker, gex) };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not run the plan.';
    return { ok: false, error: message };
  }
}
