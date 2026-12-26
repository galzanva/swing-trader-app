import { regimeAt, roundQuarter } from './gex-math';
import { formatPlanInputs, PlanInputs, pricePlanInputs } from './plan-inputs-format';

export interface EsLevel {
  es: number;
  strike: number;
  book: 'SPX' | 'SPY';
  type: 'SPEED_BUMP' | 'MAGNET';
  netBn: number;
  callBn: number;
  putBn: number;
  dteCall: number;
  dtePut: number;
  distance: number;
  material: boolean;
}

export interface EsGexReport {
  book: 'SPX' | 'SPY';
  proxy: boolean;
  chainTime: string;
  priceTime: string;
  oiDate: string;
  expiries: string[];
  zeroDte: string;
  expiryScope?: '0dte' | 'monthly' | 'all';
  gammaModel?: 'naive' | 'intraday';
  esLast: number;
  esPriorSettle: number;
  esSettleDate: string;
  esSettleSource: string;
  spxPriorClose: number;
  spxCloseDate: string;
  spxCloseSource: string;
  spyPriorClose: number | null;
  spyCloseDate: string | null;
  spyCloseSource: string | null;
  spxOiReason: string;
  spxRoots: string[];
  spxDelayed: boolean | null;
  spxSample: Record<string, unknown> | null;
  spotUsed: number;
  thresholdBn: number;
  basis: number | null;
  ratio: number | null;
  flipStrike: number | null;
  flipEs: number | null;
  flipSlice: string[];
  flipSpot: number | null;
  flipGrid: string;
  flipContracts: number;
  regime: 'POSITIVE' | 'NEGATIVE' | 'NEAR_FLIP' | 'NONE';
  distanceToFlip: number | null;
  sandLow: number | null;
  sandHigh: number | null;
  levels: EsLevel[];
  totals: { callBn: number; putBn: number; netBn: number };
  vix: number | null;
  structure: {
    priorRthHigh: number | null;
    priorRthLow: number | null;
    priorRthVwap: number | null;
    overnightHigh: number | null;
    overnightLow: number | null;
    overnightVwap: number | null;
  };
  selfCheck?: string;
  planInputs?: PlanInputs;
  text: string;
}

function field(label: string, value: string): string {
  return `${label.padEnd(18)}${value}`;
}

function px(value: number | null, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return 'MISSING';
  return value.toFixed(digits);
}

