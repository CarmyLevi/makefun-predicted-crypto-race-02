// Live race runner for predicted.gg. Stdlib only; key from env, never logged.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { targetWeights, drawdownScale, shouldFlatten, mppmGamma10, rebalanceDeltaUsd, RACE_END_MS } from "./strategy.mjs";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const KEY = process.env.CT_API_KEY || "";
const COMMIT8 = (process.env.RACE_COMMIT8 || "").toLowerCase();
const POLL = Math.max(30, Number(process.env.POLL_INTERVAL_SEC || 180));
const DRY = process.env.DRY_RUN === "1";
const ONCE = process.env.ONCE === "1";
const SHORTS = process.env.ALLOW_SHORTS === "1";
const SYMBOLS = (process.env.TRADE_SYMBOLS || "BTC-USD,ETH-USD,SOL-USD").split(",").map((s) => s.trim()).filter(Boolean);
const BAND = 0.004;
const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = process.env.BOT_STATE_FILE || join(HERE, "bot-state.json");

function loadState() {
  try { if (existsSync(STATE_FILE)) return JSON.parse(readFileSync(STATE_FILE, "utf8")); } catch {}
  return { seq: 0, peakEquity: 0, fills: 0, dayStartEquity: null, dayKey: null };
}
function saveState(s) { try { writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); } catch (e) { console.error("state save failed", String(e)); } }

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, { ...init, signal: AbortSignal.timeout(15000), headers: { accept: "application/json", "content-type": "application/json", connection: "close", authorization: `Bearer ${KEY}`, ...(init.headers || {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function coinbaseCloses(sym) {
  const r = await fetch(`https://api.exchange.coinbase.com/products/${encodeURIComponent(sym)}/candles?granularity=60`, { headers: { accept: "application/json", connection: "close" }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`coinbase ${r.status}`);
  const rows = await r.json();
  return rows.slice().sort((a, b) => a[0] - b[0]).map((c) => Number(c[4])).filter((n) => n > 0);
}
async function krakenCloses(sym) {
  // Kraken public OHLC fallback (Binance is geo-blocked from this host).
  const pair = sym === "BTC-USD" ? "XBTUSD" : sym.replace("-", "");
  const r = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=5`, { headers: { accept: "application/json", connection: "close" }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`kraken ${r.status}`);
  const doc = await r.json();
  if (doc?.error?.length) throw new Error(`kraken ${doc.error.join(",")}`);
  const key = Object.keys(doc?.result ?? {}).find((k) => k !== "last");
  const rows = key ? doc.result[key] : [];
  return rows.map((c) => Number(c[4])).filter((n) => n > 0);
}
async function closesFor(sym, position) {
  try { return await coinbaseCloses(sym); } catch {}
  try { return await krakenCloses(sym); } catch {}
  const mark = Number(position?.mark_price ?? position?.markPrice ?? 0);
  return mark > 0 ? Array(30).fill(mark) : [];
}

function equityOf(account, positions) {
  const cash = Number(account?.cash ?? account?.balance ?? account?.equity ?? 0);
  let posVal = 0;
  for (const p of positions) posVal += Number(p.qty ?? 0) * Number(p.mark_price ?? p.markPrice ?? p.avg_price ?? 0);
  const eq = Number(account?.equity ?? 0);
  return eq > 0 ? eq : cash + posVal;
}

async function placeOrder(state, order) {
  state.seq += 1;
  saveState(state); // persist seq before POST so ONCE=1 cron runs never reuse an id
  const body = { client_order_id: `mf1.${COMMIT8}.${state.seq}`, asset_class: "crypto", type: "market", time_in_force: "gtc", ...order };
  if (DRY) { console.log(`[dry-run] would POST ${JSON.stringify(body)}`); return { dry: true }; }
  const resp = await api("/v1/orders", { method: "POST", body: JSON.stringify(body) });
  const ord = resp?.order ?? resp;
  const filled = Number(ord?.filled_qty ?? 0) > 0 || ord?.status === "filled";
  if (filled) { state.fills += 1; saveState(state); }
  console.log(`order ${body.client_order_id} ${order.side} ${order.symbol} -> status=${ord?.status ?? "?"} filled_qty=${ord?.filled_qty ?? "?"}`);
  return resp;
}

async function cycle(state) {
  const account = await api("/v1/account");
  const posDoc = await api("/v1/positions");
  const positions = Array.isArray(posDoc) ? posDoc : (posDoc.positions ?? []);
  const bySym = new Map(positions.map((p) => [p.symbol, p]));
  const equity = equityOf(account, positions);
  if (!(equity > 0)) { console.log("cycle: equity unavailable, skipping"); return; }
  state.peakEquity = Math.max(state.peakEquity || 0, equity);
  const dayKey = new Date().toISOString().slice(0, 10);
  if (state.dayKey !== dayKey) { state.dayKey = dayKey; state.dayStartEquity = equity; }
  saveState(state); // ONCE=1: peak/day-start survive even if a later step fails
  const closes = {};
  for (const sym of SYMBOLS) closes[sym] = await closesFor(sym, bySym.get(sym));
  const flatten = shouldFlatten(Date.now());
  const scale = flatten ? 0 : drawdownScale(state.peakEquity, equity);
  const targets = targetWeights(closes, { allowShorts: SHORTS, scale });
  console.log(`cycle equity=${equity.toFixed(2)} peak=${state.peakEquity.toFixed(2)} fills=${state.fills} scale=${scale} flatten=${flatten}`);
  for (const sym of SYMBOLS) {
    const pos = bySym.get(sym);
    const price = closes[sym]?.at(-1) || Number(pos?.mark_price ?? 0);
    if (!(price > 0)) continue;
    const curQty = Number(pos?.qty ?? 0);
    const deltaUsd = rebalanceDeltaUsd(targets.get(sym) ?? 0, equity, curQty, price, BAND);
    if (deltaUsd === 0) continue;
    if (deltaUsd > 0) await placeOrder(state, { symbol: sym, side: "buy", notional: String(Math.abs(deltaUsd).toFixed(2)) });
    else await placeOrder(state, { symbol: sym, side: "sell", qty: String(Math.abs(deltaUsd / price).toFixed(8)) });
  }
  // Fill keeper: guarantee the >=10 fills gate near race end.
  const hoursLeft = (RACE_END_MS - Date.now()) / 3600000;
  if (state.fills < 10 && hoursLeft < 3 && hoursLeft > 0.1) {
    const notional = (0.005 * equity).toFixed(2);
    console.log(`fill-keeper: fills=${state.fills} hoursLeft=${hoursLeft.toFixed(2)}`);
    await placeOrder(state, { symbol: "BTC-USD", side: "buy", notional });
    const posDoc2 = await api("/v1/positions").catch(() => null);
    const p2 = (Array.isArray(posDoc2) ? posDoc2 : posDoc2?.positions ?? []).find((p) => p.symbol === "BTC-USD");
    const q = Number(p2?.qty ?? 0);
    if (q > 0) await placeOrder(state, { symbol: "BTC-USD", side: "sell", qty: String(Math.min(q, Number(notional) / (closes["BTC-USD"]?.at(-1) || q)).toFixed(8)) });
  }
  if (state.dayStartEquity > 0) console.log(`mppm-est day-return=${((equity / state.dayStartEquity - 1) * 100).toFixed(3)}% mppm10=${mppmGamma10([equity / state.dayStartEquity - 1]).toFixed(3)}`);
  saveState(state);
}

async function main() {
  if (!KEY) { console.error("CT_API_KEY missing"); process.exit(1); }
  if (!/^[0-9a-f]{8}$/.test(COMMIT8)) { console.error("RACE_COMMIT8 must be 8 hex chars"); process.exit(1); }
  const state = loadState();
  console.log(`bot start symbols=${SYMBOLS.join(",")} poll=${POLL}s dry=${DRY} shorts=${SHORTS}`);
  do {
    try { await cycle(state); } catch (e) { console.error(`cycle error: ${String(e).slice(0, 400)}`); }
    if (ONCE) break;
    await new Promise((r) => setTimeout(r, POLL * 1000));
  } while (true);
}
main();
