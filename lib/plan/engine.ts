import {
  MATERIAL_GAMMA,
  PlanLevel,
  PlanReading,
  PlanTicker,
  PriceScale,
  Regime,
} from './types';

export interface StrikeNet {
  indexStrike: number;
  callGamma: number;
  putGamma: number;
  netGamma: number;
}

/** Dollar gamma for a 1% move: gamma × open interest × 100 × spot² × 0.01. */
export function dollarGamma(gamma: number, openInterest: number, spot: number): number {
  return gamma * openInterest * 100 * spot * spot * 0.01;
}

export function netByStrike(
  contracts: { strike: number; type: 'call' | 'put'; gamma: number | null; openInterest: number | null }[],
  spot: number,
): StrikeNet[] {
  const byStrike = new Map<number, { call: number; put: number }>();
  for (const contract of contracts) {
    if (contract.gamma == null || contract.openInterest == null || contract.openInterest <= 0) continue;
    const key = Math.round(contract.strike * 1000) / 1000;
    const row = byStrike.get(key) || { call: 0, put: 0 };
    const dollars = dollarGamma(contract.gamma, contract.openInterest, spot);
    if (contract.type === 'call') row.call += dollars;
    else row.put += dollars;
    byStrike.set(key, row);
  }
  return [...byStrike.entries()]
    .map(([indexStrike, row]) => ({
      indexStrike,
      callGamma: row.call,
      putGamma: row.put,
      netGamma: row.call - row.put,
    }))
    .sort((a, b) => a.indexStrike - b.indexStrike);
}

/** Cumulative call−put gamma crosses zero. The cross closest to the spot wins. */
export function zeroGammaFlip(nets: StrikeNet[], spot: number): number | null {
  let previousStrike = nets[0]?.indexStrike ?? spot;
  let best: { strike: number; distance: number } | null = null;
  let cumulative = 0;
  for (const row of nets) {
    const before = cumulative;
    cumulative += row.netGamma;
    const crossed = (before < 0 && cumulative >= 0) || (before > 0 && cumulative <= 0);
    if (crossed) {
      const span = Math.abs(before) + Math.abs(cumulative);
      const weight = span === 0 ? 0 : Math.abs(before) / span;
      const strike = previousStrike + (row.indexStrike - previousStrike) * weight;
      const distance = Math.abs(strike - spot);
      if (!best || distance < best.distance) best = { strike, distance };
    }
    previousStrike = row.indexStrike;
  }
  return best ? best.strike : null;
}

export function toDisplay(indexStrike: number, scale: PriceScale): number {
  return scale.mode === 'add' ? indexStrike + scale.value : indexStrike * scale.value;
}

export function bandsFor(ticker: PlanTicker, indexSpot: number, displaySpot: number): { band: number; zone: number } {
  if (ticker === 'ES' || ticker === 'NQ') return { band: 25, zone: 3 };
  const ratio = indexSpot > 0 ? displaySpot / indexSpot : 0.1;
  return {
    band: Math.round(25 * ratio * 100) / 100,
    zone: Math.round(3 * ratio * 100) / 100,
  };
}

export function materialLevels(nets: StrikeNet[], scale: PriceScale): PlanLevel[] {
  return nets
    .filter((row) => Math.abs(row.netGamma) >= MATERIAL_GAMMA)
    .map((row) => ({
      indexStrike: row.indexStrike,
      price: toDisplay(row.indexStrike, scale),
      netGamma: row.netGamma,
      netBn: row.netGamma / 1e9,
      kind: row.netGamma > 0 ? 'speed_bump' : 'magnet',
    }));
}

export function lineInTheSand(levels: PlanLevel[], price: number): number | null {
  const ordered = [...levels].sort((a, b) => a.price - b.price);
  let nearest: { price: number; distance: number } | null = null;
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].kind === ordered[i - 1].kind) continue;
    const strike = ordered[i].price;
    const distance = Math.abs(strike - price);
    if (!nearest || distance < nearest.distance) nearest = { price: strike, distance };
  }
  return nearest ? nearest.price : null;
}

export function regimeAt(price: number, flip: number | null, band: number): Regime {
  if (flip == null || !Number.isFinite(flip)) return 'NO_FLIP';
  if (price > flip + band) return 'POSITIVE';
  if (price < flip - band) return 'NEGATIVE';
  return 'NEAR_FLIP';
}

function px(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function bn(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(2)} Bn`;
}

export function readPlan(input: {
  price: number;
  flip: number | null;
  band: number;
  zone: number;
  levels: PlanLevel[];
}): PlanReading {
  const regime = regimeAt(input.price, input.flip, input.band);
  const sand = lineInTheSand(input.levels, input.price);
  const statements: string[] = [];
  const above = input.levels
    .filter((level) => level.price >= input.price)
    .sort((a, b) => a.price - b.price)[0];
  const below = input.levels
    .filter((level) => level.price < input.price)
    .sort((a, b) => b.price - a.price)[0];

  if (regime === 'NO_FLIP') {
    statements.push('If cumulative gamma never crosses zero, there is no flip to lean on. Trade the material strikes on their own.');
  } else if (regime === 'POSITIVE') {
    statements.push(`If price holds more than ${px(input.band)} points above the flip at ${px(input.flip!)}, gamma is positive. Speed bumps should slow a push, and a break back through the flip changes the regime.`);
  } else if (regime === 'NEGATIVE') {
    statements.push(`If price holds more than ${px(input.band)} points below the flip at ${px(input.flip!)}, gamma is negative. Magnets can accelerate a move, and a reclaim of the flip changes the regime.`);
  } else {
    statements.push(`If price is inside ${px(input.band)} points of the flip at ${px(input.flip!)}, the regime is not decided. A small move through the flip changes it.`);
  }

  if (sand != null) {
    statements.push(`If price tags ${px(sand)}, that is the line in the sand: the nearest material strike where gamma changes sign.`);
  }
  if (above) {
    const name = above.kind === 'speed_bump' ? 'speed bump' : 'magnet';
    statements.push(`If price rallies into ${px(above.price)}, the next material level is a ${name} (${bn(above.netBn)}).`);
  }
  if (below) {
    const name = below.kind === 'speed_bump' ? 'speed bump' : 'magnet';
    statements.push(`If price drops into ${px(below.price)}, the next material level is a ${name} (${bn(below.netBn)}).`);
  }
  const inside = input.levels.find((level) => Math.abs(level.price - input.price) <= input.zone);
  if (inside) {
    const name = inside.kind === 'speed_bump' ? 'speed bump' : 'magnet';
    statements.push(`If price is inside the ${px(input.zone)} point zone around ${px(inside.price)}, that ${name} is in play.`);
  }

  return { regime, lineInTheSand: sand, statements };
}
