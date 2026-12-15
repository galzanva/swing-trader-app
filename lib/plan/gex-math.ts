/** ES prices are quarter-point ticks. Basis itself is not a price. */
export function roundQuarter(value: number): number {
  return Math.round(value * 4) / 4;
}

export function thirdFriday(year: number, month: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const friday = 1 + ((5 - first.getUTCDay() + 7) % 7);
  const day = friday + 14;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function nextMonthlyOpex(today: string): string {
  let [year, month] = today.split('-').map(Number);
  let opex = thirdFriday(year, month);
  if (opex < today) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    opex = thirdFriday(year, month);
  }
  return opex;
}

export function bsGamma(spot: number, strike: number, years: number, sigma: number, rate = 0): number {
  if (spot <= 0 || strike <= 0 || years <= 0 || sigma <= 0) return 0;
  const volTime = sigma * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (rate + 0.5 * sigma * sigma) * years) / volTime;
  const density = Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI);
  return density / (spot * volTime);
}

/** Dollar gamma for a 1% move. */
export function dollarGex(gamma: number, openInterest: number, spot: number): number {
  return gamma * openInterest * 100 * spot * spot * 0.01;
}

export type GexExpiryScope = '0dte' | 'monthly' | 'all';
export type GexGammaModel = 'naive' | 'intraday';

/** |net| at or above this is material. SPY's book is about one tenth of SPX. */
export const GEX_THRESHOLD: Record<'SPX' | 'SPY', number> = {
  SPX: 0.5e9,
  SPY: 0.05e9,
};

export interface GexContract {
  strike: number;
  expiration: string;
  type: 'call' | 'put';
  root: string;
  openInterest: number;
  gamma: number;
  iv: number;
  years: number;
}

export interface StrikeGex {
  spx: number;
  call: number;
  put: number;
  net: number;
  call0: number;
  put0: number;
}

export function strikesFromContracts(contracts: GexContract[], spot: number, zeroDte: string, model: GexGammaModel = 'intraday'): StrikeGex[] {
  const byStrike = new Map<number, StrikeGex>();
  for (const contract of contracts) {
    if (contract.openInterest <= 0) continue;
    const gamma = gammaAt(contract, spot, model);
    if (!Number.isFinite(gamma) || gamma === 0) continue;
    const key = contract.strike;
    const row = byStrike.get(key) || { spx: key, call: 0, put: 0, net: 0, call0: 0, put0: 0 };
    const dollars = dollarGex(gamma, contract.openInterest, spot);
    const zeroDay = contract.expiration === zeroDte;
    if (contract.type === 'call') {
      row.call += dollars;
      if (zeroDay) row.call0 += dollars;
    } else {
      row.put += dollars;
      if (zeroDay) row.put0 += dollars;
    }
    row.net = row.call - row.put;
    byStrike.set(key, row);
  }
  return [...byStrike.values()].sort((a, b) => a.spx - b.spx);
}

export function gammaAt(contract: GexContract, spot: number, model: GexGammaModel = 'intraday'): number {
  if (contract.openInterest <= 0) return 0;
  if (model === 'intraday' && contract.iv > 0 && contract.years > 0) {
    return bsGamma(spot, contract.strike, contract.years, contract.iv);
  }
  return Number.isFinite(contract.gamma) && contract.gamma > 0 ? contract.gamma : 0;
}

export function netGexAtSpot(contracts: GexContract[], spot: number, model: GexGammaModel = 'intraday'): number {
  let net = 0;
  for (const contract of contracts) {
    const gamma = gammaAt(contract, spot, model);
    if (gamma === 0) continue;
    const dollars = dollarGex(gamma, contract.openInterest, spot);
    net += contract.type === 'call' ? dollars : -dollars;
  }
  return net;
}

/** Zero of repriced net GEX nearest the current spot, on the same contracts passed in. */
export function zeroGammaSpot(contracts: GexContract[], spot: number, model: GexGammaModel = 'intraday'): { price: number; low: number; high: number; contracts: number } | null {
  const live = contracts.filter((contract) => gammaAt(contract, spot, model) !== 0).length;
  const spans = [0.03, 0.08];
  for (const span of spans) {
    const low = Math.floor(spot * (1 - span));
    const high = Math.ceil(spot * (1 + span));
    const spots: number[] = [];
    const nets: number[] = [];
    for (let price = low; price <= high; price += 1) {
      spots.push(price);
      nets.push(netGexAtSpot(contracts, price, model));
    }
    const found = zeroCross(spots, nets, spot);
    if (found != null) return { price: found, low, high, contracts: live };
  }
  return null;
}

