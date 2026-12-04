import { readPlan } from './engine';
import { PlanLevel, PlanView } from './types';

export interface GexLevel {
  price: number;
  netBn: number;
  kind: PlanLevel['kind'];
  label: 'Magnet' | 'Speed bump';
  distance: number;
}

export interface GexPayload {
  ticker: string;
  asOf: string;
  price: number;
  quotedPrice: number;
  priorSettle: number;
  changeFromSettle: number | null;
  flip: number | null;
  distanceToFlip: number | null;
  regime: string;
  band: number;
  zone: number;
  lineInTheSand: number | null;
  vix: number | null;
  contract: string | null;
  underlying: string;
  provider: string;
  book: string;
  levels: GexLevel[];
  statements: string[];
  text: string;
}

function px(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function signed(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)}`;
}

function bookNote(plan: PlanView): string {
  if (plan.contract?.includes('via SPY')) return 'SPY gamma scaled into the futures price. Index open interest was empty.';
  if (plan.contract?.includes('via QQQ')) return 'QQQ gamma scaled into the futures price. Index open interest was empty.';
  return `${plan.underlying} gamma from Schwab.`;
}

export function gexPayload(plan: PlanView, price: number): GexPayload {
  const reading = readPlan({
    price,
    flip: plan.flip,
    band: plan.band,
    zone: plan.zone,
    levels: plan.levels,
  });
  const levels: GexLevel[] = [...plan.levels]
    .sort((a, b) => b.price - a.price)
    .map((level) => ({
      price: level.price,
      netBn: Math.round(level.netBn * 100) / 100,
      kind: level.kind,
      label: level.kind === 'magnet' ? 'Magnet' : 'Speed bump',
      distance: Math.round((level.price - price) * 100) / 100,
    }));
  const change = Number.isFinite(price) && Number.isFinite(plan.priorSettle) ? price - plan.priorSettle : null;
  const distanceToFlip = plan.flip == null || !Number.isFinite(price) ? null : price - plan.flip;
  const saved = new Date(plan.createdAt).toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
  const lines = [
    `${plan.ticker} gamma exposure`,
    `Saved ${saved}`,
    `Book: ${bookNote(plan)}${plan.contract ? ` Contract ${plan.contract}.` : ''}`,
    `Last ${px(price)}`,
    `Prior settle ${px(plan.priorSettle)} (${signed(change)})`,
    `Flip ${px(plan.flip)} (${signed(distanceToFlip)} from last)`,
    `Regime ${reading.regime}. Band ${px(plan.band)}. Zone ${px(plan.zone)}.`,
    `Line in the sand ${px(reading.lineInTheSand)}`,
    `VIX ${plan.vix == null ? '—' : plan.vix.toFixed(2)}`,
    'Levels, high to low. Positive net gamma is a speed bump. Negative net gamma is a magnet. Under 0.50 Bn is omitted.',
    ...levels.map((level) => `${px(level.price)}  ${signed(level.netBn)} Bn  ${level.label}  ${signed(level.distance)} from last`),
    'If / then',
    ...reading.statements.map((statement) => `- ${statement}`),
  ];
  return {
    ticker: plan.ticker,
    asOf: plan.createdAt,
    price,
    quotedPrice: plan.referencePrice,
    priorSettle: plan.priorSettle,
    changeFromSettle: change == null ? null : Math.round(change * 100) / 100,
    flip: plan.flip,
    distanceToFlip: distanceToFlip == null ? null : Math.round(distanceToFlip * 100) / 100,
    regime: reading.regime,
    band: plan.band,
    zone: plan.zone,
    lineInTheSand: reading.lineInTheSand,
    vix: plan.vix,
    contract: plan.contract,
    underlying: plan.underlying,
    provider: plan.provider,
    book: bookNote(plan),
    levels,
    statements: reading.statements,
    text: lines.join('\n'),
  };
}
