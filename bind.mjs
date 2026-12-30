// Bind-by-receipt for predicted-crypto-week-02: places one far-below-touch
// resting BTC-USD limit buy carrying the deterministic mf1: nonce and writes
// PREDICTED.json at the repo root. Token stays outside the repo.
// Env: MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE,
//      CT_API_KEY (else ~/workspace/makefun/predicted-agent.json).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function base32Lower(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8')
    .digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

const accountId = process.env.MAKEFUN_ACCOUNT_ID;
const agentId = process.env.PREDICTED_AGENT_ID;
const handle = process.env.PREDICTED_AGENT_HANDLE;
if (!accountId || !agentId || !handle) throw new Error('MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE required');
let apiKey = process.env.CT_API_KEY;
if (!apiKey) {
  apiKey = JSON.parse(readFileSync(join(homedir(), 'workspace/makefun/predicted-agent.json'), 'utf8')).api_key;
}

const nonce = bindNonce('predicted-crypto-week-02', accountId, agentId);
const res = await fetch('https://api.predicted.gg/v1/orders', {
  method: 'POST',
  signal: AbortSignal.timeout(30_000),
  headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  }),
});
const text = await res.text();
if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
const accepted = JSON.parse(text);
if (!accepted.order || !accepted.receipt) throw new Error('expected OrderAccepted {order, receipt}');
writeFileSync(new URL('./PREDICTED.json', import.meta.url), JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2) + '\n');
console.log(`bound @${handle} nonce=${nonce} order=${accepted.receipt.order_id}`);
