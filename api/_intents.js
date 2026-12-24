// NEAR Intents 1Click: SOL on Solana in, native BTC out at the miner's Bitcoin address.
// A quote returns a one-time Solana deposit address; the keeper sends the SOL there and 1Click delivers the BTC.
// No API key is needed; ONECLICK_JWT is used if set.
const clean = v => String(v ?? '').trim();
export const SOL_ASSET = 'nep141:sol.omft.near', BTC_ASSET = 'nep141:btc.omft.near';
const base = env => clean(env.ONECLICK_BASE) || 'https://1click.chaindefuser.com';
const headers = env => ({ 'content-type': 'application/json', ...(clean(env.ONECLICK_JWT) ? { authorization: `Bearer ${clean(env.ONECLICK_JWT)}` } : {}) });

async function call(env, path, init = {}) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 20000);
  try {
    const r = await fetch(base(env) + path, { ...init, headers: headers(env), signal: c.signal });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    if (!r.ok) throw new Error(`1Click ${path.split('?')[0]} ${r.status}: ${(j && j.message) || text.slice(0, 160)}`);
    return j;
  } finally { clearTimeout(t); }
}
// lamports of SOL to sats at `to`. dry: true prices it without making a deposit address.
export async function quote({ lamports, to, refundTo, dry = false, slippageBps = 100, env = process.env }) {
  const j = await call(env, '/v0/quote', { method: 'POST', body: JSON.stringify({
    dry, swapType: 'EXACT_INPUT', slippageTolerance: slippageBps, originAsset: SOL_ASSET, depositType: 'ORIGIN_CHAIN',
    destinationAsset: BTC_ASSET, amount: String(lamports), refundTo, refundType: 'ORIGIN_CHAIN', recipient: to,
    recipientType: 'DESTINATION_CHAIN', deadline: new Date(Date.now() + 3600e3).toISOString(), quoteWaitingTimeMs: 3000,
  }) });
  const q = j && j.quote;
  if (!q || !q.amountOut || (!dry && !q.depositAddress)) throw new Error('1Click quote had no ' + (q ? 'deposit address' : 'quote'));
  return { dep: q.depositAddress || null, sats: q.amountOut, minSats: q.minAmountOut, usdIn: Number(q.amountInUsd), usdOut: Number(q.amountOutUsd), seconds: q.timeEstimate, deadline: q.deadline };
}
// tell 1Click about the deposit so it does not have to find it (optional, speeds things up)
export const submit = (txHash, depositAddress, env = process.env) =>
  call(env, '/v0/deposit/submit', { method: 'POST', body: JSON.stringify({ txHash, depositAddress }) });
// PENDING_DEPOSIT · KNOWN_DEPOSIT_TX · PROCESSING · SUCCESS · INCOMPLETE_DEPOSIT · REFUNDED · FAILED
export async function status(depositAddress, env = process.env) {
  const j = await call(env, `/v0/status?depositAddress=${encodeURIComponent(depositAddress)}`);
  const d = (j && j.swapDetails) || {};
  return {
    status: j && j.status, sats: d.amountOut || null,
    btcTxs: (d.destinationChainTxHashes || []).map(x => x.hash || x).filter(Boolean),
    solTxs: (d.originChainTxHashes || []).map(x => x.hash || x).filter(Boolean),
    refunded: d.refundedAmount || null, reason: d.refundReason || null,
  };
}
