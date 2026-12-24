// M2B API (Vercel, Node 22). Proofs are read from Solana testnet, rounds from Bitcoin, money from the keeper's ledger.
//   ?a=cfg            tags, the Bitcoin tip, this round and its difficulty, the token, the keeper, the payout minimum
//   ?a=board&h=N      one round's board: sealed (from the ledger) or live (read from testnet now)
//   ?a=rounds&n=20    the newest sealed rounds
//   ?a=payouts&n=30   the newest payouts, and the ones still in flight
//   ?a=addr&btc=A     one Bitcoin address: balance, earned, paid, its payouts, its row in this round
//   ?a=proof&sig=S    one proof, re-read from testnet in full and verified byte by byte
//   ?a=feed           the newest proofs on testnet
//   ?a=keeper         the keeper wallet: balance, owed to miners, reserve, what the next rounds can share
//   ?a=top            the addresses that have earned the most
import * as F from '../assets/js/m2bfmt.js';
import * as BTC from './_btc.js';
import { store, empty } from './_ledger.js';

const env = process.env;
const clean = v => String(v || '').trim();
const TESTNET = clean(env.TESTNET_RPC) || F.TESTNET;
const BROWSER_RPC = clean(env.M2B_BROWSER_RPC) || F.TESTNET;
const BROWSER_BTC = clean(env.M2B_BROWSER_BTC) || 'https://mempool.space/api';
const D0 = Number(env.M2B_DIFFICULTY) || F.DIFFICULTY;
const CA = clean(env.M2B_CA), X = clean(env.M2B_X);
const MIN_PAYOUT = String(BigInt(Math.round((Number(env.M2B_MIN_PAYOUT_SOL) || 0.2) * 1e9)));
const KEEPER = clean(env.M2B_KEEPER_PUB) || (() => {
  const raw = clean(env.M2B_KEEPER_KEY); if (!raw) return null;
  try { const b = raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : F.b58decode(raw); return b.length === 64 ? F.b58encode(b.subarray(32)) : null; } catch { return null; }
})();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MAINNETS = [clean(env.MAINNET_RPC), env.HELIUS_API_KEY ? `https://mainnet.helius-rpc.com/?api-key=${clean(env.HELIUS_API_KEY)}` : '', 'https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'].filter(Boolean);
const RESERVE = String(BigInt(Math.round((Number(env.M2B_RESERVE_SOL) || 0.05) * 1e9)));

