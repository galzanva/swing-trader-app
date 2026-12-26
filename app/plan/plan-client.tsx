'use client';

import { useEffect, useMemo, useState } from 'react';
import { gexPayload } from '@/lib/plan/brief';
import { applyLast, EsGexReport } from '@/lib/plan/es-format';
import { formatPlanInputs } from '@/lib/plan/plan-inputs-format';
import { readPlan } from '@/lib/plan/engine';
import { GexExpiryScope, GexGammaModel } from '@/lib/plan/gex-math';
import { PLAN_TICKERS, PlanLevel, PlanTicker, PlanView, Regime } from '@/lib/plan/types';
import MarketContextPanel from './market-context-panel';
import { analyzePlan, loadPlan, schwabStatus } from './actions';

const EXPIRY_LABEL: Record<GexExpiryScope, string> = {
  '0dte': '0DTE',
  monthly: 'Through monthly',
  all: 'All expirations',
};

const GAMMA_LABEL: Record<GexGammaModel, string> = {
  intraday: 'Intraday',
  naive: 'Naive',
};

function savedGexChoice(plan: PlanView | null): { expiryScope: GexExpiryScope; gammaModel: GexGammaModel } {
  const report = plan?.report;
  const scope = report?.expiryScope;
  const model = report?.gammaModel;
  return {
    expiryScope: scope === '0dte' || scope === 'all' || scope === 'monthly' ? scope : 'monthly',
    gammaModel: model === 'naive' || model === 'intraday' ? model : 'intraday',
  };
}

const REGIME_LABEL: Record<Regime, string> = {
  POSITIVE: 'Positive',
  NEGATIVE: 'Negative',
  NEAR_FLIP: 'Near flip',
  NO_FLIP: 'No flip',
  NONE: 'None',
};

