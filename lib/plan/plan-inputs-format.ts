export interface PlanInputs {
  contract: string;
  planSession: string;
  sessions: string[];
  m: number | null;
  onRange: number | null;
  medianOn: number | null;
  priorRthRange: number | null;
  medianDayRange: number | null;
  bar0830: number | null;
  median0830: number | null;
  spike: boolean | null;
  price: number | null;
  priceSource: 'last' | 'open0930' | null;
  priorRthClose: number | null;
  gap: number | null;
  gapRatio: number | null;
  onHigh: number | null;
  onLow: number | null;
  onPositionPct: number | null;
  predicted: number | null;
  likelyLow: number | null;
  likelyHigh: number | null;
  wideLow: number | null;
  wideHigh: number | null;
  barsPass: boolean;
  barsStatus: 'PASS' | 'WARN' | 'FAIL';
  barsDetail: string;
  priorHalfDay: boolean;
  priorSession: string | null;
  lastFullSession: string | null;
  lastFullRange: number | null;
  predictedHalf: number | null;
  likelyHalfLow: number | null;
  likelyHalfHigh: number | null;
  wideHalfLow: number | null;
  wideHalfHigh: number | null;
  predictedFull: number | null;
  likelyFullLow: number | null;
  likelyFullHigh: number | null;
  wideFullLow: number | null;
  wideFullHigh: number | null;
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export function pricePlanInputs(inputs: PlanInputs, last: number): PlanInputs {
  if (inputs.priceSource !== 'last' || !Number.isFinite(last)) return inputs;
  return withPrice(inputs, last, 'last');
}

export function withPrice(inputs: PlanInputs, price: number, source: 'last' | 'open0930'): PlanInputs {
  const gap = inputs.priorRthClose == null ? null : price - inputs.priorRthClose;
  const gapRatio = gap == null || inputs.medianDayRange == null || inputs.medianDayRange === 0
    ? null
    : Math.abs(gap) / inputs.medianDayRange;
  const onPositionPct = inputs.onHigh == null || inputs.onLow == null || inputs.onHigh === inputs.onLow
    ? null
    : ((price - inputs.onLow) / (inputs.onHigh - inputs.onLow)) * 100;
  const raw = predict({
    m: inputs.m,
    onRange: inputs.onRange,
    medianOn: inputs.medianOn,
    priorRthRange: inputs.priorRthRange,
    medianDayRange: inputs.medianDayRange,
    spike: inputs.spike,
    gapRatio,
  });
  const predicted = raw == null ? null : round2(raw);
  const fullRaw = inputs.priorHalfDay ? predict({
    m: inputs.m,
    onRange: inputs.onRange,
    medianOn: inputs.medianOn,
    priorRthRange: inputs.lastFullRange,
    medianDayRange: inputs.medianDayRange,
    spike: inputs.spike,
    gapRatio,
  }) : null;
  const predictedFull = fullRaw == null ? null : round2(fullRaw);
  const bands = (value: number | null) => ({
    likelyLow: value == null ? null : round2(value * 0.77),
    likelyHigh: value == null ? null : round2(value * 1.27),
    wideLow: value == null ? null : round2(value * 0.62),
    wideHigh: value == null ? null : round2(value * 1.59),
  });
  const halfBands = bands(inputs.priorHalfDay ? predicted : null);
  const fullBands = bands(predictedFull);
  return {
    ...inputs,
    price: round2(price),
    priceSource: source,
    gap: gap == null ? null : round2(gap),
    gapRatio: gapRatio == null ? null : Number(gapRatio.toFixed(4)),
    onPositionPct: onPositionPct == null ? null : Number(onPositionPct.toFixed(1)),
    predicted,
    likelyLow: predicted == null ? null : round2(predicted * 0.77),
    likelyHigh: predicted == null ? null : round2(predicted * 1.27),
    wideLow: predicted == null ? null : round2(predicted * 0.62),
    wideHigh: predicted == null ? null : round2(predicted * 1.59),
    predictedHalf: inputs.priorHalfDay ? predicted : null,
    likelyHalfLow: halfBands.likelyLow,
    likelyHalfHigh: halfBands.likelyHigh,
    wideHalfLow: halfBands.wideLow,
    wideHalfHigh: halfBands.wideHigh,
    predictedFull,
    likelyFullLow: fullBands.likelyLow,
    likelyFullHigh: fullBands.likelyHigh,
    wideFullLow: fullBands.wideLow,
    wideFullHigh: fullBands.wideHigh,
  };
}

function predict(input: {
  m: number | null;
  onRange: number | null;
  medianOn: number | null;
  priorRthRange: number | null;
  medianDayRange: number | null;
  spike: boolean | null;
  gapRatio: number | null;
}) {
  if (
    input.m == null || input.m <= 0
    || input.onRange == null || input.medianOn == null || input.medianOn <= 0
    || input.priorRthRange == null || input.medianDayRange == null || input.medianDayRange <= 0
    || input.spike == null || input.gapRatio == null
  ) return null;
  const gapBase = 1 + input.gapRatio;
  if (gapBase <= 0) return null;
  return 1.665
    * input.m ** 0.855
    * (input.onRange / input.medianOn) ** 0.34
    * (input.priorRthRange / input.medianDayRange) ** 0.222
    * (input.spike ? 1.134 : 1)
    * gapBase ** -0.071;
}

function px(value: number | null, digits = 2) {
  if (value == null || !Number.isFinite(value)) return 'MISSING';
  return value.toFixed(digits);
}

function band(low: number | null, high: number | null) {
  if (low == null || high == null) return 'MISSING';
  return `${low.toFixed(2)} ${high.toFixed(2)}`;
}

export function formatPlanInputs(inputs: PlanInputs) {
  const lines = [
    'PLAN INPUTS',
    `CONTRACT          ${inputs.contract}`,
    `PLAN_SESSION      ${inputs.planSession}`,
    `SESSIONS          ${inputs.sessions.length}`,
    `SESSION_DATES     ${inputs.sessions.join(',') || 'NONE'}`,
    `M                 ${px(inputs.m)}`,
    `ON_RANGE          ${px(inputs.onRange)}`,
    `MEDIAN_ON         ${px(inputs.medianOn)}`,
    `PRIOR_RTH_RANGE   ${px(inputs.priorRthRange)}`,
    `MEDIAN_DAY_RANGE  ${px(inputs.medianDayRange)}`,
    `BAR_0830_RANGE    ${px(inputs.bar0830)}`,
    `MEDIAN_0830       ${px(inputs.median0830)}`,
    `PRIOR_SESSION     ${inputs.priorSession ?? 'MISSING'}`,
    `PRIOR_HALF_DAY    ${inputs.priorHalfDay ? 'YES' : 'NO'}`,
    `SPIKE             ${inputs.spike == null ? 'spike: unavailable' : inputs.spike ? 'YES' : 'NO'}`,
    `PRICE             ${px(inputs.price)}`,
    `PRICE_SOURCE      ${inputs.priceSource === 'open0930' ? '09:30 open' : inputs.priceSource === 'last' ? 'last' : 'MISSING'}`,
    `PRIOR_RTH_CLOSE   ${px(inputs.priorRthClose)}`,
    `GAP               ${px(inputs.gap)}`,
    `GAP_RATIO         ${px(inputs.gapRatio, 4)}`,
    `ON_HIGH           ${px(inputs.onHigh)}`,
    `ON_LOW            ${px(inputs.onLow)}`,
    `ON_POSITION_PCT   ${px(inputs.onPositionPct, 1)}`,
    ...(inputs.priorHalfDay ? [
      `PRED_2H_HALFDAY   ${px(inputs.predictedHalf)}`,
      `LIKELY_HALFDAY    ${band(inputs.likelyHalfLow, inputs.likelyHalfHigh)}`,
      `WIDE_HALFDAY      ${band(inputs.wideHalfLow, inputs.wideHalfHigh)}`,
      `LAST_FULL_SESSION ${inputs.lastFullSession ?? 'MISSING'}`,
      `LAST_FULL_RANGE   ${px(inputs.lastFullRange)}`,
      `PRED_2H_LASTFULL  ${px(inputs.predictedFull)}`,
      `LIKELY_LASTFULL   ${band(inputs.likelyFullLow, inputs.likelyFullHigh)}`,
      `WIDE_LASTFULL     ${band(inputs.wideFullLow, inputs.wideFullHigh)}`,
    ] : [
      `PRED_2H           ${px(inputs.predicted)}`,
      `LIKELY            ${band(inputs.likelyLow, inputs.likelyHigh)}`,
      `WIDE              ${band(inputs.wideLow, inputs.wideHigh)}`,
    ]),
  ];
  return lines.join('\n');
}