export function formatReport(report: Omit<EsGexReport, 'text'>): string {
  const lines = [
    ...(report.selfCheck ? [report.selfCheck, ''] : []),
    ...(report.proxy ? ['SPY PROXY'] : []),
    field('BOOK', report.book),
    field('CHAIN_TIME', report.chainTime),
    field('PRICE_TIME', report.priceTime),
    field('OI_DATE', report.oiDate),
    field('EXPIRIES', report.expiries.join(',') || 'NONE'),
    field('ZERO_DTE', report.zeroDte),
    field('EXPIRY_SCOPE', report.expiryScope === '0dte' ? '0DTE' : report.expiryScope === 'all' ? 'ALL' : 'MONTHLY'),
    field('GAMMA_MODEL', report.gammaModel === 'naive' ? 'NAIVE' : 'INTRADAY'),
    field('ES_LAST', px(report.esLast)),
    field('ES_PRIOR_SETTLE', px(report.esPriorSettle)),
    field('ES_SETTLE_DATE', report.esSettleDate),
    field('ES_SETTLE_SOURCE', report.esSettleSource),
    field('SPX_PRIOR_CLOSE', px(report.spxPriorClose)),
    field('SPX_CLOSE_DATE', report.spxCloseDate),
    field('SPX_CLOSE_SOURCE', report.spxCloseSource),
    ...(report.proxy ? [
      field('SPY_PRIOR_CLOSE', px(report.spyPriorClose)),
      field('SPY_CLOSE_DATE', report.spyCloseDate || 'MISSING'),
      field('SPY_CLOSE_SOURCE', report.spyCloseSource || 'MISSING'),
      field('RATIO', px(report.ratio, 6)),
    ] : [field('BASIS', px(report.basis))]),
    field('SPX_OI_REASON', report.spxOiReason || 'MISSING'),
    field('SPX_ROOTS', (report.spxRoots ?? []).join(',') || 'NONE'),
    field('SPX_DELAYED', report.spxDelayed == null ? 'MISSING' : String(report.spxDelayed)),
    field('SPOT_USED', px(report.spotUsed)),
    field('THRESHOLD_BN', px(report.thresholdBn)),
    field(report.proxy ? 'FLIP_SPY' : 'FLIP_SPX', report.flipStrike == null ? 'NONE' : report.flipStrike.toFixed(2)),
    field('FLIP_ES', report.flipEs == null ? 'NONE' : report.flipEs.toFixed(2)),
    field('FLIP_SLICE', (report.flipSlice ?? []).join(',') || 'NONE'),
    field('FLIP_SPOT', px(report.flipSpot)),
    field('FLIP_GRID', report.flipGrid || 'NONE'),
    field('FLIP_CONTRACTS', String(report.flipContracts ?? 0)),
    field('REGIME', report.regime),
    field('DIST_TO_FLIP', report.distanceToFlip == null ? 'NONE' : report.distanceToFlip.toFixed(2)),
    field('SAND', report.sandLow == null || report.sandHigh == null ? 'NONE' : `${report.sandLow.toFixed(2)} ${report.sandHigh.toFixed(2)}`),
    field('VIX', report.vix == null ? 'MISSING' : report.vix.toFixed(2)),
    '',
    'ES        STRIKE    BOOK TYPE         NET      CALL       PUT   0DTE_C  0DTE_P    DIST MAT',
    ...report.levels.map((level) => [
      level.es.toFixed(2).padStart(8),
      level.strike.toFixed(2).padStart(9),
      level.book.padStart(5),
      level.type.padStart(11),
      level.netBn.toFixed(2).padStart(8),
      level.callBn.toFixed(2).padStart(9),
      level.putBn.toFixed(2).padStart(9),
      level.dteCall.toFixed(1).padStart(8),
      level.dtePut.toFixed(1).padStart(8),
      level.distance.toFixed(2).padStart(8),
      (level.material ? 'Y' : 'N').padStart(4),
    ].join(' ')),
    '',
    field('TOTAL_CALL_BN', report.totals.callBn.toFixed(2)),
    field('TOTAL_PUT_BN', report.totals.putBn.toFixed(2)),
    field('TOTAL_NET_BN', report.totals.netBn.toFixed(2)),
    '',
    field('PRIOR_RTH_HIGH', px(report.structure.priorRthHigh)),
    field('PRIOR_RTH_LOW', px(report.structure.priorRthLow)),
    field('PRIOR_RTH_VWAP', px(report.structure.priorRthVwap)),
    field('ON_HIGH', px(report.structure.overnightHigh)),
    field('ON_LOW', px(report.structure.overnightLow)),
    field('ON_VWAP', px(report.structure.overnightVwap)),
    ...(report.planInputs ? ['', formatPlanInputs(report.planInputs)] : []),
  ];
  return lines.join('\n');
}

/** Level prices stay put. A new ES last only rewrites distance, regime, and distance to the flip. */
export function applyLast(report: EsGexReport, esLast: number): EsGexReport {
  const last = roundQuarter(esLast);
  const next: Omit<EsGexReport, 'text'> = {
    ...report,
    esLast: last,
    regime: regimeAt(last, report.flipEs),
    distanceToFlip: report.flipEs == null ? null : Number((last - report.flipEs).toFixed(2)),
    levels: report.levels.map((level) => ({
      ...level,
      distance: Number((level.es - last).toFixed(2)),
    })),
    planInputs: report.planInputs ? pricePlanInputs(report.planInputs, last) : report.planInputs,
  };
  return { ...next, text: formatReport(next) };
}
