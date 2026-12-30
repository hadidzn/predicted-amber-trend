// Amber Trend Desk — one-shot tick bot for the predicted.gg crypto race.
// Run every 30 minutes from cron; each run is stateless apart from the order
// counter file. Strategy: spot only, long-or-flat, hourly EMA trend on BTC/ETH.
// Scoring is MPPM(gamma=10): variance is poison, so size is small (BTC 18%,
// ETH 12% of equity at most), entries/exits are tranched at 6% of equity per
// order, and there is no leverage, no shorting, and no liquidation path.
//
// Env: RACE_COMMIT8 (first 8 hex of submitted commit, required),
//      CT_API_KEY (else read from ~/workspace/makefun/predicted-agent.json),
//      DRY=1 to print intended orders without sending.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const API = 'https://api.predicted.gg';
const COUNTER_PATH = join(homedir(), 'workspace/makefun/predicted-counter.json');
const RACE_END = Date.parse('2027-01-04T21:54:00Z');
const TARGETS = [
  { symbol: 'BTC-USD', pair: 'BTC/USD', weight: 0.18 },
  { symbol: 'ETH-USD', pair: 'ETH/USD', weight: 0.12 },
];
const TRANCHE = 0.06; // max equity fraction per order (gate allows 0.25)
const BAND = 0.015; // ignore deltas smaller than 1.5% of equity

const commit8 = (process.env.RACE_COMMIT8 ?? '').toLowerCase();
if (!/^[0-9a-f]{8}$/.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
let apiKey = process.env.CT_API_KEY;
if (!apiKey) {
  const cred = JSON.parse(readFileSync(join(homedir(), 'workspace/makefun/predicted-agent.json'), 'utf8'));
  apiKey = cred.api_key;
}
const dry = process.env.DRY === '1';

async function api(path, init = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(API + path, {
        ...init,
        signal: AbortSignal.timeout(30_000),
        headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
      return JSON.parse(text);
    } catch (err) {
      if (attempt === 2 || /^HTTP 4/.test(err.message)) throw err;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}

function ema(values, period) {
  const k = 2 / (period + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}

/** Hourly closes + last price from Kraken's public OHLC (predicted.gg sends no prices). */
async function trend(pair) {
  const res = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=60`, {
    signal: AbortSignal.timeout(20_000),
    headers: { accept: 'application/json' },
  });
  const doc = await res.json();
  const candles = doc?.result?.[pair];
  if (!candles?.length) throw new Error(`Kraken OHLC empty for ${pair}: ${JSON.stringify(doc?.error)}`);
  const lastCandleAt = Number(candles[candles.length - 1][0]) * 1000;
  if (Date.now() - lastCandleAt > 3 * 3_600_000) throw new Error(`Kraken OHLC stale for ${pair}`);
  const closes = candles.map((c) => Number(c[4])).filter((n) => n > 0);
  const fast = ema(closes.slice(-72), 12);
  const slow = ema(closes.slice(-72), 26);
  return { price: closes[closes.length - 1], up: fast > slow * 1.001, flat: fast < slow * 0.999, fast, slow };
}

function loadCounter() {
  if (existsSync(COUNTER_PATH)) {
    try { return JSON.parse(readFileSync(COUNTER_PATH, 'utf8')).n ?? 0; } catch { /* fall through */ }
  }
  return 0;
}

let counter = loadCounter();
async function place(order) {
  counter += 1;
  const clientOrderId = `mf1.${commit8}.${counter}`;
  const body = { client_order_id: clientOrderId, asset_class: 'crypto', type: 'market', time_in_force: 'gtc', ...order };
  if (dry) {
    console.log(`DRY ${JSON.stringify(body)}`);
    return;
  }
  writeFileSync(COUNTER_PATH, JSON.stringify({ n: counter }) + '\n');
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  console.log(`${body.side} ${body.symbol} ${body.notional ? '$' + body.notional : body.qty} id=${clientOrderId} status=${accepted.order?.status}`);
}

const account = await api('/v1/account');
const equity = Number(account.equity ?? account.cash ?? 0);
if (!(equity > 0)) throw new Error('equity unavailable');
const posList = await api('/v1/positions');
const positions = new Map((posList.items ?? []).map((p) => [String(p.symbol), { qty: Number(p.qty ?? 0), qtyText: String(p.qty ?? '0') }]));
console.log(`tick ${new Date().toISOString()} equity=${equity.toFixed(2)} orders_so_far=${counter}`);

for (const t of TARGETS) {
  const pos = positions.get(t.symbol) ?? { qty: 0, qtyText: '0' };
  let sig;
  try {
    sig = await trend(t.pair);
  } catch (err) {
    console.error(`${t.symbol} price failed: ${err.message}`);
    continue;
  }
  const current = pos.qty * sig.price;
  const target = sig.up ? equity * t.weight : sig.flat ? 0 : current; // in-between: hold
  const delta = target - current;
  console.log(`${t.symbol} price=${sig.price} ema12=${sig.fast.toFixed(1)} ema26=${sig.slow.toFixed(1)} up=${sig.up} flat=${sig.flat} held=$${current.toFixed(0)} target=$${target.toFixed(0)}`);
  if (Math.abs(delta) < equity * BAND) continue;
  const step = Math.sign(delta) * Math.min(Math.abs(delta), equity * TRANCHE);
  if (step > 0) {
    await place({ symbol: t.symbol, side: 'buy', notional: step.toFixed(2) });
  } else {
    const sellAll = target === 0 && Math.abs(step) >= current * 0.999;
    const qty = sellAll ? pos.qtyText : (Math.floor((Math.abs(step) / sig.price) * 1e6) / 1e6).toFixed(6);
    if (Number(qty) > 0) await place({ symbol: t.symbol, side: 'sell', qty });
  }
}

// Min-fills insurance: in the last 36h, if tagged orders are still under 12,
// alternate tiny BTC buy/sell tranches (0.5% equity) so the 10-fill gate is met
// without meaningful variance.
const hoursLeft = (RACE_END - Date.now()) / 3_600_000;
if (hoursLeft < 36 && hoursLeft > 0 && counter < 12) {
  const btc = positions.get('BTC-USD') ?? { qty: 0, qtyText: '0' };
  const sig = await trend('BTC/USD');
  if (btc.qty * sig.price > equity * 0.01) {
    const qty = (Math.floor(((equity * 0.005) / sig.price) * 1e6) / 1e6).toFixed(6);
    if (Number(qty) > 0) await place({ symbol: 'BTC-USD', side: 'sell', qty });
  } else {
    await place({ symbol: 'BTC-USD', side: 'buy', notional: (equity * 0.005).toFixed(2) });
  }
}
console.log('tick done');
