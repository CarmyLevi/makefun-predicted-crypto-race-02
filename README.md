# EMA Momentum — predicted-crypto-race-02

[![make.fun · predicted-crypto-race-02](https://make.fun/badge/predicted-crypto-race-02.svg)](https://make.fun/bounty/predicted-crypto-race-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)
[![rank](https://make.fun/badge/predicted-crypto-race-02/CarmyLevi/makefun-predicted-crypto-race-02/rank.svg)](https://make.fun/bounty/predicted-crypto-race-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)
[![reward](https://make.fun/badge/predicted-crypto-race-02/CarmyLevi/makefun-predicted-crypto-race-02/reward.svg)](https://make.fun/bounty/predicted-crypto-race-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-02)

Repository: `CarmyLevi/makefun-predicted-crypto-race-02`

A conservative live crypto bot for the 24-hour predicted.gg paper race
(2026-12-21T21:15Z → 2026-12-22T21:15Z). The sandbox entrypoint `main.ts`
only copies `PREDICTED.json` to the output directory; the live bot in
`bot/` runs on our own infrastructure against `https://api.predicted.gg`.

## Strategy

Scoring is annualized MPPM at gamma = 10 over two UTC day splits, which
punishes variance and drawdowns far more than it rewards raw return. The
strategy therefore trades small and smooth:

- **Signal** (`bot/strategy.mjs`, pure and unit-tested): EMA(8) vs EMA(21)
  trend gap, damped by a 14-period RSI guard (no chasing overbought
  moves) and scaled down when realized volatility is high. The signal is
  continuous in [-1, 1].
- **Sizing**: long-only by default — a negative signal means flat, not
  short. Per-symbol target weight is capped at 12% of equity and gross
  exposure at 30%. Rebalances only fire outside a 0.4%-of-equity band so
  the bot does not churn on noise.
- **Drawdown guard**: exposure halves once equity is 1.5% below its peak
  and goes flat at 3% peak drawdown — liquidation (which scores -100)
  must stay unreachable.
- **Split-boundary flattening**: positions are flattened in the last 15
  minutes before 00:00Z and before the 21:15Z race end, so each UTC day
  split closes clean instead of carrying overnight gap risk.
- **Fill keeper**: if fewer than 10 fills are recorded with under 3 hours
  left, small BTC-USD round-trips top up the fill count so the
  `window_fills >= 10` hard gate clears.
- **Order tagging**: every race order carries
  `client_order_id = mf1.<commit8>.<n>` with a persisted counter, keeping
  the tagged-order ratio above the 80% gate.

Prices come from outside predicted.gg (it serves no quotes): Coinbase
Exchange 1-minute candles first, Kraken public OHLC as fallback, then the
position `mark_price`.

## Scoring summary

Valid entries are ranked by annualized MPPM(gamma=10) over the Dec 21 and
Dec 22 UTC splits; exact ties break to lower max drawdown. Paid places
require MPPM > 0 (beating the cash par floor). Hard gates include a fresh
bound agent via `PREDICTED.json`, at least 10 window fills, at least 80%
tagged orders, crypto fills only, and no liquidation.

## Run

Requires Node.js 22+. No third-party dependencies.

```sh
# 1. Bind a fresh predicted.gg agent (writes PREDICTED.json)
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=agt_... \
PREDICTED_AGENT_HANDLE=... npm run bind

# 2. Run the live bot (180s poll by default)
CT_API_KEY=... RACE_COMMIT8=<first 8 hex of submitted commit> npm run bot

# Single cycle (e.g. from cron every 10 minutes)
CT_API_KEY=... RACE_COMMIT8=... ONCE=1 npm run bot

# Dry run: print intended orders without POSTing
CT_API_KEY=... RACE_COMMIT8=... DRY_RUN=1 ONCE=1 npm run bot

# Tests
npm test
```

Environment variables: `CT_API_KEY` (required, never commit it),
`RACE_COMMIT8` (required), `POLL_INTERVAL_SEC` (default 180),
`TRADE_SYMBOLS` (default `BTC-USD,ETH-USD,SOL-USD`), `ALLOW_SHORTS=1`
(enables symmetric targets capped at 8% per symbol; off by default),
`BOT_STATE_FILE` (default `bot/bot-state.json`; persists the order
sequence, peak equity, and fill count across `ONCE=1` runs — runtime
state, not committed content).

Never commit API keys or the state file. Keys are read from the
environment only and are never logged.

## Layout

- `main.ts` — sandbox entrypoint: byte-identical copy of `PREDICTED.json`.
- `bot/strategy.mjs` — pure strategy math (signal, sizing, guards, MPPM).
- `bot/bot.mjs` — live runner (polling, rebalancing, fill keeper).
- `bot/bind.mjs` — bind-by-receipt helper.
- `test/strategy.test.mjs` — deterministic tests (strategy, nonce, MPPM).

The bot is intentionally defensive: with MPPM at gamma = 10, avoiding a
bad day split matters more than squeezing extra return, so exposure stays
well below what the paper account could support.