async function call(url, body, tries = 4) {
  for (let a = 0; a < tries; a++) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 15000);
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: c.signal });
      if (r.status === 429 || r.status >= 500) { await sleep(600 * (a + 1) + Math.random() * 300); continue; }
      if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
      return await r.json();
    } catch (e) {
      if (a === tries - 1) throw e.name === 'AbortError' ? new Error(`${new URL(url).host} timed out`) : e;
      await sleep(400 * (a + 1));
    } finally { clearTimeout(t); }
  }
  throw new Error(`${new URL(url).host} is rate limiting`);
}
async function rpc(url, method, params = []) {
  const j = await call(url, { jsonrpc: '2.0', id: 1, method, params });
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

async function mainnet(method, params) { let err; for (const u of MAINNETS) { try { return await rpc(u, method, params); } catch (e) { err = e; } } throw err; }
const memo = new Map();
async function cached(key, ttl, fn) {
  const hit = memo.get(key), now = Date.now();
  if (hit && now - hit.t < ttl) return hit.p;
  const p = fn().catch(e => { memo.delete(key); throw e; });
  memo.set(key, { t: now, p });
  return p;
}

const S = store(env, KEEPER);
const ledger = () => cached('ledger', 10_000, async () => (KEEPER ? (await S.read()).doc : null) || empty(KEEPER));
const newest = () => cached('btc', 15_000, () => BTC.newest(env));
async function blockAt(h) {
  let top = await newest(), hit = top.find(b => b.height === h);
  if (hit) return hit;
  if (h > top[0].height) {                          // newer than the cached tip: ask the explorers again once
    memo.delete('btc'); top = await newest(); hit = top.find(b => b.height === h);
    return hit || null;
  }
  return cached('blk' + h, 3600_000, async () => (await BTC.range(h, h, env)).get(h) || null);
}
const seals = L => L.rounds.map(r => ({ h: r.h, t: r.t, next: r.next }));

// ---- proofs: the tag's newest signatures (about the last forty minutes), parsed once
async function recent() {
  return cached('recent', 8_000, async () => {
    const out = [], stop = Date.now() / 1000 - 40 * 60;
    let before;
    for (let p = 0; p < 12; p++) {
      const page = await rpc(TESTNET, 'getSignaturesForAddress', [F.TAG, { limit: 1000, commitment: 'confirmed', ...(before ? { before } : {}) }]);
      for (const s of page) {
        if (s.err || !s.blockTime) continue;
        for (const text of F.memoTexts(s.memo)) { const m = F.parseMemo(text); if (m) { out.push({ sig: s.signature, t: s.blockTime, slot: s.slot, text, m }); break; } }
      }
      if (page.length < 1000 || page[page.length - 1].blockTime < stop) break;
      before = page[page.length - 1].signature;
    }
    return out;
  });
}
async function older(t0) {
  const out = []; let before;
  for (let p = 0; p < 30; p++) {
    const page = await rpc(TESTNET, 'getSignaturesForAddress', [F.TAG, { limit: 1000, commitment: 'confirmed', ...(before ? { before } : {}) }]);
    for (const s of page) { if (s.err || !s.blockTime) continue; for (const text of F.memoTexts(s.memo)) { const m = F.parseMemo(text); if (m) { out.push({ sig: s.signature, t: s.blockTime, text, m }); break; } } }
    if (page.length < 1000 || page[page.length - 1].blockTime < t0) break;
    before = page[page.length - 1].signature;
  }
  return out;
}
async function liveBoard(h) {
  const L = await ledger(), a = await blockAt(h);
  if (!a) throw new Error(`Bitcoin has not found block ${h} yet`);
  const b = await blockAt(h + 1), t0 = a.t, t1 = b ? b.t : Infinity, D = F.difficultyFor(h, t0, seals(L), D0);
  return cached(`board${h}`, 8_000, async () => {
    let list = await recent();
    if (!list.length || list[list.length - 1].t > t0 - F.EARLY) list = Date.now() / 1000 - t0 > 35 * 60 ? await older(t0 - F.EARLY) : list;
    const proofs = [];
    for (const p of list) {
      if (p.m.round !== h || !F.inWindow(p.t, t0, t1)) continue;
      const c = F.checkMemo(p.text, D); if (c) proofs.push({ ...c, sig: p.sig, t: p.t });
    }
    const rows = F.tally(proofs);
    return { h, btc: a.hash, t0, t1: Number.isFinite(t1) ? t1 : null, d: D, live: true, closed: !!b, proofs: proofs.length, miners: rows.length, points: rows.reduce((s, r) => s + r.points, 0), rows: rows.slice(0, 200), newest: proofs.slice(-1)[0] || null };
  });
}

const handlers = {
  async cfg() {
    const [L, top] = await Promise.all([ledger(), newest()]);
    const tip = top[0];
    return { v: F.VERSION, tag: F.TAG, payoutTag: F.PAYOUT_TAG, rpc: BROWSER_RPC, btc: BROWSER_BTC, keeper: KEEPER, ca: CA, x: X, minPayout: MIN_PAYOUT, d0: D0, early: F.EARLY, late: F.LATE,
      tip: { height: tip.height, hash: tip.hash, t: tip.t, difficulty: tip.difficulty }, round: { h: tip.height, t0: tip.t, d: F.difficultyFor(tip.height, tip.t, seals(L), D0) },
      totals: L.totals, sealed: L.rounds.length ? L.rounds[L.rounds.length - 1].h : null, ledger: { kind: S.kind, updated: L.updated }, now: Math.floor(Date.now() / 1000) };
  },
  async board(q) {
    const h = Number(q.h); if (!Number.isInteger(h) || h < 0) throw new Error('h must be a Bitcoin block height');
    const L = await ledger(), sealed = L.rounds.find(r => r.h === h);
    if (sealed) {
      const doc = await cached(`round${h}`, 300_000, () => S.getRound(h));
      return { ...sealed, live: false, closed: true, rows: doc ? doc.rows.map(([payout, points, proofs, best, credit]) => ({ payout, points, proofs, best, credit })) : [] };
    }
    return liveBoard(h);
  },
  async rounds(q) {
    const L = await ledger(), n = Math.min(100, Number(q.n) || 20);
    return { rounds: L.rounds.slice(-n).reverse(), totals: L.totals };
  },
  async payouts(q) {
    const L = await ledger(), n = Math.min(200, Number(q.n) || 30);
    const pub = p => ({ id: p.id, to: p.to, lamports: p.lamports, sats: p.sats || null, quotedSats: p.quotedSats || null, usdIn: p.usdIn, usdOut: p.usdOut, status: p.status, state: p.state || null, sig: p.sig || null, btcTx: p.btcTx || null, dep: p.dep, t: p.t, doneT: p.doneT || null, refunded: p.refunded || null });
    return { pending: L.pending.map(pub), payouts: L.payouts.slice(0, n).map(pub), totals: L.totals, minPayout: MIN_PAYOUT };
  },
  async addr(q) {
    const a = F.btcAddress(q.btc); if (!a) throw new Error('That is not a Bitcoin mainnet address.');
    const [L, top] = await Promise.all([ledger(), newest()]);
    const live = await liveBoard(top[0].height).catch(() => null);
    const row = live && live.rows.find(r => r.payout === a);
    return { btc: a, kind: F.btcKind(a), balance: L.balances[a] || '0', earned: L.earned[a] || '0', paid: L.paid[a] || '0', sats: L.sats[a] || '0', minPayout: MIN_PAYOUT,
      pending: L.pending.filter(p => p.to === a), payouts: L.payouts.filter(p => p.to === a).slice(0, 30), hold: (L.hold && L.hold[a]) || null,
      live: live ? { h: live.h, points: row ? row.points : 0, proofs: row ? row.proofs : 0, total: live.points } : null };
  },
  async proof(q) {
    const sig = clean(q.sig); if (!/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(sig)) throw new Error('sig must be a transaction signature');
    const x = await rpc(TESTNET, 'getTransaction', [sig, { encoding: 'base64', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
    if (!x) return { ok: false, reason: 'testnet does not have this transaction (it may be too old, or not landed)' };
    const tx = F.readTx(Buffer.from(x.transaction[0], 'base64'));
    const m = tx.ixs.find(ix => ix.program === F.MEMO), text = m ? Buffer.from(m.data).toString() : '', pm = F.parseMemo(text);
    if (!pm) return { ok: false, reason: 'not an M2B proof', memo: text.slice(0, 200) };
    const L = await ledger(), a = await blockAt(pm.round), b = await blockAt(pm.round + 1);
    if (!a) return { ok: false, reason: `names Bitcoin block ${pm.round}, which does not exist yet` };
    const D = F.difficultyFor(pm.round, a.t, seals(L), D0), v = F.verifyProof(tx, D), inside = F.inWindow(x.blockTime, a.t, b ? b.t : Infinity);
    return { ...v, ok: v.ok && inside && !(x.meta && x.meta.err), inside, d: D, memo: text, t: x.blockTime, slot: x.slot, fee: x.meta ? x.meta.fee : null, btc: { h: pm.round, hash: a.hash, t0: a.t, t1: b ? b.t : null }, size: tx.size };
  },
  async keeper() {
    const L = await ledger();
    if (!KEEPER) return { keeper: null, reserve: RESERVE, totals: L.totals };
    const bal = await cached('kbal', 30_000, async () => (await mainnet('getBalance', [KEEPER, { commitment: 'confirmed' }])).value).catch(() => null);
    const owed = Object.values(L.balances).reduce((a, v) => a + BigInt(v), 0n) + L.pending.filter(p => p.status === 'SENDING').reduce((a, p) => a + BigInt(p.lamports), 0n);
    const avail = bal === null ? null : BigInt(bal) - BigInt(RESERVE) - owed;
    return { keeper: KEEPER, balance: bal === null ? null : String(bal), owed: owed.toString(), reserve: RESERVE, available: avail === null ? null : (avail > 0n ? avail : 0n).toString(),
      updated: L.updated, totals: L.totals, inFlight: L.pending.filter(p => p.status !== 'SENDING').length, addresses: Object.keys(L.earned).length };
  },
  async top() {
    const L = await ledger();
    const rows = Object.entries(L.earned).map(([a, v]) => ({ a, earned: v, paid: L.paid[a] || '0', sats: L.sats[a] || '0', balance: L.balances[a] || '0' }))
      .sort((x, y) => (BigInt(y.earned) > BigInt(x.earned) ? 1 : BigInt(y.earned) < BigInt(x.earned) ? -1 : 0)).slice(0, 15);
    return { rows };
  },
  async feed() {
    const list = await recent();
    return { proofs: list.slice(0, 40).map(p => ({ sig: p.sig, t: p.t, round: p.m.round, payout: p.m.payout, z: p.m.z })) };
  },
};

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://x'), q = Object.fromEntries(url.searchParams), fn = handlers[q.a || 'cfg'];
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', q.a === 'proof' ? 'public, s-maxage=60' : 'public, s-maxage=5, stale-while-revalidate=10');
  if (!fn) { res.statusCode = 404; return res.end(JSON.stringify({ error: 'unknown action' })); }
  try { res.end(JSON.stringify(await fn(q), (k, v) => (typeof v === 'bigint' ? v.toString() : v === Infinity ? null : v))); }
  catch (e) { res.statusCode = 502; res.end(JSON.stringify({ error: e.message })); }
}
export const config = { maxDuration: 60 };