export interface MaterialStrike {
  spx: number;
  es: number;
  net: number;
  call: number;
  put: number;
  call0Share: number;
  put0Share: number;
  kind: 'speed_bump' | 'magnet';
  material: boolean;
}

export function strikeRows(rows: StrikeGex[], toEs: (strike: number) => number, threshold: number): MaterialStrike[] {
  return rows.map((row) => ({
    spx: row.spx,
    es: toEs(row.spx),
    net: row.net,
    call: row.call,
    put: row.put,
    call0Share: row.call > 0 ? row.call0 / row.call : 0,
    put0Share: row.put > 0 ? row.put0 / row.put : 0,
    kind: row.net >= 0 ? 'speed_bump' as const : 'magnet' as const,
    material: Math.abs(row.net) >= threshold,
  }));
}

/** Top 4 by |net| on each side of last, inside the window, plus the biggest magnet and speed bump. */
export function chooseLevels(levels: MaterialStrike[], esLast: number, window = 150): MaterialStrike[] {
  const inside = levels.filter((level) => Math.abs(level.es - esLast) <= window);
  const bySize = (a: MaterialStrike, b: MaterialStrike) => Math.abs(b.net) - Math.abs(a.net);
  const above = inside.filter((level) => level.es >= esLast).sort(bySize).slice(0, 4);
  const below = inside.filter((level) => level.es < esLast).sort(bySize).slice(0, 4);
  const magnet = inside.filter((level) => level.kind === 'magnet').sort((a, b) => a.net - b.net)[0];
  const bump = inside.filter((level) => level.kind === 'speed_bump').sort((a, b) => b.net - a.net)[0];
  const chosen = new Map<number, MaterialStrike>();
  for (const level of [...above, ...below, magnet, bump]) {
    if (level) chosen.set(level.spx, level);
  }
  return [...chosen.values()].sort((a, b) => b.es - a.es);
}

export function sandEdges(levels: MaterialStrike[], esLast: number): { low: number; high: number; left: MaterialStrike; right: MaterialStrike } | null {
  const ordered = levels.filter((level) => level.material).sort((a, b) => a.es - b.es);
  let best: { low: number; high: number; left: MaterialStrike; right: MaterialStrike; distance: number } | null = null;
  for (let i = 1; i < ordered.length; i++) {
    const left = ordered[i - 1];
    const right = ordered[i];
    if (left.net * right.net >= 0) continue;
    const distance = Math.min(Math.abs(left.es - esLast), Math.abs(right.es - esLast));
    if (!best || distance < best.distance) best = { low: left.es, high: right.es, left, right, distance };
  }
  return best ? { low: best.low, high: best.high, left: best.left, right: best.right } : null;
}

export function regimeAt(esLast: number, flipEs: number | null): 'POSITIVE' | 'NEGATIVE' | 'NEAR_FLIP' | 'NONE' {
  if (flipEs == null || !Number.isFinite(flipEs)) return 'NONE';
  if (esLast > flipEs + 25) return 'POSITIVE';
  if (esLast < flipEs - 25) return 'NEGATIVE';
  return 'NEAR_FLIP';
}

export function zeroCross(spots: number[], nets: number[], spot: number): number | null {
  let best: { price: number; distance: number } | null = null;
  for (let i = 1; i < spots.length; i++) {
    const before = nets[i - 1];
    const after = nets[i];
    if (before === 0 && after === 0) continue;
    if (before === 0 || after === 0 || before * after < 0) {
      const weight = Math.abs(before) / (Math.abs(before) + Math.abs(after) || 1);
      const price = before === 0 ? spots[i - 1] : after === 0 ? spots[i] : spots[i - 1] + (spots[i] - spots[i - 1]) * weight;
      const distance = Math.abs(price - spot);
      if (!best || distance < best.distance) best = { price, distance };
      continue;
    }
  }
  return best ? best.price : null;
}
