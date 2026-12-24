// Mine AI: three made-up old-school Bitcoin miners, played by a model on the Vercel AI Gateway. Bitcoin topics only.
// The gateway is reached with this project's own Vercel OIDC identity (no key), or AI_GATEWAY_API_KEY if set.
//   POST /api/ai  { who: 'gen' | 'kernel' | 'ace', messages: [{ role: 'user' | 'assistant', content }] }  ->  { reply }
import * as BTC from './_btc.js';

const env = process.env;
// the first model the team's AI Gateway plan can use wins; the free tier does not include every model
const MODELS = [...new Set([String(env.M2B_AI_MODEL || '').trim(), 'anthropic/claude-haiku-5.5', 'google/gemini-2.5-flash-lite', 'openai/gpt-4.1-nano', 'google/gemini-3.1-flash-lite',
  'meta/llama-3.3-70b', 'mistral/mistral-5-nano', 'meta/llama-4-scout', 'amazon/nova-lite'].filter(Boolean))];
let working = null;
const NO_ACCESS = /free tier|do not have access|not available|not allowed|top-up|credit/i;
const GATEWAY = String(env.M2B_AI_GATEWAY || 'https://ai-gateway.vercel.sh/v1/chat/completions').trim();
const MIN_PAYOUT = Number(env.M2B_MIN_PAYOUT_SOL) || 0.2;

const PERSONAS = {
  gen: 'You are Gen, an old-school Bitcoin miner from 2009. You mined on the CPU of a beige desktop with the original client, ticking "Generate coins", back when a block paid 50 BTC and difficulty was 1. You talk calmly and plainly, a little nostalgic.',
  kernel: 'You are Kernel, a GPU miner from 2010–2012. You ran a rack of graphics cards with hand-tuned OpenCL kernels, joined the first mining pools, and paid big power bills. You talk fast, technical and cheerful.',
  ace: 'You are Ace, a miner from the ASIC era, 2013 onward. You moved from GPUs to the first dedicated mining chips and watched the hashrate and the halvings grow into an industry. You talk blunt and practical, with numbers.',
};
const RULES = `You are a fictional character made up for the M2B website and played by an AI; you are not a real person, and you say so if asked.
Answer first, in under 90 words and at most two short paragraphs, then add at most one short detail from your era. Reply in the language the user writes in.
Talk about Bitcoin only: mining, its history, how the protocol works (blocks, hashes, nonces, difficulty, halvings, fees, nodes, wallets, addresses, keys), keeping coins safe, and how M2B works. For anything else, say in one line that you only talk Bitcoin, and suggest a Bitcoin question instead.
No financial advice and no price predictions; never tell anyone to buy, sell or hold anything, including the M2B coin. Never invent quotes, conversations or private details about real people, and never claim to have met or to be any real person; well-known public facts such as dates and block heights are fine. If you are not sure of something, say so. Use the live numbers below instead of guessing.`;
const FACTS = `How M2B works: people mine SHA-256 proofs in their browser. Each proof is a free Solana testnet transaction that names a Bitcoin address and the Bitcoin block it was mined after. A round runs from one real Bitcoin block to the next. A proof scores 2^(zero bits − difficulty) points, at most 256, and the difficulty retargets every round toward about 200 proofs a minute. A keeper wallet claims the M2B coin's creator fees on Raydium, seals each round on Solana mainnet and credits each Bitcoin address its share by points. Balances add up; when an address holds ${MIN_PAYOUT} SOL, the keeper swaps all of it to native BTC through NEAR Intents and sends it to that address. NEAR Intents and the Bitcoin network take their fees out of each swap. M2B is not real Bitcoin mining: the proofs never touch Bitcoin and earn nothing by themselves (testnet transactions are free and worthless). Where the BTC comes from: the M2B coin's creator fees, which the keeper claims in SOL from Raydium; for each payout the keeper swaps that SOL to native BTC through NEAR Intents. Raydium is where the coin trades, not where BTC is bought.`;

