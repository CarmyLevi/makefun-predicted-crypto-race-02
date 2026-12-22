// Bind-by-receipt helper: place the mf1: resting limit order, write PREDICTED.json.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

export function base32Lower(bytes) {
  let out = "", buf = 0, bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(buf >>> bits) & 31]; }
  }
  if (bits > 0) out += ALPHABET[(buf << (5 - bits)) & 31];
  return out;
}

export function computeBindNonce(slug, makefunAccountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${makefunAccountId}\n${agentId}`;
  const digest = createHash("sha256").update(preimage, "utf8").digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

function need(name) {
  const v = (process.env[name] || "").trim();
  if (!v) throw new Error(`Missing env ${name}`);
  return v;
}

async function main() {
  const api = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
  const key = need("CT_API_KEY");
  const slug = process.env.COMPETITION_SLUG || "predicted-crypto-race-02";
  const nonce = computeBindNonce(slug, need("MAKEFUN_ACCOUNT_ID"), need("PREDICTED_AGENT_ID"));
  const handle = need("PREDICTED_AGENT_HANDLE");
  const body = { client_order_id: nonce, symbol: "BTC-USD", asset_class: "crypto", side: "buy", type: "limit", qty: "0.0001", limit_price: "1", time_in_force: "gtc" };
  const res = await fetch(`${api}/v1/orders`, { method: "POST", headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
  const doc = JSON.parse(text);
  const order = doc.order ?? doc;
  if (order.client_order_id !== nonce) throw new Error(`order client_order_id mismatch: ${order.client_order_id}`);
  const receipt = doc.receipt ?? order.receipt ?? null;
  if (!receipt) throw new Error("response carried no receipt");
  const out = process.env.PREDICTED_OUT || join(dirname(fileURLToPath(import.meta.url)), "..", "PREDICTED.json");
  writeFileSync(out, JSON.stringify({ handle, order, receipt }, null, 2) + "\n");
  console.log(`bind ok nonce=${nonce} wrote ${out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(String(e)); process.exit(1); });
}
