'use client';

import { useEffect, useState, useCallback } from 'react';
import type { Trade, TradeDetail, OHLCBar } from './journal-types';
import { formatJournalStoredDate, nyseCalendarDateString } from '@/lib/trade-dates';
import { addSequence, exitSequence } from '@/lib/journal-fills';
import { formatPointMove, futuresPointMove, isFuturesTrade } from '@/lib/futures-trade';
import { fundedAccountCount } from '@/lib/copy-accounts';
import { TradeRatingStars } from '@/app/components/trade-rating';
import { ratingLabel, tradeRating } from '@/lib/trade-rating';
import TradeChartModal from './trade-chart-modal';
import TradeScreenshots from './trade-screenshots';

function formatSavedAt(iso: string) {
  try {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return iso;
  }
}

function formatMoney(n: number | null | undefined) {
  if (n == null || Number.isNaN(n)) return '—';
  const sign = n < 0 ? '-' : '';
  return `${sign}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatVol(v: number | null | undefined) {
  if (v == null || Number.isNaN(v)) return '—';
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function formatMFloat(m: number | null | undefined) {
  if (m == null || Number.isNaN(m)) return '—';
  return `${m.toFixed(1)}M shares`;
}

function parseOHLC(raw: unknown): OHLCBar | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const num = (k: string) => {
    const v = o[k];
    return typeof v === 'number' && !Number.isNaN(v) ? v : undefined;
  };
  const ts = o.timestamp;
  const out: OHLCBar = {
    open: num('open'),
    high: num('high'),
    low: num('low'),
    close: num('close'),
    volume: num('volume'),
    timestamp: typeof ts === 'number' && !Number.isNaN(ts) ? ts : undefined,
  };
  if (out.open == null && out.high == null && out.low == null && out.close == null) return null;
  return out;
}

const EXIT_REASON_LABELS: Record<string, string> = {
  hit_target: 'Hit target',
  stopped_out: 'Stopped out',
  manual_exit: 'Manual exit',
  time_exit: 'Time-based exit',
};

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
  icon?: string;
}) {
  return (
    <section className="rounded-xl border border-border bg-surface-2 overflow-hidden">
      <div className="px-5 py-3 border-b border-border bg-surface-3">
        <h3 className="text-sm font-semibold uppercase tracking-wider text-text-secondary flex items-center gap-2">
          {title}
        </h3>
      </div>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-2.5 border-b border-border last:border-0 text-base">
      <span className="text-text-muted shrink-0">{label}</span>
      <span className="text-text-primary font-medium text-right min-w-0 break-words">{value}</span>
    </div>
  );
}

function OHLCCard({ title, bar }: { title: string; bar: OHLCBar | null }) {
  if (!bar || (bar.open == null && bar.close == null)) {
    return (
      <div className="rounded-lg bg-surface-2 border border-border p-4 text-sm text-text-muted">
        {title}: no saved session data for this date (add trade with Polygon enrichment enabled, or run enrichment).
      </div>
    );
  }
  return (
    <div className="rounded-xl bg-surface-2 border border-border p-5">
      <div className="mb-3">
        <div className="text-sm font-semibold text-text-secondary uppercase tracking-wide">{title}</div>
        {bar.timestamp != null && (
          <div className="text-xs text-text-muted mt-1">
            Polygon session date (ET): {nyseCalendarDateString(bar.timestamp)}
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 text-base">
        <div>
          <div className="text-xs text-text-muted uppercase font-medium">Open</div>
          <div className="text-text-primary font-mono tabular-nums">{bar.open != null ? `$${bar.open.toFixed(2)}` : '—'}</div>
        </div>
        <div>
          <div className="text-xs text-text-muted uppercase font-medium">High</div>
          <div className="text-profit font-mono tabular-nums">{bar.high != null ? `$${bar.high.toFixed(2)}` : '—'}</div>
        </div>
        <div>
          <div className="text-xs text-text-muted uppercase font-medium">Low</div>
          <div className="text-loss font-mono tabular-nums">{bar.low != null ? `$${bar.low.toFixed(2)}` : '—'}</div>
        </div>
        <div>
          <div className="text-xs text-text-muted uppercase font-medium">Close</div>
          <div className="text-text-primary font-mono tabular-nums">{bar.close != null ? `$${bar.close.toFixed(2)}` : '—'}</div>
        </div>
        <div className="sm:col-span-2">
          <div className="text-xs text-text-muted uppercase font-medium">Volume</div>
          <div className="text-text-secondary font-mono tabular-nums">{bar.volume != null ? formatVol(bar.volume) : '—'}</div>
        </div>
      </div>
    </div>
  );
}

function detailToTradeForEdit(d: TradeDetail): Trade {
  const iso = (v: string | Date) => (typeof v === 'string' ? v : new Date(v).toISOString());
  return {
    id: d.id,
    ticker: d.ticker,
    direction: d.direction,
    tradeType: d.tradeType,
    entryPrice: d.entryPrice,
    entryDate: iso(d.entryDate as string),
    exitPrice: d.exitPrice,
    exitDate: d.exitDate ? iso(d.exitDate as string) : null,
    entryTime: d.entryTime,
    exitTime: d.exitTime,
    exit2Time: d.exit2Time,
    exit2Price: d.exit2Price,
    fills: d.fills,
    amount: d.amount,
    filledQty: d.filledQty,
    instrumentType: d.instrumentType,
    strategy: d.strategy,
    notes: d.notes,
    isOpen: d.isOpen,
    exitReason: d.exitReason,
    returnPct: d.returnPct,
    rMultiple: d.rMultiple,
    holdingDays: d.holdingDays,
    profitLoss: d.profitLoss,
    maxPotentialR: d.maxPotentialR ?? null,
    strategyId: d.strategyId ?? null,
    analysisReportId: d.analysisReportId,
    source: d.source,
    broker: (d as any).broker || 'webull',
    externalOrderId: d.externalOrderId,
    createdAt: iso(d.createdAt as string),
    updatedAt: iso(d.updatedAt as string),
  };
}

export interface TradeDetailDrawerProps {
  tradeId: string | null;
  onClose: () => void;
  onEdit: (trade: Trade) => void;
  onDelete: (tradeId: string) => Promise<boolean>;
}

export default function TradeDetailDrawer({ tradeId, onClose, onEdit, onDelete }: TradeDetailDrawerProps) {
  const [detail, setDetail] = useState<TradeDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);

  const load = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    setDetail(null);
    try {
      const res = await fetch(`/api/journal/${id}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || 'Could not load trade');
        return;
      }
      setDetail(data.trade as TradeDetail);
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!tradeId) {
      setDetail(null);
      setError(null);
      setChartOpen(false);
      return;
    }
    void load(tradeId);
  }, [tradeId, load]);

  useEffect(() => {
    if (!tradeId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [tradeId, onClose]);

  if (!tradeId) return null;

  const entryBar = detail ? parseOHLC(detail.entryOHLC) : null;
  const exitBar = detail ? parseOHLC(detail.exitOHLC) : null;

  return (
    <>
      <div
        className="fixed inset-0 bg-black/50 z-[70] transition-opacity"
        aria-hidden
        onClick={onClose}
      />
      <div className="fixed inset-0 z-[71] flex justify-end pointer-events-none">
        <aside
          className="pointer-events-auto h-full w-full sm:max-w-3xl xl:max-w-[56rem] bg-surface-1 shadow-2xl flex flex-col animate-slide-in sm:border-l border-border"
          role="dialog"
          aria-modal="true"
          aria-labelledby="trade-drawer-title"
        >
        {/* Header */}
        <div className="shrink-0 border-b border-border bg-surface-2 px-6 lg:px-8 py-5">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              {loading ? (
                <div className="h-10 w-48 bg-surface-3 rounded-lg animate-pulse" />
              ) : detail ? (
                <>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 id="trade-drawer-title" className="text-3xl font-bold text-text-primary tracking-tight font-mono">
                      {detail.ticker}
                    </h2>
                    <span
                      className={`inline-flex px-2.5 py-1 text-xs font-bold rounded-lg ${
                        detail.direction === 'long'
                          ? 'bg-profit/10 text-profit border border-profit/30'
                          : 'bg-loss/10 text-loss border border-loss/30'
                      }`}
                    >
                      {detail.direction.toUpperCase()}
                    </span>
                    <span className="inline-flex px-2.5 py-1 text-xs font-bold rounded-lg bg-surface-3 text-text-secondary border border-border">
                      {detail.tradeType === 'intraday' ? 'INTRADAY' : 'SWING'}
                    </span>
                    <span className="inline-flex px-2.5 py-1 text-xs font-bold rounded-lg bg-surface-3 text-text-secondary border border-border uppercase">
                      {(detail as any).broker || 'webull'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setChartOpen(true)}
                      className="inline-flex px-2.5 py-1 text-xs font-bold rounded-lg bg-accent/10 text-accent border border-accent/30 hover:bg-accent/20"
                    >
                      Chart
                    </button>
                  </div>
                  <p className="text-sm text-text-muted mt-2">
                    {detail.isOpen ? 'Open position' : 'Closed trade'}
                    {detail.holdingDays != null && !detail.isOpen ? ` · ${detail.holdingDays}d hold` : ''}
                  </p>
                </>
              ) : (
                <h2 id="trade-drawer-title" className="text-xl font-semibold text-text-primary">
                  Trade details
                </h2>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="shrink-0 text-text-muted hover:text-text-primary p-2 rounded-lg hover:bg-surface-3 transition-colors"
              title="Close"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {detail && !detail.isOpen && detail.returnPct != null && (
            <div className="mt-5 flex flex-wrap gap-4">
              <div
                className={`rounded-xl px-5 py-4 min-w-[140px] border ${
                  (detail.profitLoss ?? 0) >= 0
                    ? 'bg-profit/10 border-profit/25'
                    : 'bg-loss/10 border-loss/25'
                }`}
              >
                <div className="text-xs uppercase tracking-wider text-text-muted font-medium">P / L</div>
                <div
                  className={`text-2xl font-bold tabular-nums ${
                    (detail.profitLoss ?? 0) >= 0 ? 'text-profit' : 'text-loss'
                  }`}
                >
                  {formatMoney(detail.profitLoss)}
                </div>
                {fundedAccountCount(detail.fundedAccounts) > 1 && (
                  <div className="text-xs text-text-muted mt-1 tabular-nums">
                    ×{fundedAccountCount(detail.fundedAccounts)} copy
                  </div>
                )}
              </div>
              <div className="rounded-xl px-5 py-4 min-w-[120px] border border-border bg-surface-2">
                <div className="text-xs uppercase tracking-wider text-text-muted font-medium">{isFuturesTrade(detail) ? 'Points' : 'Return'}</div>
                <div
                  className={`text-2xl font-bold tabular-nums ${
                    (isFuturesTrade(detail) ? (futuresPointMove(detail) ?? 0) : detail.returnPct) >= 0 ? 'text-profit' : 'text-loss'
                  }`}
                >
                  {isFuturesTrade(detail) && futuresPointMove(detail) != null
                    ? formatPointMove(futuresPointMove(detail) as number)
                    : `${detail.returnPct >= 0 ? '+' : ''}${detail.returnPct.toFixed(2)}%`}
                </div>
              </div>
              {detail.rMultiple != null && (
                <div className="rounded-xl px-5 py-4 min-w-[100px] border border-border bg-surface-2">
                  <div className="text-xs uppercase tracking-wider text-text-muted font-medium">R</div>
                  <div className="text-2xl font-bold text-text-primary tabular-nums">{detail.rMultiple.toFixed(2)}</div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 lg:px-8 py-5 space-y-5">
          {loading && (
            <div className="space-y-3">
              {[1, 2, 3, 4].map(i => (
                <div key={i} className="h-16 rounded-lg bg-surface-2 animate-pulse" />
              ))}
            </div>
          )}
          {error && (
            <div className="rounded-lg border border-loss/30 bg-loss/10 px-4 py-3 text-sm text-loss">
              {error}
            </div>
          )}
          {detail && !loading && (
            <>
              <Section title="Execution">
                <Row label="Entry" value={`$${detail.entryPrice.toFixed(2)} · ${formatJournalStoredDate(detail.entryDate)}`} />
                {detail.entryTime && <Row label="Entry time" value={detail.entryTime} />}
                {addSequence(detail).map((add, index) => (
                  <Row key={`add-${index}`} label={addSequence(detail).length > 1 ? `Add ${index + 1}` : 'Add'} value={`$${add.price.toFixed(2)} · ${add.time}`} />
                ))}
                <Row
                  label="Exit"
                  value={
                    detail.exitPrice != null
                      ? `$${detail.exitPrice.toFixed(2)}${detail.exitDate ? ` · ${formatJournalStoredDate(detail.exitDate)}` : ''}`
                      : '—'
                  }
                />
                {detail.exitTime && <Row label="Exit time" value={detail.exitTime} />}
                {exitSequence(detail).slice(1).map((exit, index) => (
                  <Row key={`exit-${index}`} label={`Exit ${index + 2}`} value={`$${exit.price.toFixed(2)}${exit.time ? ` · ${exit.time}` : ''}`} />
                ))}
                <Row
                  label="Size"
                  value={isFuturesTrade(detail)
                    ? (detail.filledQty != null ? `${detail.filledQty} contract${detail.filledQty === 1 ? '' : 's'}` : '—')
                    : formatMoney(detail.amount)}
                />
                <Row label="Strategies" value={detail.strategy || '—'} />
                {detail.exitReason && (
                  <Row label="Exit reason" value={EXIT_REASON_LABELS[detail.exitReason] || detail.exitReason} />
                )}
                {detail.maxPotentialR != null && (
                  <Row label="Max potential (R)" value={detail.maxPotentialR.toFixed(2)} />
                )}
              </Section>

              {!isFuturesTrade(detail) && (
              <Section title="Ticker snapshot">
                <Row label="Sector" value={detail.sector || '—'} />
                <Row label="Industry" value={detail.industry || '—'} />
                <Row label="Float" value={formatMFloat(detail.floatShares)} />
                <Row label="Shares out." value={formatMFloat(detail.sharesOutstanding)} />
                <Row
                  label="Market cap"
                  value={detail.marketCap != null ? `$${detail.marketCap.toFixed(1)}M` : '—'}
                />
                <Row label="Avg volume" value={detail.avgVolume != null ? formatVol(detail.avgVolume) : '—'} />
                <Row label="Short % of float" value={detail.shortPercent != null ? `${detail.shortPercent.toFixed(2)}%` : '—'} />
                <Row label="Beta" value={detail.beta != null ? detail.beta.toFixed(2) : '—'} />
              </Section>
              )}

              <Section title="Session OHLC (saved)">
                <p className="text-sm text-text-muted mb-3 leading-relaxed">
                  {isFuturesTrade(detail)
                    ? 'Daily bars are the delayed continuous contract from Yahoo, so the session matches the futures chart.'
                    : <>Daily bars are saved as <span className="text-text-secondary">unadjusted</span> US session OHLC so levels align with broker prints; re-save the trade to refresh after a bad match.</>}
                </p>
                <div className="space-y-3">
                  <OHLCCard title={`Entry day · ${formatJournalStoredDate(detail.entryDate)}`} bar={entryBar} />
                  {detail.exitDate && (
                    <OHLCCard title={`Exit day · ${formatJournalStoredDate(detail.exitDate)}`} bar={exitBar} />
                  )}
                </div>
              </Section>

              <Section title="Technicals (daily @ save)">
                {detail.exitDate &&
                  detail.entryDate.slice(0, 10) === detail.exitDate.slice(0, 10) && (
                    <p className="text-sm text-loss mb-3 rounded-lg border border-loss/25 bg-loss/10 px-4 py-3 leading-relaxed">
                      Same calendar day for entry and exit: we store <strong>one daily bar</strong> per date, so both columns use that bar&apos;s OHLC and the same end-of-day indicators (not your intraday exit time).
                    </p>
                  )}
                <p className="text-sm text-text-muted mb-3 leading-relaxed">
                  {isFuturesTrade(detail)
                    ? 'EMA, RSI, and ATR use delayed Yahoo daily closes on the continuous contract. ATR is in points.'
                    : <>EMA, RSI, and ATR use Polygon <span className="text-text-secondary">unadjusted</span> daily closes <strong>through</strong> each session (oldest → newest). After a huge day from a low base, EMAs can still sit <strong>below</strong> the last close because they weight many prior sessions. ATR(14) is a <strong>smoothed</strong> average of true range — often much smaller than that day&apos;s high−low spike.</>}
                  {!isFuturesTrade(detail) && detail.tradeType === 'intraday' && (
                    <span> ATR % = ATR ÷ that session&apos;s daily close.</span>
                  )}{' '}
                  If rows show dashes, use <span className="text-accent">Refresh OHLC</span> on the journal page. Stocks use Polygon. Futures use Yahoo.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="rounded-xl bg-surface-2 border border-border p-4">
                    <div className="text-sm font-semibold text-text-secondary mb-3">At entry</div>
                    <Row label="EMA 9 / 20 / 50" value={`${n(detail.entryEMA9)} / ${n(detail.entryEMA20)} / ${n(detail.entryEMA50)}`} />
                    <Row label="RSI" value={n(detail.entryRSI)} />
                    <Row label={isFuturesTrade(detail) ? 'ATR (pts)' : 'ATR ($)'} value={n(detail.entryATR)} />
                    {!isFuturesTrade(detail) && <Row label="ATR % of day close" value={atrPctLabel(detail.entryATR, entryBar?.close)} />}
                  </div>
                  <div className="rounded-xl bg-surface-2 border border-border p-4">
                    <div className="text-sm font-semibold text-text-secondary mb-3">At exit</div>
                    <Row label="EMA 9 / 20 / 50" value={`${n(detail.exitEMA9)} / ${n(detail.exitEMA20)} / ${n(detail.exitEMA50)}`} />
                    <Row label="RSI" value={n(detail.exitRSI)} />
                    <Row label={isFuturesTrade(detail) ? 'ATR (pts)' : 'ATR ($)'} value={n(detail.exitATR)} />
                    {!isFuturesTrade(detail) && <Row label="ATR % of day close" value={atrPctLabel(detail.exitATR, exitBar?.close)} />}
                  </div>
                </div>
              </Section>

              <Section title="Account / Broker">
                <Row label="Account" value={((detail as any).broker || 'webull').charAt(0).toUpperCase() + ((detail as any).broker || 'webull').slice(1)} />
                <Row
                  label="Setup rating"
                  value={tradeRating(detail.rating) == null
                    ? 'No rating'
                    : <span className="inline-flex items-center gap-2"><TradeRatingStars value={detail.rating} /><span>{ratingLabel(tradeRating(detail.rating)!)}</span></span>}
                />
                <Row label="Source" value={detail.source || 'manual'} />
                {(detail.source || 'manual') === 'webull' && (
                  <>
                    <Row label="Order type" value={detail.orderType || '—'} />
                    <Row label="Instrument" value={detail.instrumentType || '—'} />
                    <Row label="Filled qty" value={detail.filledQty != null ? String(detail.filledQty) : '—'} />
                    <Row label="Avg fill" value={detail.avgFillPrice != null ? `$${detail.avgFillPrice.toFixed(4)}` : '—'} />
                  </>
                )}
                {detail.externalOrderId && (
                  <Row label="External ID" value={<span className="font-mono text-[11px] break-all">{detail.externalOrderId}</span>} />
                )}
              </Section>

              <Section title="Screenshots">
                <TradeScreenshots tradeId={tradeId} />
              </Section>

              {detail.notes && (
                <Section title="Notes">
                  <p className="text-base text-text-secondary leading-relaxed whitespace-pre-wrap">{detail.notes}</p>
                </Section>
              )}

              <p className="text-sm text-text-muted text-center pt-3">
                Saved {formatSavedAt(detail.createdAt)}
                {detail.updatedAt !== detail.createdAt ? ` · Updated ${formatSavedAt(detail.updatedAt)}` : ''}
              </p>
            </>
          )}
        </div>

        {/* Footer actions */}
        <div className="shrink-0 border-t border-border bg-surface-2 px-6 lg:px-8 py-5">
          <div className="flex flex-col-reverse sm:flex-row gap-3 sm:justify-end">
            <button
              type="button"
              disabled={!detail}
              onClick={() => setChartOpen(true)}
              className="px-5 py-3 rounded-xl border border-accent/40 text-accent hover:bg-accent/10 disabled:opacity-40 text-base font-semibold transition-colors sm:mr-auto"
            >
              Open chart
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-3 rounded-xl border border-border text-text-secondary hover:bg-surface-3 text-base font-medium transition-colors"
            >
              Close
            </button>
            <button
              type="button"
              disabled={!detail || deleting}
              onClick={() => {
                if (!detail) return;
                onEdit(detailToTradeForEdit(detail));
              }}
              className="px-5 py-3 rounded-xl bg-accent hover:bg-accent-hover disabled:opacity-40 text-white text-base font-semibold transition-colors"
            >
              Edit trade
            </button>
            <button
              type="button"
              disabled={!detail || deleting}
              onClick={async () => {
                if (!detail) return;
                setDeleting(true);
                const ok = await onDelete(detail.id);
                setDeleting(false);
                if (ok) onClose();
              }}
              className="px-5 py-3 rounded-xl bg-loss/90 hover:bg-loss disabled:opacity-40 text-white text-base font-semibold transition-colors"
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        </div>
      </aside>
      </div>
      {chartOpen && (
        <TradeChartModal
          tradeId={tradeId}
          tradeType={detail?.tradeType}
          onClose={() => setChartOpen(false)}
        />
      )}
    </>
  );
}

function n(v: number | null | undefined) {
  if (v == null || Number.isNaN(v)) return '—';
  return v.toFixed(2);
}

/** ATR as % of session close (daily bar) — day-trading volatility context */
function atrPctLabel(atr: number | null | undefined, sessionClose: number | null | undefined) {
  if (atr == null || sessionClose == null || !Number.isFinite(atr) || !Number.isFinite(sessionClose) || sessionClose === 0) {
    return '—';
  }
  return `${((atr / sessionClose) * 100).toFixed(2)}%`;
}
