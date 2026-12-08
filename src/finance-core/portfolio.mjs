import { add, amount, businessDate, fail, listOf, text } from "./common.mjs";

const DAY_MS = 86_400_000;

export function currencyCode(value) {
  if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) fail("invalid_currency", "币种请使用三位国际代码");
  return value;
}

function integerRate(value) {
  if ((typeof value !== "string" && !Number.isSafeInteger(value)) || !/^[1-9][0-9]{0,24}$/.test(String(value))) {
    fail("invalid_rate", "汇率须由正整数分子与分母提供");
  }
  return BigInt(value);
}

function absolute(value) { return value < 0n ? -value : value; }

// A rate is quoted in reporting minor units per source minor unit. This also handles currencies whose minor units differ.
export function normalizeRate(input) {
  const date = businessDate(input.date);
  const from = currencyCode(input.from);
  const to = currencyCode(input.to);
  const numerator = String(integerRate(input.numerator));
  const denominator = String(integerRate(input.denominator));
  const reference = text(input.reference, "汇率依据", 160);
  if (from === to) fail("invalid_rate", "同币种直接以原值填写");
  return { date, from, to, numerator, denominator, reference };
}

function toMinor(value, rate) {
  const n = BigInt(rate.numerator) * BigInt(value);
  const d = BigInt(rate.denominator);
  const result = (absolute(n) + d / 2n) / d;
  return amount(Number(n >= 0n ? result : -result), { signed: true });
}

export function normalizeProjection(input) {
  return {
    date: businessDate(input.date), currency: currencyCode(input.currency),
    amountMinor: amount(input.amountMinor, { signed: true }),
    source: text(input.source, "账务依据", 160),
  };
}

export function reportCurrencyValues(input) {
  const target = currencyCode(input.currency);
  const lookup = new Map();
  for (const raw of listOf(input.fxRates ?? [], 25000)) {
    const rate = normalizeRate(raw);
    const key = `${rate.date}:${rate.from}:${rate.to}`;
    if (lookup.has(key)) fail("ambiguous_rate", "同一币种与日期只可选择一项汇率证据");
    lookup.set(key, rate);
  }
  const values = listOf(input.values, 25000).map((raw) => {
    const value = normalizeProjection(raw);
    const rate = value.currency === target ? null : lookup.get(`${value.date}:${value.currency}:${target}`);
    return { ...value, convertedMinor: value.currency === target ? value.amountMinor : rate ? toMinor(value.amountMinor, rate) : null, rate: rate ?? null };
  });
  const missing = values
    .filter((row) => row.convertedMinor === null)
    .map(({date,currency,source}) => ({ date, currency, convertedCurrency: target, source }));
  return {
    currency: target, values, missing, totalMinor: missing.length ? null : add(...values.map((row) => row.convertedMinor)),
    rounding: "half-away-from-zero-on-each-evidence-entry",
  };
}

function gcd(a, b) {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

export function timeWeighted(segments) {
  if (!Array.isArray(segments) || !segments.length || segments.length > 1000) {
    return { ratio: null, reason: "missing_segments" };
  }
  let numerator = 1n;
  let denominator = 1n;
  let last;
  for (const segment of segments) {
    const startDate = businessDate(segment.startDate);
    const endDate = businessDate(segment.endDate);
    if ((last && last !== startDate) || startDate > endDate) return { ratio: null, reason: "missing_or_overlapping_intervals" };
    const start = segment.startMinor;
    const end = segment.endMinor;
    if (start == null || end == null) return { ratio: null, reason: "missing_valuation" };
    amount(start);
    amount(end);
    if (start === 0) return { ratio: null, reason: "zero_opening_valuation" };
    numerator *= BigInt(end);
    denominator *= BigInt(start);
    const common = gcd(numerator, denominator);
    numerator /= common;
    denominator /= common;
    last = endDate;
  }
  const net = numerator - denominator;
  const scale = 10_000_000_000n;
  const count = (absolute(net) * scale + denominator / 2n) / denominator;
  const ratio = Number(net >= 0n ? count : -count) / Number(scale);
  return Number.isFinite(ratio) ? { ratio, numerator: net.toString(), denominator: denominator.toString() } : { ratio: null, reason: "rate_out_of_range" };
}

export function moneyWeighted({from, to, openingMinor, closingMinor, flows}) {
  const dayMs = (date) => Date.parse(`${businessDate(date)}T00:00:00Z`);
  const begin = dayMs(from);
  const end = dayMs(to);
  if (end <= begin) return { ratio: null, reason: "invalid_interval" };
  if (openingMinor == null || closingMinor == null || flows == null) return { ratio: null, reason: "missing_valuation_or_flows" };
  const durationDays = (end - begin) / DAY_MS;
  const values = new Map([[0, -amount(openingMinor)], [durationDays, amount(closingMinor)]]);
  for (const row of listOf(flows, 10000)) {
    const date = dayMs(row.date);
    if (date <= begin || date > end) return { ratio: null, reason: "undated_or_outside_flow" };
    const days = (date - begin) / DAY_MS;
    values.set(days, add(values.get(days) ?? 0, -amount(row.signedMinor, {signed: true})));
  }
  const ordered = [...values.entries()].filter(([, value]) => value !== 0).toSorted(([a],[b]) => a-b);
  let changes = 0;
  for (let i = 1; i < ordered.length; i += 1) {
    if (Math.sign(ordered[i][1]) !== Math.sign(ordered[i - 1][1])) changes += 1;
  }
  if (changes !== 1) return { ratio: null, reason: changes === 0 ? "no_root" : "unique_root_not_proven" };

  // Discounting with x = exp(y) turns dated cash flows into a polynomial in the positive variable x.
  // Exactly one coefficient sign change proves a single positive root, equivalent to one economically valid IRR.
  const nvp = (y) => {
    const largest = (y >= 0 ? ordered.at(-1)[0] : ordered[0][0]) * y;
    return ordered.reduce((total, [days, value]) => total + value * Math.exp(days * y - largest), 0);
  };
  let low = -64;
  let high = 64;
  const lowerSign = Math.sign(nvp(low));
  if (lowerSign === Math.sign(nvp(high))) return { ratio: null, reason: "rate_out_of_range" };
  for (let i = 0; i < 144; i += 1) {
    const middle = (low + high) / 2;
    if (Math.sign(nvp(middle)) === lowerSign) low = middle;
    else high = middle;
  }
  const ratio = Math.expm1(-(low + high) / 2 * durationDays);
  return Number.isFinite(ratio) ? { ratio, durationDays, method: "dated-cashflow-period-irr" } : { ratio: null, reason: "rate_out_of_range" };
}
