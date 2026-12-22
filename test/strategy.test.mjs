import assert from "node:assert/strict";
import { emaSeries, rsi, realizedVol, signalFor, drawdownScale, shouldFlatten, targetWeights, mppmGamma10, rebalanceDeltaUsd, RACE_END_MS } from "../bot/strategy.mjs";
import { computeBindNonce, base32Lower } from "../bot/bind.mjs";

let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`ok ${name}`); }

const up = Array.from({ length: 60 }, (_, i) => 100 + i * 0.5);
const down = Array.from({ length: 60 }, (_, i) => 160 - i * 0.5);
const flat = Array(60).fill(100);

check("ema monotone on uptrend", () => {
  const e = emaSeries(up, 8);
  assert.equal(e.length, 60);
  assert.ok(e[59] > e[30] && e[30] > e[5]);
});
check("rsi extremes", () => { assert.equal(rsi(up), 100); assert.equal(rsi(down), 0); assert.equal(rsi(flat), 50); });
check("vol flat is zero, up positive", () => { assert.equal(realizedVol(flat), 0); assert.ok(realizedVol(up) > 0); });
check("signal signs", () => { assert.ok(signalFor(up) > 0); assert.ok(signalFor(down) < 0); assert.equal(signalFor(flat), 0); assert.equal(signalFor([1, 2]), 0); });
check("drawdown guard thresholds", () => {
  assert.equal(drawdownScale(100, 99), 1);
  assert.equal(drawdownScale(100, 98.4), 0.5);
  assert.equal(drawdownScale(100, 96.9), 0);
});
check("flatten windows", () => {
  assert.equal(shouldFlatten(Date.parse("2026-12-22T23:50:00Z")), true);
  assert.equal(shouldFlatten(Date.parse("2026-12-22T12:00:00Z")), false);
  assert.equal(shouldFlatten(RACE_END_MS - 10 * 60000), true);
});
check("long-only targets and caps", () => {
  const t = targetWeights({ "BTC-USD": up, "ETH-USD": down, "SOL-USD": up });
  assert.ok(t.get("BTC-USD") > 0);
  assert.equal(t.get("ETH-USD"), 0);
  let gross = 0; for (const w of t.values()) { assert.ok(Math.abs(w) <= 0.120001); gross += Math.abs(w); }
  assert.ok(gross <= 0.300001);
});
check("shorts capped at 8%", () => {
  const t = targetWeights({ "ETH-USD": down }, { allowShorts: true });
  assert.ok(t.get("ETH-USD") < 0 && t.get("ETH-USD") >= -0.080001);
});
check("mppm estimator", () => {
  assert.equal(mppmGamma10([0, 0]), 0);
  assert.ok(mppmGamma10([0.01, 0.01]) > 0);
  assert.ok(mppmGamma10([-0.01, 0.02]) < mppmGamma10([0.005, 0.005]));
  assert.equal(mppmGamma10([-1]), -100);
});
check("bind nonce shape and determinism", () => {
  const n = computeBindNonce("predicted-crypto-race-02", "acct_123", "agt_456");
  assert.match(n, /^mf1:[a-z2-7]{40}$/);
  assert.equal(n, computeBindNonce("predicted-crypto-race-02", "acct_123", "agt_456"));
  assert.notEqual(n, computeBindNonce("predicted-crypto-race-02", "acct_999", "agt_456"));
  assert.equal(base32Lower(Buffer.from([0])), "aa");
});

check("rebalance band holds small deltas", () => {
  assert.equal(rebalanceDeltaUsd(0.05, 10000, 4.9, 100), 0); // $10 delta < $40 band
  assert.ok(rebalanceDeltaUsd(0.10, 10000, 0, 100) > 0);
  assert.ok(rebalanceDeltaUsd(0, 10000, 5, 100) < 0);
  assert.equal(rebalanceDeltaUsd(0.1, 0, 0, 100), 0);
});

console.log(`PASS ${passed}`);
