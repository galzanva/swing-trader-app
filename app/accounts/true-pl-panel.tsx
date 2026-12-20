'use client';

import { useEffect, useMemo, useState } from 'react';
import { firmDisplayName } from '@/lib/prop-firms';
import type { TruePlDay, TruePlFirm } from '@/lib/true-pl';

const fmt = (n: number) => (n >= 0 ? `+$${n.toFixed(2)}` : `-$${Math.abs(n).toFixed(2)}`);
const money = (n: number) => `$${Math.abs(n).toFixed(2)}`;
const plColor = (n: number) => (n > 0 ? 'text-profit' : n < 0 ? 'text-loss' : 'text-text-secondary');

type Summary = {
  brokerage: number;
  evalSpend: number;
  payouts: number;
  truePl: number;
  trades: number;
  evals: number;
  payoutCount: number;
  activeDays: number;
  greenDays: number;
  redDays: number;
};

type MonthRow = Summary & { month: string };

type TruePlResponse = {
  success: boolean;
  days: TruePlDay[];
  summary: Summary;
  firms: TruePlFirm[];
  months: MonthRow[];
};

function monthLabel(month: string) {
  const [year, mon] = month.split('-').map(Number);
  return new Date(year, mon - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

function dayLabel(date: string) {
  const [year, mon, day] = date.split('-').map(Number);
  return new Date(year, mon - 1, day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function useTruePl(from: string, to: string) {
  const [data, setData] = useState<TruePlResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/accounts/true-pl?from=${from}&to=${to}`)
      .then((r) => r.json())
      .then((body) => {
        if (!cancelled && body.success) setData(body);
        else if (!cancelled) setData(null);
      })
      .catch(() => { if (!cancelled) setData(null); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [from, to]);

  return { data, loading };
}

export function TruePlAnalysis({ from, to, rangeLabel }: { from: string; to: string; rangeLabel: string }) {
  const { data, loading } = useTruePl(from, to);
  const best = useMemo(() => {
    const active = (data?.days || []).filter((day) => day.trades > 0 || day.evals > 0 || day.payoutCount > 0);
    if (!active.length) return null;
    return active.reduce((bestDay, day) => (day.truePl > bestDay.truePl ? day : bestDay), active[0]);
  }, [data]);
  const worst = useMemo(() => {
    const active = (data?.days || []).filter((day) => day.trades > 0 || day.evals > 0 || day.payoutCount > 0);
    if (!active.length) return null;
    return active.reduce((worstDay, day) => (day.truePl < worstDay.truePl ? day : worstDay), active[0]);
  }, [data]);

  if (loading) {
    return <p className="text-sm text-text-muted">Loading true P/L…</p>;
  }
  if (!data) {
    return <p className="text-sm text-text-muted">Could not load true P/L.</p>;
  }

  const s = data.summary;
  return (
    <div className="space-y-6">
      <p className="text-sm text-text-muted">
        True P/L for {rangeLabel} is cash and margin trade results, plus payouts, minus eval spend. Prop trade P/L stays out, because that result is not cash until a payout.
      </p>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card label="True P/L" value={fmt(s.truePl)} color={plColor(s.truePl)} sub={`${s.activeDays} days with cash movement`} />
        <Card label="Brokerages" value={fmt(s.brokerage)} color={plColor(s.brokerage)} sub={`${s.trades} cash and margin trade${s.trades === 1 ? '' : 's'}`} />
        <Card label="Eval spend" value={`-${money(s.evalSpend)}`} color="text-loss" sub={`${s.evals} purchase${s.evals === 1 ? '' : 's'}`} />
        <Card label="Payouts" value={money(s.payouts)} color="text-profit" sub={`${s.payoutCount} payout${s.payoutCount === 1 ? '' : 's'}`} />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card
          label="Best day"
          value={best ? fmt(best.truePl) : '—'}
          color={best ? plColor(best.truePl) : 'text-text-secondary'}
          sub={best ? dayLabel(best.date) : 'No cash movement in this range'}
        />
        <Card
          label="Worst day"
          value={worst ? fmt(worst.truePl) : '—'}
          color={worst ? plColor(worst.truePl) : 'text-text-secondary'}
          sub={worst ? dayLabel(worst.date) : 'No cash movement in this range'}
        />
      </div>

      {data.firms.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-text-primary">Prop firms</h2>
          <div className="bg-surface-1 border border-border rounded-2xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-text-muted">
                  <th className="px-4 py-3 font-medium">Firm</th>
                  <th className="px-3 py-3 font-medium text-right">Eval spend</th>
                  <th className="px-3 py-3 font-medium text-right">Payouts</th>
                  <th className="px-4 py-3 font-medium text-right">Prop cash P/L</th>
                </tr>
              </thead>
              <tbody>
                {data.firms.map((firm) => (
                  <tr key={firm.firmSlug} className="border-t border-border">
                    <td className="px-4 py-3 font-semibold text-text-primary">{firmDisplayName(firm.firmSlug)}</td>
                    <td className="px-3 py-3 text-right tabular-nums text-loss">-{money(firm.evalSpend)}</td>
                    <td className="px-3 py-3 text-right tabular-nums text-profit">{money(firm.payouts)}</td>
                    <td className={`px-4 py-3 text-right tabular-nums font-semibold ${plColor(firm.truePl)}`}>{fmt(firm.truePl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data.months.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-text-primary">By month</h2>
          <div className="bg-surface-1 border border-border rounded-2xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-text-muted">
                  <th className="px-4 py-3 font-medium">Month</th>
                  <th className="px-3 py-3 font-medium text-right">Brokerages</th>
                  <th className="px-3 py-3 font-medium text-right">Eval spend</th>
                  <th className="px-3 py-3 font-medium text-right">Payouts</th>
                  <th className="px-4 py-3 font-medium text-right">True P/L</th>
                </tr>
              </thead>
              <tbody>
                {data.months.map((month) => (
                  <tr key={month.month} className="border-t border-border">
                    <td className="px-4 py-3 font-semibold text-text-primary">{monthLabel(month.month)}</td>
                    <td className={`px-3 py-3 text-right tabular-nums ${plColor(month.brokerage)}`}>{fmt(month.brokerage)}</td>
                    <td className="px-3 py-3 text-right tabular-nums text-loss">-{money(month.evalSpend)}</td>
                    <td className="px-3 py-3 text-right tabular-nums text-profit">{money(month.payouts)}</td>
                    <td className={`px-4 py-3 text-right tabular-nums font-semibold ${plColor(month.truePl)}`}>{fmt(month.truePl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

function getISOWeekNumber(dateStr: string): number {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

function hasActivity(day: TruePlDay) {
  return day.trades > 0 || day.evals > 0 || day.payoutCount > 0;
}

export function TruePlCalendar() {
  const now = new Date();
  const [currentMonth, setCurrentMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`);
  const [year, month] = currentMonth.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const firstOfMonth = new Date(year, month - 1, 1);
  const startDow = firstOfMonth.getDay();
  const startOffset = 1 - startDow;
  const endPad = (7 - ((startDow + daysInMonth) % 7)) % 7;
  const fromDate = new Date(year, month - 1, startOffset);
  const toDate = new Date(year, month - 1, daysInMonth + endPad);
  const from = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, '0')}-${String(fromDate.getDate()).padStart(2, '0')}`;
  const to = `${toDate.getFullYear()}-${String(toDate.getMonth() + 1).padStart(2, '0')}-${String(toDate.getDate()).padStart(2, '0')}`;
  const { data, loading } = useTruePl(from, to);

  const monthLabelText = new Date(year, month - 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const dayMap = new Map((data?.days || []).map((day) => [day.date, day]));
  const empty = (date: string): TruePlDay => ({ date, brokerage: 0, evalSpend: 0, payouts: 0, truePl: 0, trades: 0, evals: 0, payoutCount: 0 });

  const getDateStr = (dayOffset: number) => {
    const d = new Date(year, month - 1, dayOffset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  const weeks: { day: TruePlDay; isCurrentMonth: boolean }[][] = [];
  let dayOffset = startOffset;
  while (true) {
    const week: { day: TruePlDay; isCurrentMonth: boolean }[] = [];
    for (let i = 0; i < 7; i++) {
      const dateStr = getDateStr(dayOffset);
      week.push({
        day: dayMap.get(dateStr) || empty(dateStr),
        isCurrentMonth: dayOffset >= 1 && dayOffset <= daysInMonth,
      });
      dayOffset++;
    }
    weeks.push(week);
    if (dayOffset > daysInMonth && week[6].isCurrentMonth === false) break;
    if (dayOffset > daysInMonth + 7) break;
  }

  const monthDays = (data?.days || []).filter((day) => day.date.startsWith(currentMonth));
  const monthSummary = data ? {
    truePl: monthDays.reduce((sum, day) => sum + day.truePl, 0),
    evalSpend: monthDays.reduce((sum, day) => sum + day.evalSpend, 0),
    payouts: monthDays.reduce((sum, day) => sum + day.payouts, 0),
    activeDays: monthDays.filter(hasActivity).length,
    greenDays: monthDays.filter((day) => hasActivity(day) && day.truePl > 0).length,
    redDays: monthDays.filter((day) => hasActivity(day) && day.truePl < 0).length,
  } : null;

  const shiftMonth = (delta: number) => {
    const d = new Date(year, month - 1 + delta, 1);
    setCurrentMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };
  const isThisMonth = year === now.getFullYear() && month === now.getMonth() + 1;

  return (
    <div className="space-y-6">
      <p className="text-sm text-text-muted">
        Each day is true P/L: cash and margin trades, plus payouts, minus evals bought that day. Prop trade P/L is not on this calendar.
      </p>
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => shiftMonth(-1)} className="p-2 rounded-lg bg-surface-2 border border-border text-text-secondary hover:text-text-primary">‹</button>
          <h2 className="text-2xl font-bold text-text-primary min-w-[200px] text-center">{monthLabelText}</h2>
          <button type="button" onClick={() => shiftMonth(1)} className="p-2 rounded-lg bg-surface-2 border border-border text-text-secondary hover:text-text-primary">›</button>
          {!isThisMonth && (
            <button type="button" onClick={() => setCurrentMonth(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)} className="px-3 py-1.5 text-sm font-medium text-accent">
              This month
            </button>
          )}
        </div>
        {monthSummary && (
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <span className={`font-bold text-lg tabular-nums ${plColor(monthSummary.truePl)}`}>{fmt(monthSummary.truePl)}</span>
            <span className="text-text-muted">{monthSummary.activeDays} days</span>
            <span className="text-profit">{monthSummary.greenDays} green</span>
            <span className="text-loss">{monthSummary.redDays} red</span>
            <span className="text-loss">Evals -{money(monthSummary.evalSpend)}</span>
            <span className="text-profit">Payouts {money(monthSummary.payouts)}</span>
          </div>
        )}
      </div>

      {loading ? (
        <p className="text-sm text-text-muted">Loading calendar…</p>
      ) : (
        <div className="bg-surface-1 border border-border rounded-2xl overflow-hidden">
          <div className="grid grid-cols-8 border-b border-border">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((label) => (
              <div key={label} className="px-2 py-3 text-center text-sm font-semibold text-text-muted uppercase tracking-wider">{label}</div>
            ))}
            <div className="px-2 py-3 text-center text-sm font-semibold text-text-muted uppercase tracking-wider">Week</div>
          </div>
          {weeks.map((week, wi) => {
            const active = week.filter((cell) => hasActivity(cell.day));
            const weekPl = Math.round(active.reduce((sum, cell) => sum + cell.day.truePl, 0) * 100) / 100;
            const weekNum = getISOWeekNumber(week[4]?.day.date || week[0].day.date);
            return (
              <div key={wi} className="grid grid-cols-8 border-b border-border last:border-b-0">
                {week.map((cell) => {
                  const activeDay = hasActivity(cell.day);
                  const dayNum = Number(cell.day.date.slice(8));
                  return (
                    <div
                      key={cell.day.date}
                      className={`min-h-[112px] p-2 ${activeDay ? (cell.day.truePl > 0 ? 'bg-profit/8' : cell.day.truePl < 0 ? 'bg-loss/8' : '') : ''} ${cell.isCurrentMonth ? '' : 'opacity-50'}`}
                    >
                      <div className="text-xs font-medium mb-1 text-text-muted">
                        {cell.isCurrentMonth ? dayNum : `${new Date(`${cell.day.date}T12:00:00`).toLocaleString('en-US', { month: 'short' })} ${dayNum}`}
                      </div>
                      {activeDay && (
                        <div className="space-y-0.5">
                          <div className={`text-base font-bold tabular-nums ${plColor(cell.day.truePl)}`}>{fmt(cell.day.truePl)}</div>
                          {cell.day.trades > 0 && <div className="text-[11px] text-text-muted tabular-nums">Brokerage {fmt(cell.day.brokerage)}</div>}
                          {cell.day.evalSpend > 0 && <div className="text-[11px] text-loss tabular-nums">Evals -{money(cell.day.evalSpend)}</div>}
                          {cell.day.payouts > 0 && <div className="text-[11px] text-profit tabular-nums">Payouts {money(cell.day.payouts)}</div>}
                        </div>
                      )}
                    </div>
                  );
                })}
                <div className={`min-h-[112px] p-2 flex flex-col items-center justify-center ${active.length === 0 ? 'bg-surface-2/50' : weekPl > 0 ? 'bg-profit/5' : weekPl < 0 ? 'bg-loss/5' : 'bg-surface-2/50'}`}>
                  <div className="text-xs text-text-muted font-semibold mb-1">W{weekNum}</div>
                  {active.length > 0 && <div className={`text-base font-bold tabular-nums ${plColor(weekPl)}`}>{fmt(weekPl)}</div>}
                  {active.length > 0 && <div className="text-xs text-text-muted mt-1">{active.length} days</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Card({ label, value, color, sub }: { label: string; value: string; color: string; sub: string }) {
  return (
    <div className="bg-surface-1 border border-border rounded-2xl p-5">
      <div className="text-xs text-text-muted uppercase tracking-wider font-semibold">{label}</div>
      <div className={`text-2xl font-bold tabular-nums mt-1 ${color}`}>{value}</div>
      <div className="text-sm text-text-muted mt-1">{sub}</div>
    </div>
  );
}
