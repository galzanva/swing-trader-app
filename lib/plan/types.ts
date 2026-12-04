export type PlanTicker = 'ES' | 'NQ' | 'SPY' | 'QQQ';
export type Underlying = 'SPX' | 'NDX';
export type Regime = 'POSITIVE' | 'NEGATIVE' | 'NEAR_FLIP' | 'NO_FLIP' | 'NONE';
export type LevelKind = 'speed_bump' | 'magnet';
export type ScaleMode = 'add' | 'ratio';

export const PLAN_TICKERS: PlanTicker[] = ['ES', 'NQ', 'SPY', 'QQQ'];

export const MATERIAL_GAMMA = 0.5e9;

export interface OptionContract {
  strike: number;
  expiration: string;
  type: 'call' | 'put';
  gamma: number | null;
  openInterest: number | null;
}

export interface OptionsBook {
  provider: string;
  underlying: Underlying;
  spot: number;
  priorClose: number;
  asOf: string | null;
  contracts: OptionContract[];
}

export interface SettleQuote {
  provider: string;
  contract: string | null;
  priorSettle: number;
  last: number | null;
}

export interface PlanLevel {
  indexStrike: number;
  price: number;
  netGamma: number;
  netBn: number;
  kind: LevelKind;
}

export interface PriceScale {
  mode: ScaleMode;
  value: number;
}

export interface PlanReading {
  regime: Regime;
  lineInTheSand: number | null;
  statements: string[];
}

export interface PlanView {
  id: string;
  ticker: PlanTicker;
  underlying: Underlying;
  provider: string;
  contract: string | null;
  indexSpot: number;
  indexPriorClose: number;
  priorSettle: number;
  referencePrice: number;
  scale: PriceScale;
  vix: number | null;
  flip: number | null;
  lineInTheSand: number | null;
  regime: Regime;
  band: number;
  zone: number;
  levels: PlanLevel[];
  statements: string[];
  createdAt: string;
  report: ({ text: string } & Record<string, unknown>) | null;
}
