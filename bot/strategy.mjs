// Pure strategy math for the predicted crypto race. No I/O here.
// Trend (EMA 8/21) + RSI(14) guard + realized-vol scaling, sized for
// MPPM(gamma=10): small, smooth, long-only exposure with drawdown guards.

export const PER_SYMBOL_CAP = 0.12;
export const GROSS_CAP = 0.30;
export const SHORT_SYMBOL_CAP = 0.08;
export const RACE_END_MS = Date.parse("2026-12-22T21:15:00Z");

export function emaSeries(values, period) {
  if (!Array.isArray(values) || values.length === 0 || period < 1) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

export function lastEma(values, period) {
  const s = emaSeries(values, period);
  return s.length ? s[s.length - 1] : NaN;
}

export function rsi(values, period = 14) {
  if (!Array.isArray(values) || values.length <= period) return 50;
  let gain = 0, loss = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  const rs = (gain / period) / (loss / period);
  return 100 - 100 / (1 + rs);
}

export function realizedVol(values, lookback = 60) {
  if (!Array.isArray(values) || values.length < 3) return 0;
  const tail = values.slice(-(lookback + 1));
  const rets = [];
  for (let i = 1; i < tail.length; i++) {
    if (tail[i - 1] > 0 && tail[i] > 0) rets.push(Math.log(tail[i] / tail[i - 1]));
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varr = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.sqrt(varr);
}

// Continuous signal in [-1, 1]. EMA gap normalised by price, RSI guard
// damps buys when overbought, vol scaling shrinks noisy names.
export function signalFor(closes) {
  if (!Array.isArray(closes) || closes.length < 22) return 0;
  const price = closes[closes.length - 1];
  if (!(price > 0)) return 0;
  const fast = lastEma(closes, 8);
  const slow = lastEma(closes, 21);
  const gap = (fast - slow) / price; // ~0.001 per 0.1% trend separation
  let s = Math.tanh(gap * 250);
  const r = rsi(closes, 14);
  // Damp (never fully zero) entries into stretched RSI extremes.
  if (s > 0 && r > 70) s *= Math.max(0.25, 1 - (r - 70) / 40);
  if (s < 0 && r < 30) s *= Math.max(0.25, 1 - (30 - r) / 40);
  const vol = realizedVol(closes, 60);
  const volScale = vol > 0 ? Math.min(1, 0.0025 / vol) : 1;
  return Math.max(-1, Math.min(1, s * volScale));
}

export function drawdownScale(peakEquity, equity) {
  if (!(peakEquity > 0) || !(equity >= 0)) return 1;
  const dd = Math.max(0, (peakEquity - equity) / peakEquity);
  if (dd >= 0.03) return 0;
  if (dd >= 0.015) return 0.5;
  return 1;
}

export function shouldFlatten(nowMs) {
  const d = new Date(nowMs);
  const minsToMidnight = (24 * 60) - (d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60);
  if (minsToMidnight <= 15 && minsToMidnight > 0) return true;
  const minsToEnd = (RACE_END_MS - nowMs) / 60000;
  return minsToEnd <= 15 && minsToEnd > -60;
}

// Rebalance decision for one symbol: trade only outside the band so the
// bot does not churn fills on noise. Returns signed USD delta (0 = hold).
export function rebalanceDeltaUsd(targetWeight, equity, currentQty, price, bandFrac = 0.004) {
  if (!(equity > 0) || !(price > 0)) return 0;
  const delta = targetWeight * equity - currentQty * price;
  return Math.abs(delta) < bandFrac * equity ? 0 : delta;
}

// targets: Map symbol -> weight (fraction of equity, signed if shorts allowed)
export function targetWeights(closesBySymbol, opts = {}) {
  const allowShorts = opts.allowShorts === true;
  const scale = typeof opts.scale === "number" ? opts.scale : 1;
  const out = new Map();
  for (const [sym, closes] of Object.entries(closesBySymbol)) {
    const sig = signalFor(closes);
    let w;
    if (sig >= 0) w = sig * PER_SYMBOL_CAP;
    else w = allowShorts ? sig * SHORT_SYMBOL_CAP : 0;
    out.set(sym, w * scale);
  }
  let gross = 0;
  for (const w of out.values()) gross += Math.abs(w);
  if (gross > GROSS_CAP) {
    const f = GROSS_CAP / gross;
    for (const [k, w] of out) out.set(k, w * f);
  }
  return out;
}

export function mppmGamma10(dailyReturns, gamma = 10) {
  const rs = (dailyReturns ?? []).filter((r) => Number.isFinite(r));
  if (rs.length === 0) return 0;
  let sum = 0;
  for (const r of rs) {
    if (1 + r <= 0) return -100;
    sum += Math.pow(1 + r, 1 - gamma);
  }
  return (365 / (1 - gamma)) * Math.log(sum / rs.length) + 0; // +0 normalises -0
}