function money(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function regimeClass(regime: Regime): string {
  if (regime === 'POSITIVE') return 'bg-blue-500/15 text-blue-700 dark:text-blue-300';
  if (regime === 'NEGATIVE') return 'bg-loss/15 text-loss';
  if (regime === 'NEAR_FLIP') return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
  return 'bg-surface-2 text-text-secondary';
}

export default function PlanClient() {
  const [ticker, setTicker] = useState<PlanTicker>('ES');
  const [plan, setPlan] = useState<PlanView | null>(null);
  const [livePrice, setLivePrice] = useState('');
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [connected, setConnected] = useState(false);
  const [localHost, setLocalHost] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expiryScope, setExpiryScope] = useState<GexExpiryScope>('monthly');
  const [gammaModel, setGammaModel] = useState<GexGammaModel>('intraday');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('schwab');
    if (status === 'connected') setNotice('Schwab is connected.');
    if (status === 'error') setError(params.get('message') || 'Schwab did not connect.');
    if (status) {
      const url = new URL(window.location.href);
      url.search = '';
      window.history.replaceState({}, '', url);
    }
    setLocalHost(window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    schwabStatus().then((status) => setConnected(status.connected)).catch(() => setConnected(false));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadPlan(ticker)
      .then((next) => {
        if (cancelled) return;
        setPlan(next);
        setLivePrice(next ? String(next.referencePrice) : '');
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load the last plan.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ticker]);

  const price = Number(livePrice);
  const savedChoice = savedGexChoice(plan);
  const choiceChanged = ticker === 'ES' && plan != null && (savedChoice.expiryScope !== expiryScope || savedChoice.gammaModel !== gammaModel);
  const reading = useMemo(() => {
    if (!plan || !Number.isFinite(price)) return null;
    return readPlan({
      price,
      flip: plan.flip,
      band: plan.band,
      zone: plan.zone,
      levels: plan.levels,
    });
  }, [plan, price]);

  const run = async () => {
    setRunning(true);
    setError(null);
    setNotice(null);
    const result = await analyzePlan(ticker, ticker === 'ES' ? { expiryScope, gammaModel } : undefined);
    setRunning(false);
    if (!result.ok) {
      setError(result.error);
      if (result.error.startsWith('SELF_CHECK')) setPlan(null);
      if (result.error.toLowerCase().includes('connect schwab')) setConnected(false);
      return;
    }
    setPlan(result.plan);
    setLivePrice(String(result.plan.referencePrice));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-3xl font-bold text-text-primary tracking-tight">GEX</h1>
          <p className="text-text-muted text-sm mt-1">
            Positive strikes are speed bumps. Negative strikes are magnets. For scalping, use 0DTE and Intraday. Through monthly is the structure still there after today’s expiration.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {ticker === 'ES' && (
            <>
              <label className="text-sm text-text-secondary">
                Expirations
                <select
                  value={expiryScope}
                  onChange={(event) => setExpiryScope(event.target.value as GexExpiryScope)}
                  className="mt-1 block bg-surface-2 border border-border rounded-xl px-3 py-2.5 text-text-primary"
                >
                  {(Object.keys(EXPIRY_LABEL) as GexExpiryScope[]).map((item) => (
                    <option key={item} value={item}>{EXPIRY_LABEL[item]}</option>
                  ))}
                </select>
              </label>
              <label className="text-sm text-text-secondary">
                Gamma
                <select
                  value={gammaModel}
                  onChange={(event) => setGammaModel(event.target.value as GexGammaModel)}
                  className="mt-1 block bg-surface-2 border border-border rounded-xl px-3 py-2.5 text-text-primary"
                >
                  {(Object.keys(GAMMA_LABEL) as GexGammaModel[]).map((item) => (
                    <option key={item} value={item}>{GAMMA_LABEL[item]}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label className="text-sm text-text-secondary">
            Ticker
            <select
              value={ticker}
              onChange={(event) => setTicker(event.target.value as PlanTicker)}
              className="mt-1 block bg-surface-2 border border-border rounded-xl px-3 py-2.5 text-text-primary"
            >
              {PLAN_TICKERS.map((item) => (
                <option key={item} value={item}>{item}</option>
              ))}
            </select>
          </label>
          {connected ? (
            <button
              type="button"
              onClick={() => void run()}
              disabled={running}
              className="px-4 py-2.5 bg-accent text-white rounded-xl text-sm font-semibold hover:bg-accent-hover disabled:opacity-50"
            >
              {running ? 'Reading the chain...' : 'Run analysis'}
            </button>
          ) : (
            <a
              href="/api/schwab/start"
              className="px-4 py-2.5 bg-accent text-white rounded-xl text-sm font-semibold hover:bg-accent-hover"
            >
              Connect Schwab
            </a>
          )}
        </div>
      </div>

      {notice && (
        <div className="bg-blue-500/10 border border-blue-500/30 text-blue-700 dark:text-blue-300 rounded-2xl px-4 py-3 text-sm">{notice}</div>
      )}

      {!connected && localHost && (
        <p className="text-xs text-text-muted">
          After you approve Schwab, the browser returns through https://127.0.0.1:8182. Accept the certificate warning the first time.
        </p>
      )}

      {error && (
        <pre className="bg-loss/10 border border-loss/30 text-loss rounded-2xl px-4 py-3 text-xs whitespace-pre-wrap">{error}</pre>
      )}

      {loading && !plan && (
        <div className="py-16 text-center">
          <div className="w-8 h-8 border-2 border-text-muted border-t-accent rounded-full animate-spin mx-auto" />
        </div>
      )}

      {!loading && !plan && !error && (
        <div className="bg-surface-1 border border-border rounded-2xl px-5 py-10 text-center text-text-secondary">
          No GEX saved for {ticker} yet. {connected ? 'Run analysis to read the Schwab chain.' : 'Connect Schwab, then run analysis.'}
        </div>
      )}

      {choiceChanged && (
        <p className="text-sm text-text-secondary">
          This ladder is {EXPIRY_LABEL[savedChoice.expiryScope]} · {GAMMA_LABEL[savedChoice.gammaModel]}. Run analysis to apply {EXPIRY_LABEL[expiryScope]} · {GAMMA_LABEL[gammaModel]}.
        </p>
      )}

      {plan && reading && (
        <PlanResult
          plan={plan}
          livePrice={livePrice}
          onPrice={setLivePrice}
          regime={reading.regime}
          line={reading.lineInTheSand}
          statements={reading.statements}
          price={price}
        />
      )}

      <MarketContextPanel />
    </div>
  );
}

function PlanResult({
  plan,
  livePrice,
  onPrice,
  regime,
  line,
  statements,
  price,
}: {
  plan: PlanView;
  livePrice: string;
  onPrice: (value: string) => void;
  regime: Regime;
  line: number | null;
  statements: string[];
  price: number;
}) {
  const [copied, setCopied] = useState(false);
  const change = Number.isFinite(price) ? price - plan.priorSettle : null;
  const fromFlip = plan.flip != null && Number.isFinite(price) ? price - plan.flip : null;
  const nearest = (kind: PlanLevel['kind']) => plan.levels
    .filter((level) => level.kind === kind)
    .sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0];
  const magnet = Number.isFinite(price) ? nearest('magnet') : undefined;
  const bump = Number.isFinite(price) ? nearest('speed_bump') : undefined;

  const report = plan.report as unknown as EsGexReport | null;
  const stored = report && Array.isArray(report.expiries) ? report : null;
  const shown = stored
    ? applyLast(stored, Number.isFinite(price) ? price : plan.referencePrice)
    : null;

  const copy = async () => {
    let body: string;
    if (shown) {
      const { text, ...data } = shown;
      body = `${text}\n\n${JSON.stringify(data, null, 2)}`;
    } else {
      body = gexPayload(plan, price).text;
    }
    try {
      await navigator.clipboard.writeText(body);
    } catch {
      const area = document.createElement('textarea');
      area.value = body;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const proxy = plan.contract?.includes('via SPY')
    ? 'SPY PROXY'
    : plan.contract?.includes('via QQQ')
      ? 'QQQ PROXY'
      : null;

  const visualLevels: VisualLevel[] = shown
    ? shown.levels.map((level) => ({
      indexStrike: level.strike,
      price: level.es,
      netGamma: level.netBn * 1e9,
      netBn: level.netBn,
      kind: level.type === 'MAGNET' ? 'magnet' : 'speed_bump',
      material: level.material,
      strike: level.strike,
      book: level.book,
    }))
    : plan.levels;
  const flipPrice = shown ? shown.flipEs : plan.flip;
  const sandLow = shown ? shown.sandLow : line;
  const sandHigh = shown ? shown.sandHigh : null;
  const shownRegime = shown ? shown.regime : regime;
  const fromShownFlip = flipPrice != null && Number.isFinite(price) ? price - flipPrice : fromFlip;

  return (
    <div className="space-y-4">
      {proxy && <div className="text-xl font-bold tracking-wide text-text-primary">{proxy}</div>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className={`px-3 py-1 rounded-full text-sm font-semibold ${regimeClass(shownRegime)}`}>
            {REGIME_LABEL[shownRegime]}
          </span>
          <span className="text-sm text-text-muted">
            {plan.ticker === 'ES' ? `${EXPIRY_LABEL[savedGexChoice(plan).expiryScope]} · ${GAMMA_LABEL[savedGexChoice(plan).gammaModel]} · ` : ''}
            {plan.underlying} via {plan.provider}
            {plan.contract ? ` · ${plan.contract}` : ''}
            {' · '}saved {new Date(plan.createdAt).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void copy()}
          className="px-3 py-2 border border-border rounded-xl text-sm font-medium text-text-primary hover:bg-surface-2"
        >
          {copied ? 'Copied' : 'Copy for AI'}
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Last" value={money(Number.isFinite(price) ? price : null)} hint={change == null ? undefined : `${change > 0 ? '+' : ''}${change.toFixed(2)} vs settle`} />
        <Stat label="Flip" value={money(flipPrice)} hint={fromShownFlip == null ? undefined : `${fromShownFlip > 0 ? '+' : ''}${fromShownFlip.toFixed(2)} from last`} />
        <Stat label="Line in the sand" value={sandLow == null ? '—' : `${money(sandLow)}${sandHigh == null ? '' : ` – ${money(sandHigh)}`}`} />
        <Stat label="VIX" value={(shown?.vix ?? plan.vix) == null ? '—' : (shown?.vix ?? plan.vix)!.toFixed(2)} hint={shown ? `Spot ${shown.spotUsed.toFixed(2)}` : `Settle ${money(plan.priorSettle)}`} />
        <Stat label="Nearest magnet" value={magnet ? money(magnet.price) : '—'} hint={magnet ? `${magnet.netBn > 0 ? '+' : ''}${magnet.netBn.toFixed(2)} Bn` : 'None material'} />
        <Stat label="Nearest speed bump" value={bump ? money(bump.price) : '—'} hint={bump ? `+${bump.netBn.toFixed(2)} Bn` : 'None material'} />
        <Stat label="Band / zone" value={`${plan.band} / ${plan.zone}`} hint="Points" />
        <Stat label="Book" value={plan.contract?.includes('via') ? plan.contract.split(' via ')[1] : plan.underlying} hint={plan.contract || plan.provider} />
      </div>

      <div className={shown ? '' : 'grid grid-cols-1 xl:grid-cols-[minmax(0,1.45fr)_minmax(280px,0.7fr)] gap-4'}>
        <div className="bg-surface-1 border border-border rounded-2xl p-4">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-text-primary">Price ladder</h2>
              <p className="text-xs text-text-muted mt-0.5">
                {shown
                  ? `Top 4 by size within 150 pts of last, plus the largest magnet and speed bump. Material is |net| ≥ ${shown.thresholdBn.toFixed(2)} Bn.`
                  : 'Strikes at or above 0.50 Bn. Distance is from the last price.'}
              </p>
            </div>
            <label className="text-xs text-text-secondary flex items-center gap-2">
              Last
              <input
                type="number"
                step={plan.ticker === 'ES' || plan.ticker === 'NQ' ? '0.25' : '0.01'}
                value={livePrice}
                onChange={(event) => onPrice(event.target.value)}
                className="w-32 bg-surface-2 border border-border rounded-lg px-2 py-1.5 text-sm text-text-primary tabular-nums"
              />
            </label>
          </div>
          <Ladder
            levels={visualLevels}
            price={price}
            flip={flipPrice}
            line={sandLow}
            lineHigh={sandHigh}
            zone={plan.zone}
          />
        </div>
        {shown?.planInputs && (
          <pre className="bg-surface-1 border border-border rounded-2xl p-4 text-xs text-text-primary whitespace-pre-wrap overflow-x-auto">{formatPlanInputs(shown.planInputs)}</pre>
        )}
        {!shown && <div className="bg-surface-1 border border-border rounded-2xl p-4">
          <h2 className="text-sm font-semibold text-text-primary mb-3">If / then</h2>
          <ol className="space-y-3 text-sm text-text-secondary list-decimal pl-4">
            {statements.map((statement) => (
              <li key={statement}>{statement}</li>
            ))}
          </ol>
          {plan.vix == null && (
            <p className="text-xs text-text-muted mt-4">VIX was not in this read.</p>
          )}
        </div>}
      </div>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="bg-surface-1 border border-border rounded-2xl px-4 py-3">
      <div className="text-2xs uppercase tracking-wide text-text-muted">{label}</div>
      <div className="text-lg font-semibold text-text-primary tabular-nums mt-1">{value}</div>
      {hint && <div className="text-xs text-text-muted tabular-nums mt-0.5 truncate">{hint}</div>}
    </div>
  );
}

type VisualLevel = PlanLevel & { material?: boolean; strike?: number; book?: string };

type LadderRow =
  | { id: string; kind: 'level'; price: number; level: VisualLevel; sand: boolean }
  | { id: string; kind: 'flip'; price: number }
  | { id: string; kind: 'here'; price: number };

function Ladder({
  levels,
  price,
  flip,
  line,
  lineHigh,
  zone,
}: {
  levels: VisualLevel[];
  price: number;
  flip: number | null;
  line: number | null;
  lineHigh?: number | null;
  zone: number;
}) {
  const maxAbs = Math.max(...levels.map((level) => Math.abs(level.netBn)), 0.01);
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(zone / 4, 0.05);
  const onSand = (value: number) => (line != null && near(value, line)) || (lineHigh != null && near(value, lineHigh));
  const rows: LadderRow[] = levels.map((level) => ({
    id: `level-${level.indexStrike}`,
    kind: 'level',
    price: level.price,
    level,
    sand: onSand(level.price),
  }));
  if (flip != null && !levels.some((level) => near(level.price, flip))) {
    rows.push({ id: 'flip', kind: 'flip', price: flip });
  }
  if (Number.isFinite(price) && !levels.some((level) => near(level.price, price))) {
    rows.push({ id: 'here', kind: 'here', price });
  }
  rows.sort((a, b) => b.price - a.price);

  if (rows.length === 0) {
    return <p className="text-sm text-text-secondary py-8 text-center">No material strikes cleared 0.50 Bn.</p>;
  }

  const cols = 'grid grid-cols-[7.75rem_minmax(8rem,1fr)_6rem_minmax(16rem,auto)] gap-x-5 items-center px-4';

  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <div className="min-w-[760px]">
      <div className={`${cols} py-2.5 text-2xs uppercase tracking-wide text-text-muted bg-surface-2`}>
        <span>Price</span>
        <span>Net gamma</span>
        <span className="text-right">From last</span>
        <span className="text-right">Level</span>
      </div>
      {rows.map((row) => {
        const distance = Number.isFinite(price) ? row.price - price : null;
        if (row.kind === 'here') {
          return (
            <div key={row.id} className={`${cols} py-3 bg-text-primary text-bg`}>
              <span className="font-semibold tabular-nums whitespace-nowrap">{money(row.price)}</span>
              <span className="text-xs uppercase tracking-wide">Last price</span>
              <span className="text-right text-xs tabular-nums whitespace-nowrap">0.00</span>
              <span className="justify-self-end text-xs font-semibold whitespace-nowrap">Here</span>
            </div>
          );
        }
        if (row.kind === 'flip') {
          return (
            <div key={row.id} className={`${cols} py-3 border-y border-dashed border-text-muted/50 bg-surface-2/70`}>
              <span className="font-medium tabular-nums text-text-primary whitespace-nowrap">{money(row.price)}</span>
              <span className="text-xs text-text-secondary pr-2">Zero gamma. A cross here changes the regime.</span>
              <span className="text-right text-xs tabular-nums text-text-secondary whitespace-nowrap">{distance == null ? '—' : signedPoints(distance)}</span>
              <span className="justify-self-end text-xs font-semibold uppercase tracking-wide text-text-primary whitespace-nowrap">Flip</span>
            </div>
          );
        }
        const magnet = row.level.kind === 'magnet';
        const width = Math.max(8, (Math.abs(row.level.netBn) / maxAbs) * 100);
        const onFlip = flip != null && near(row.price, flip);
        return (
          <div
            key={row.id}
            className={`${cols} py-3 border-t border-border ${magnet ? 'bg-loss/10' : 'bg-blue-500/10'} ${onFlip ? 'border-y border-dashed border-text-muted/50' : ''}`}
          >
            <span className="font-semibold tabular-nums text-text-primary whitespace-nowrap">
              {money(row.price)}
              {row.level.strike != null && <span className="block mt-0.5 text-2xs font-normal text-text-muted">{row.level.book} {row.level.strike.toFixed(2)}</span>}
            </span>
            <div className="min-w-0 pr-2">
              <div className="h-2 rounded-full bg-surface-1 overflow-hidden">
                <div className={`h-full rounded-full ${magnet ? 'bg-loss' : 'bg-blue-500'}`} style={{ width: `${width}%` }} />
              </div>
              <div className={`mt-1 text-xs tabular-nums whitespace-nowrap ${magnet ? 'text-loss' : 'text-blue-700 dark:text-blue-300'}`}>
                {row.level.netBn > 0 ? '+' : ''}{row.level.netBn.toFixed(2)} Bn
              </div>
            </div>
            <span className="text-right text-xs tabular-nums text-text-secondary whitespace-nowrap">{distance == null ? '—' : signedPoints(distance)}</span>
            <span className="flex flex-wrap justify-end items-center gap-2">
              {row.sand && <span className="px-2 py-0.5 rounded-full bg-surface-1 text-2xs uppercase tracking-wide text-text-primary whitespace-nowrap">Sand</span>}
              {row.level.material && <span className="px-2 py-0.5 rounded-full bg-surface-1 text-2xs uppercase tracking-wide text-text-primary whitespace-nowrap">Material</span>}
              <span className={`px-2 py-0.5 rounded-full text-2xs font-semibold uppercase tracking-wide whitespace-nowrap ${magnet ? 'bg-loss/15 text-loss' : 'bg-blue-500/15 text-blue-700 dark:text-blue-300'}`}>
                {magnet ? 'Magnet' : 'Speed bump'}
              </span>
            </span>
          </div>
        );
      })}
      </div>
    </div>
  );
}

function signedPoints(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}`;
}