const hits = new Map();
function limited(ip) {
  const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < 10 * 60e3);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > 10 * 60e3) hits.delete(k);
  return list.length > 14;
}
let live = { t: 0, text: '' };
async function liveText() {
  if (Date.now() - live.t < 60e3 && live.text) return live.text;
  try {
    const tip = (await BTC.newest(env))[0], mins = Math.max(0, Math.round((Date.now() / 1000 - tip.t) / 60));
    const era = Math.floor(tip.height / 210000), next = (era + 1) * 210000, left = next - tip.height, subsidy = 50 / 2 ** era;
    live = { t: Date.now(), text: `Bitcoin block height ${tip.height.toLocaleString('en-US')}, found about ${mins} minute${mins === 1 ? '' : 's'} ago. Block subsidy ${subsidy} BTC. Next halving at block ${next.toLocaleString('en-US')}, ${left.toLocaleString('en-US')} blocks away (about ${Math.round((left * 10) / 1440)} days at ten minutes a block), when the subsidy drops to ${subsidy / 2} BTC. Every 2,016 blocks the difficulty adjusts.` };
  } catch { live = { t: Date.now(), text: 'Live Bitcoin numbers are unavailable right now; do not guess them.' }; }
  return live.text;
}
async function token(req) {
  if (env.AI_GATEWAY_API_KEY) return env.AI_GATEWAY_API_KEY.trim();
  const h = req.headers && req.headers['x-vercel-oidc-token'];
  if (h) return h;
  if (env.VERCEL_OIDC_TOKEN) return env.VERCEL_OIDC_TOKEN;
  try { const { getVercelOidcToken } = await import('@vercel/oidc'); return await getVercelOidcToken(); } catch { return null; }
}
async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  let s = ''; for await (const c of req) { s += c; if (s.length > 20000) break; }
  return JSON.parse(s || '{}');
}

export default async function handler(req, res) {
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  const end = (code, j) => { res.statusCode = code; res.end(JSON.stringify(j)); };
  if (req.method !== 'POST') return end(405, { error: 'POST a question.' });
  let q; try { q = await body(req); } catch { return end(400, { error: 'That was not JSON.' }); }
  const who = PERSONAS[q.who] ? q.who : 'gen';
  const msgs = (Array.isArray(q.messages) ? q.messages : []).slice(-8)
    .map(m => ({ role: m && m.role === 'assistant' ? 'assistant' : 'user', content: String((m && m.content) || '').slice(0, 600).trim() }))
    .filter(m => m.content);
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return end(400, { error: 'Ask a question.' });
  const ip = String((req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) || 'local').split(',')[0].trim();
  if (limited(ip)) return end(429, { error: 'That is a lot of questions. The miners need a few minutes.' });
  const t = await token(req);
  if (!t) return end(503, { error: 'Mine AI is not connected on this deployment.' });
  const system = `${PERSONAS[who]}\n\n${RULES}\n\nLive numbers (from the M2B site, just now): ${await liveText()}\n\n${FACTS}`;
  const started = Date.now(); let last = null;
  for (const model of working ? [working, ...MODELS.filter(m => m !== working)] : MODELS) {
    if (Date.now() - started > 20000) break;
    try {
      const r = await fetch(GATEWAY, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${t}` },
        body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, ...msgs], max_tokens: 300, temperature: 0.6 }), signal: AbortSignal.timeout(20000) });
      const j = await r.json().catch(() => null);
      const msg = String((j && j.error && (j.error.message || j.error)) || (r.ok ? '' : r.status));
      if (r.ok && j && j.choices && j.choices[0]) {
        working = model;
        const reply = String((j.choices[0].message && j.choices[0].message.content) || '').trim().slice(0, 1800);
        return end(200, { who, reply: reply || '…', model });
      }
      last = msg;
      if (!NO_ACCESS.test(msg) && r.status !== 403 && r.status !== 404) break;      // a real failure, not a plan limit: do not burn through the list
    } catch (e) { last = e.name === 'TimeoutError' ? 'timed out' : e.message; break; }
  }
  if (last && NO_ACCESS.test(last)) return end(503, { error: 'Mine AI needs AI Gateway credit on the site’s Vercel team before the miners can talk.' });
  return end(502, { error: `The miners could not answer (${String(last || 'no answer').slice(0, 160)}). Try again.` });
}
export const config = { maxDuration: 30 };
