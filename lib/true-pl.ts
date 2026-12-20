/** True P/L is cash that actually moved: cash and margin trades, payouts, and eval spend. Prop trade P/L stays out. */

export type TruePlDay = {
  date: string;
  brokerage: number;
  evalSpend: number;
  payouts: number;
  truePl: number;
  trades: number;
  evals: number;
  payoutCount: number;
};

export type TruePlFirm = {
  firmSlug: string;
  evalSpend: number;
  payouts: number;
  truePl: number;
  evals: number;
  payoutCount: number;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function emptyDay(date: string): TruePlDay {
  return { date, brokerage: 0, evalSpend: 0, payouts: 0, truePl: 0, trades: 0, evals: 0, payoutCount: 0 };
}

export function addBrokerage(days: Map<string, TruePlDay>, date: string, profitLoss: number | null) {
  const day = days.get(date) ?? emptyDay(date);
  day.brokerage += profitLoss ?? 0;
  day.trades += 1;
  days.set(date, day);
}

export function addLedger(
  days: Map<string, TruePlDay>,
  firms: Map<string, TruePlFirm>,
  date: string,
  firmSlug: string,
  type: string,
  amount: number,
) {
  const day = days.get(date) ?? emptyDay(date);
  const firm = firms.get(firmSlug) ?? { firmSlug, evalSpend: 0, payouts: 0, truePl: 0, evals: 0, payoutCount: 0 };
  if (type === 'eval_purchase') {
    day.evalSpend += amount;
    day.evals += 1;
    firm.evalSpend += amount;
    firm.evals += 1;
  } else if (type === 'payout') {
    day.payouts += amount;
    day.payoutCount += 1;
    firm.payouts += amount;
    firm.payoutCount += 1;
  }
  days.set(date, day);
  firms.set(firmSlug, firm);
}

export function finishDays(days: Map<string, TruePlDay>): TruePlDay[] {
  return [...days.values()]
    .map((day) => ({
      ...day,
      brokerage: round2(day.brokerage),
      evalSpend: round2(day.evalSpend),
      payouts: round2(day.payouts),
      truePl: round2(day.brokerage + day.payouts - day.evalSpend),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function finishFirms(firms: Map<string, TruePlFirm>): TruePlFirm[] {
  return [...firms.values()]
    .map((firm) => ({
      ...firm,
      evalSpend: round2(firm.evalSpend),
      payouts: round2(firm.payouts),
      truePl: round2(firm.payouts - firm.evalSpend),
    }))
    .sort((a, b) => b.truePl - a.truePl || a.firmSlug.localeCompare(b.firmSlug));
}

export function summarizeDays(days: TruePlDay[]) {
  const brokerage = round2(days.reduce((sum, day) => sum + day.brokerage, 0));
  const evalSpend = round2(days.reduce((sum, day) => sum + day.evalSpend, 0));
  const payouts = round2(days.reduce((sum, day) => sum + day.payouts, 0));
  const active = days.filter((day) => day.trades > 0 || day.evals > 0 || day.payoutCount > 0);
  return {
    brokerage,
    evalSpend,
    payouts,
    truePl: round2(brokerage + payouts - evalSpend),
    trades: days.reduce((sum, day) => sum + day.trades, 0),
    evals: days.reduce((sum, day) => sum + day.evals, 0),
    payoutCount: days.reduce((sum, day) => sum + day.payoutCount, 0),
    activeDays: active.length,
    greenDays: active.filter((day) => day.truePl > 0).length,
    redDays: active.filter((day) => day.truePl < 0).length,
  };
}

export function monthsFromDays(days: TruePlDay[]) {
  const months = new Map<string, TruePlDay[]>();
  for (const day of days) {
    const key = day.date.slice(0, 7);
    months.set(key, [...(months.get(key) || []), day]);
  }
  return [...months.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, rows]) => ({ month, ...summarizeDays(rows) }));
}
