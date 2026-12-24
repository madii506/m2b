// M2B keeper. Vercel Cron calls api/keeper.js every three minutes; scripts/keeper.mjs runs the same code by hand.
//
//   close   a round closes when Bitcoin finds the next block; it is read once that block is 150 s old
//   read    every testnet proof that names the round and landed inside its window; recompute every hash, and re-read a
//           sample of each address's transactions in full (an address with one bad proof gets nothing for the round)
//   claim   the coin's creator fees on Raydium LaunchLab (M2B_CLAIM=raydium), then the pot is the SOL above the
//           reserve and above everything already owed to miners
//   seal    one memo per round on mainnet (board hash, pot, difficulty, next difficulty) in a transaction that also
//           creates the round's lock account, so a round can be sealed only once
//   credit  the pot is split by points and added to each Bitcoin address's balance in the ledger
//   pay     every address whose balance reaches M2B_MIN_PAYOUT_SOL gets all of it as native BTC: a NEAR Intents quote
//           gives a one-time deposit address, the keeper sends the SOL there (with a lock account per payout, so a
//           payout can never be sent twice), and NEAR Intents delivers the BTC; the next runs record the Bitcoin
//           transaction, or put the balance back if the swap was refunded
//   tidy    lock accounts older than two hours are emptied back into the keeper wallet
//
// DRY (the default) reads, prices and logs everything and sends and writes nothing. The key is M2B_KEEPER_KEY, a
// secret only the operator sets.
import { Keypair, PublicKey, Transaction, TransactionInstruction, SystemProgram, ComputeBudgetProgram } from '@solana/web3.js';
import * as F from '../assets/js/m2bfmt.js';
import * as RAY from './_raydium.js';
import * as BTC from './_btc.js';
import * as NI from './_intents.js';
import { store, empty } from './_ledger.js';

const clean = v => String(v ?? '').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const LOCKED = /already in use|custom program error: 0x0\b|"Custom":0\b/;
const add = (m, k, v) => { m[k] = (BigInt(m[k] || 0) + BigInt(v)).toString(); };
const sub = (m, k, v) => { const r = BigInt(m[k] || 0) - BigInt(v); if (r > 0n) m[k] = r.toString(); else delete m[k]; };
const sum = vals => vals.reduce((a, v) => a + BigInt(v || 0), 0n);

export function config(env = process.env) {
  const raw = clean(env.M2B_KEEPER_KEY);
  let KEY = null;
  if (raw) KEY = Keypair.fromSecretKey(raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw)) : F.b58decode(raw));
  const helius = clean(env.HELIUS_API_KEY), sol = (v, d) => BigInt(Math.round((Number(v) || d) * 1e9));
  return {
    DRY: clean(env.DRY) !== '0',
    MAINNET: clean(env.MAINNET_RPC) || (helius ? `https://mainnet.helius-rpc.com/?api-key=${helius}` : 'https://api.mainnet-beta.solana.com'),
    TESTNET: clean(env.TESTNET_RPC) || F.TESTNET,
    CA: clean(env.M2B_CA),
    CLAIM: clean(env.M2B_CLAIM) || 'none',
    PLATFORM: clean(env.M2B_PLATFORM) || RAY.RAYDIUM_PLATFORM,
    D0: Number(env.M2B_DIFFICULTY) || F.DIFFICULTY,
    D_MIN: Number(env.M2B_D_MIN) || F.D_MIN,
    START: clean(env.M2B_START_HEIGHT) ? Number(env.M2B_START_HEIGHT) : null,
    RESERVE: sol(env.M2B_RESERVE_SOL, 0.05),
    MIN_POT: sol(env.M2B_MIN_POT_SOL, 0.001),
    MIN_PAYOUT: sol(env.M2B_MIN_PAYOUT_SOL, 0.2),
    MAX_PAYOUTS: Number(env.M2B_MAX_PAYOUTS) || 4,
    SLIPPAGE: Number(env.M2B_SLIPPAGE_BPS) || 100,
    SAMPLE: Number(env.M2B_SAMPLE) || 20,
    BACKLOG: Number(env.M2B_BACKLOG) || F.HISTORY,
    PER_RUN: Number(env.M2B_ROUNDS_PER_RUN) || 6,
    PRIORITY: Number(env.M2B_PRIORITY_MICROLAMPORTS) || 20000,
    TIDY_AFTER: Number(env.M2B_TIDY_AFTER) || 7200,
    KEEP_ROUNDS: 300,
    KEY,
    KEEPER: KEY ? KEY.publicKey.toBase58() : clean(env.M2B_KEEPER_PUB) || null,
  };
}

// ---------------------------------------------------------------- RPC with retries (public RPCs: 40 calls per method per 10 s)
async function post(url, body) {
  for (let a = 0; a < 6; a++) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 20000);
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: c.signal });
      if (r.status === 429 || r.status >= 500) { await sleep(700 * (a + 1)); continue; }
      return await r.json();
    } catch (e) { if (a === 5) throw e; await sleep(700 * (a + 1)); } finally { clearTimeout(t); }
  }
  throw new Error('RPC kept refusing: ' + new URL(url).host);
}
async function rpc(url, method, params) {
  const j = await post(url, { jsonrpc: '2.0', id: 1, method, params });
  if (j.error) { const logs = j.error.data && j.error.data.logs ? ' ' + j.error.data.logs.join(' | ') : ''; throw new Error(`${method}: ${j.error.message}${logs}`); }
  return j.result;
}
async function batch(url, calls) {
  const out = [];
  for (let i = 0; i < calls.length; i += 20) {
    const part = calls.slice(i, i + 20);
    const j = await post(url, part.map((c, k) => ({ jsonrpc: '2.0', id: k, method: c[0], params: c[1] })));
    (Array.isArray(j) ? j : [j]).sort((a, b) => a.id - b.id).forEach(x => out.push(x.error ? null : x.result));
    if (i + 20 < calls.length) await sleep(300);
  }
  return out;
}
async function sigs(url, address, stopBefore, max = 60) {
  const all = []; let before;
  for (let p = 0; p < max; p++) {
    const page = await rpc(url, 'getSignaturesForAddress', [address, { limit: 1000, commitment: 'confirmed', ...(before ? { before } : {}) }]);
    all.push(...page);
    if (page.length < 1000 || (page.length && page[page.length - 1].blockTime < stopBefore)) break;
    before = page[page.length - 1].signature;
    await sleep(250);
  }
  return all;
}

class Deadline extends Error {}

export async function runKeeper({ env = process.env, now = Math.floor(Date.now() / 1000), sendForMs = 100_000, log = console.log } = {}) {
  const C = config(env), started = Date.now(), lines = [];
  const say = (...a) => { const t = a.join(' '); lines.push(t); log(t); };
  if (!C.DRY && !C.KEY) throw new Error('M2B_KEEPER_KEY is not set; refusing to run outside DRY mode.');
  const keeperPk = C.KEEPER ? new PublicKey(C.KEEPER) : null;
  const summary = { at: new Date(now * 1000).toISOString(), dry: C.DRY, keeper: C.KEEPER, tip: null, sealed: [], skipped: [], paid: [], resolved: [], tidied: 0, lines };
  const S = store(env, C.KEEPER);
  const runLock = `run-${Math.floor(now / 180)}`;
  if (!C.DRY && !(await S.lock(runLock))) { say('another keeper run holds this three-minute slot; nothing to do'); return { ...summary, state: 'busy' }; }

  // ---- mainnet writes: build, size, sign, send, confirm by polling
  async function confirm(sig, lastValid) {
    for (let i = 0; i < 90; i++) {
      const st = (await rpc(C.MAINNET, 'getSignatureStatuses', [[sig]])).value[0];
      if (st) {
        if (st.err) throw new Error(`${sig} failed on chain: ${JSON.stringify(st.err)}`);
        if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') return;
      }
      if (lastValid) { const h = await rpc(C.MAINNET, 'getBlockHeight', [{ commitment: 'confirmed' }]); if (h > lastValid) throw new Error(`${sig} expired before it landed`); }
      await sleep(900);
    }
    throw new Error(`${sig} did not confirm in time`);
  }
  async function send(ixs, label) {
    const units = 150_000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 50_000);   // unique bytes per run
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: C.PRIORITY }), ...ixs);
    tx.feePayer = keeperPk;
    const bh = (await rpc(C.MAINNET, 'getLatestBlockhash', [{ commitment: 'confirmed' }])).value;
    tx.recentBlockhash = bh.blockhash;
    const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
    if (size > F.TX_LIMIT) throw new Error(`${label}: ${size} bytes is over the limit`);
    if (C.DRY) { say(`DRY ${label}: ${ixs.length} instructions, ${size} bytes`); return null; }
    if (Date.now() - started > sendForMs) throw new Deadline(label);
    tx.sign(C.KEY);
    const sig = await rpc(C.MAINNET, 'sendTransaction', [Buffer.from(tx.serialize()).toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]);
    await confirm(sig, bh.lastValidBlockHeight);
    say(`${label}: ${sig} (${size} bytes)`);
    return sig;
  }
  const memoIx = text => new TransactionInstruction({ programId: new PublicKey(F.MEMO), keys: [], data: Buffer.from(text) });
  const tagIx = () => SystemProgram.transfer({ fromPubkey: keeperPk, toPubkey: new PublicKey(F.PAYOUT_TAG), lamports: 0 });
  const lockAddr = seed => F.addressWithSeed(C.KEEPER, seed, F.SYSTEM);
  const lockIx = seed => SystemProgram.createAccountWithSeed({ fromPubkey: keeperPk, basePubkey: keeperPk, seed, newAccountPubkey: new PublicKey(lockAddr(seed)), lamports: F.RENT_SYSTEM, space: 0, programId: SystemProgram.programId });
  const unlockIx = (seed, lamports) => SystemProgram.transfer({ fromPubkey: new PublicKey(lockAddr(seed)), basePubkey: keeperPk, toPubkey: keeperPk, lamports, seed, programId: SystemProgram.programId });
  const txMemo = async sig => {
    const x = await rpc(C.MAINNET, 'getTransaction', [sig, { encoding: 'base64', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
    if (!x) return null;
    const tx = F.readTx(Buffer.from(x.transaction[0], 'base64'));
    if (tx.signer !== C.KEEPER) return null;
    const m = tx.ixs.find(ix => ix.program === F.MEMO);
    return m ? { text: Buffer.from(m.data).toString(), t: x.blockTime } : null;
  };
  // the transaction that created a lock account: the oldest signature on its address
  async function creator(seed) {
    const list = await rpc(C.MAINNET, 'getSignaturesForAddress', [lockAddr(seed), { limit: 20, commitment: 'confirmed' }]);
    const ok = list.filter(s => !s.err);
    return ok.length ? ok[ok.length - 1].signature : null;
  }

  // ---- testnet: the board of one round
  async function boardOf(r, D, list) {
    const proofs = [];
    for (const s of list) {
      if (s.err || !s.blockTime || !F.inWindow(s.blockTime, r.t0, r.t1)) continue;
      for (const text of F.memoTexts(s.memo)) { const c = F.checkMemo(text, D); if (c && c.round === r.h) { proofs.push({ ...c, sig: s.signature }); break; } }
    }
    const by = new Map(); for (const p of proofs) { if (!by.has(p.payout)) by.set(p.payout, []); by.get(p.payout).push(p); }
    const pick = [];
    for (const [addr, ps] of by) {
      const sorted = [...ps].sort((a, b) => b.z - a.z), take = new Set(sorted.slice(0, Math.ceil(C.SAMPLE / 2)));
      for (let i = 0; take.size < Math.min(C.SAMPLE, ps.length) && i < 4 * C.SAMPLE + ps.length; i++) take.add(ps[Math.floor((i * ps.length) / C.SAMPLE) % ps.length]);
      for (const p of take) pick.push([addr, p]);
    }
    const txs = await batch(C.TESTNET, pick.map(([, p]) => ['getTransaction', [p.sig, { encoding: 'base64', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]]));
    const voided = new Set();
    txs.forEach((x, i) => {
      const [addr, p] = pick[i];
      if (!x) return;                                            // pruned or unavailable: no verdict either way
      const v = x.meta && x.meta.err ? { ok: false } : F.verifyProof(F.readTx(Buffer.from(x.transaction[0], 'base64')), D);
      if (!v.ok || v.hash !== p.hash || v.round !== r.h) voided.add(addr);
    });
    const rows = F.tally(proofs.filter(p => !voided.has(p.payout)));
    const b = { ...r, D, rows, proofs: rows.reduce((a, x) => a + x.proofs, 0), points: rows.reduce((a, x) => a + x.points, 0), voided: [...voided], checked: pick.length };
    b.hash = F.boardHash(r.h, b);
    return b;
  }

  async function claimFees() {
    if (C.CLAIM !== 'raydium' || !C.CA) { say(`claim: ${C.CLAIM}`); return; }
    const c = await RAY.claimable((m, p) => rpc(C.MAINNET, m, p), keeperPk, new PublicKey(C.CA), C.PLATFORM);
    const pool = c.pool ? (c.pool.mine ? ` · pool ${c.pool.feesA}/${c.pool.feesB}` : ` · pool ${c.pool.id} has another creator`) : ' · not graduated';
    say(`claim: raydium · curve ${c.curve}${pool}${c.txs.length ? '' : ' · nothing to claim'}`);
    for (const t of c.txs) await send(t.ixs, t.label);
  }

  try {
    let { doc: L, tag } = await S.read();
    if (!L) { L = empty(C.KEEPER); say(`ledger: new (${S.kind})`); }
    const save = async () => { if (C.DRY) return; L.updated = new Date().toISOString(); tag = await S.write(L, tag); };

    // ---- Bitcoin: which rounds have closed
    const top = await BTC.newest(env), tipB = top[0];
    summary.tip = tipB.height;
    const lastSealed = L.rounds.length ? L.rounds[L.rounds.length - 1].h : null;
    let from = lastSealed !== null ? lastSealed + 1 : (C.START ?? tipB.height - 1);
    if (from < tipB.height - C.BACKLOG) { summary.skipped.push([from, tipB.height - C.BACKLOG - 1]); say(`backlog: rounds ${from}–${tipB.height - C.BACKLOG - 1} are too old to seal`); from = tipB.height - C.BACKLOG; }
    const blocks = new Map(top.map(b => [b.height, b]));
    if (from < Math.min(...blocks.keys())) for (const [h, b] of await BTC.range(from, tipB.height, env)) blocks.set(h, b);
    const todo = [];
    for (let h = from; h < tipB.height && todo.length < C.PER_RUN; h++) {
      const a = blocks.get(h), b = blocks.get(h + 1);
      if (!a || !b) { say(`bitcoin: block ${!a ? h : h + 1} missing from the explorer; waiting`); break; }
      if (now < b.t + F.LATE + 30) break;
      todo.push({ h, btc: a.hash, t0: a.t, t1: b.t });
    }
    say(`bitcoin tip ${tipB.height} · ${todo.length} round${todo.length === 1 ? '' : 's'} to seal${todo.length ? ` (${todo[0].h}–${todo[todo.length - 1].h})` : ''} · ${L.pending.length} payouts in flight · ${C.DRY ? 'DRY' : 'LIVE'} · keeper ${C.KEEPER || '—'}`);

    // ---- testnet: the boards
    const seals = L.rounds.map(r => ({ h: r.h, t: r.t, next: r.next })), boards = [];
    if (todo.length) {
      const list = await sigs(C.TESTNET, F.TAG, todo[0].t0 - F.EARLY - 60);
      say(`testnet: ${list.length} tag signatures read back to block ${todo[0].h}`);
      for (const r of todo) {
        const D = F.difficultyFor(r.h, r.t0, seals, C.D0), b = await boardOf(r, D, list);
        b.next = F.retarget(D, b.proofs, r.t1 - r.t0, F.TARGET_RATE, C.D_MIN);
        say(`board ${r.h}: ${Math.round((r.t1 - r.t0) / 60)} min · D ${D} · ${b.proofs} proofs · ${b.rows.length} miners · ${b.points} points · checked ${b.checked} · voided ${b.voided.length} · next ${b.next}`);
        boards.push(b); seals.push({ h: r.h, t: now, next: b.next });
      }
    }

    // ---- the pot: fees in, then the SOL above the reserve and above what is already owed
    const pots = new Map(), paying = boards.filter(b => b.points > 0);
    if (paying.length && C.KEEPER) {
      await claimFees().catch(e => say('claim failed:', e.message));
      const bal = BigInt((await rpc(C.MAINNET, 'getBalance', [C.KEEPER, { commitment: 'confirmed' }])).value);
      const owed = sum(Object.values(L.balances)) + sum(L.pending.filter(p => p.status === 'SENDING').map(p => p.lamports));
      const budget = BigInt((boards.length + C.MAX_PAYOUTS) * (F.RENT_SYSTEM + 30000) + 60000);
      const spend = bal - C.RESERVE - owed - budget;
      say(`pot: balance ${F.sol(bal)} SOL · reserve ${F.sol(C.RESERVE)} · owed to miners ${F.sol(owed)} · fees and locks ${F.sol(budget)} → ${spend > 0n ? F.sol(spend) : 0} SOL for ${paying.length} round${paying.length === 1 ? '' : 's'}`);
      if (spend >= C.MIN_POT) { const each = spend / BigInt(paying.length); for (const b of paying) pots.set(b.h, each); }
    }

    // ---- seal, then credit
    for (const b of boards) {
      let pot = pots.get(b.h) || 0n, sig = null;
      const memo = F.sealMemo(b.h, { proofs: b.proofs, miners: b.rows.length, points: b.points, pot: pot.toString(), d: b.D, next: b.next, hash: b.hash });
      if (!C.KEEPER) { say(`seal ${b.h} (no keeper, not sent): ${memo}`); continue; }
      try { sig = await send([lockIx(F.lockSeed(b.h)), memoIx(memo), tagIx()], `seal ${b.h}`); }
      catch (err) {
        if (err instanceof Deadline) throw err;
        if (!LOCKED.test(err.message)) throw err;
        // sealed by an earlier run that stopped before it wrote the ledger: use that seal's pot
        const s0 = await creator(F.lockSeed(b.h)), m = s0 && (await txMemo(s0)), prior = m && F.parseSeal(m.text);
        if (!prior || prior.h !== b.h) { say(`seal ${b.h}: its lock exists but its seal was not found; stopping here`); break; }
        say(`seal ${b.h}: already sealed in ${s0}; taking its pot of ${prior.pot}`);
        pot = BigInt(prior.pot); sig = s0;
      }
      const cr = F.credits(b.rows, pot);
      if (C.DRY) { say(`DRY credit ${b.h}: ${cr.filter(r => r.credit > 0n).length} addresses share ${pot} lamports`); continue; }
      for (const r of cr) if (r.credit > 0n) { add(L.balances, r.payout, r.credit); add(L.earned, r.payout, r.credit); }
      L.rounds.push({ h: b.h, btc: b.btc, t0: b.t0, t1: b.t1, d: b.D, next: b.next, proofs: b.proofs, miners: b.rows.length, points: b.points, pot: pot.toString(), board: b.hash, seal: sig, t: now });
      if (L.rounds.length > C.KEEP_ROUNDS) L.rounds.splice(0, L.rounds.length - C.KEEP_ROUNDS);
      L.locks.push({ seed: F.lockSeed(b.h), t: now });
      L.totals.rounds += 1; L.totals.pot = (BigInt(L.totals.pot) + pot).toString();
      await S.putRound(b.h, { h: b.h, btc: b.btc, t0: b.t0, t1: b.t1, d: b.D, next: b.next, proofs: b.proofs, points: b.points, pot: pot.toString(), board: b.hash, seal: sig, voided: b.voided,
        rows: cr.map(r => [r.payout, r.points, r.proofs, r.best, r.credit.toString()]) });
      await save();
      summary.sealed.push(b.h);
    }

    // ---- payouts in flight: landed? delivered? refunded?
    for (const p of [...L.pending]) {
      if (p.status === 'SENDING') {
        const acct = await rpc(C.MAINNET, 'getAccountInfo', [lockAddr(F.payLockSeed(p.id)), { encoding: 'base64', commitment: 'confirmed' }]);
        if (acct && acct.value) { p.sig = await creator(F.payLockSeed(p.id)); p.status = 'SENT'; p.sentT = now; say(`payout ${p.id}: it did land (${p.sig})`); }
        else if (now - p.t > 300) { add(L.balances, p.to, p.lamports); L.pending = L.pending.filter(x => x !== p); say(`payout ${p.id}: never landed; ${p.lamports} lamports back on ${F.short(p.to)}`); }
        await save(); continue;
      }
      if (p.status !== 'SENT') continue;
      const st = await NI.status(p.dep, env).catch(e => ({ status: null, error: e.message }));
      if (st.status === 'SUCCESS') {
        Object.assign(p, { status: 'PAID', sats: st.sats, btcTx: st.btcTxs[0] || null, doneT: now });
        L.pending = L.pending.filter(x => x !== p); L.payouts.unshift(p); L.payouts.splice(400);
        add(L.paid, p.to, p.lamports); add(L.sats, p.to, p.sats || 0); add(L.totals, 'paid', p.lamports); add(L.totals, 'sats', p.sats || 0); L.totals.payouts += 1;
        L.locks.push({ seed: F.payLockSeed(p.id), t: now });
        summary.resolved.push({ id: p.id, status: 'PAID', sats: p.sats, btcTx: p.btcTx }); say(`payout ${p.id}: ${p.sats} sats delivered to ${F.short(p.to)} · bitcoin tx ${p.btcTx || '—'}`);
        await save();
      } else if (st.status === 'REFUNDED') {
        const back = /^\d+$/.test(String(st.refunded || '')) && BigInt(st.refunded) > 0n ? BigInt(st.refunded) : BigInt(p.lamports);
        Object.assign(p, { status: 'REFUNDED', refunded: back.toString(), reason: st.reason, doneT: now });
        L.pending = L.pending.filter(x => x !== p); L.payouts.unshift(p); L.totals.refunded += 1;
        add(L.balances, p.to, back); L.locks.push({ seed: F.payLockSeed(p.id), t: now });
        const hold = (L.hold ||= {})[p.to] || { refunds: 0 };       // a refunded address waits 6 h, 12 h, 18 h … before the next try
        hold.refunds += 1; hold.until = now + 6 * 3600 * hold.refunds; hold.reason = st.reason || null; L.hold[p.to] = hold;
        summary.resolved.push({ id: p.id, status: 'REFUNDED' }); say(`payout ${p.id}: refunded (${st.reason || 'no reason given'}); ${back} lamports back on ${F.short(p.to)}`);
        await save();
      } else if (st.status === 'PENDING_DEPOSIT' && p.sig && !p.submitted && now - (p.sentT || p.t) > 60) {
        await NI.submit(p.sig, p.dep, env).then(() => { p.submitted = true; }).catch(() => {});
        await save();
      } else if (st.status) {
        if (p.state !== st.status) { p.state = st.status; await save(); }
        say(`payout ${p.id}: ${st.status}`);
      } else say(`payout ${p.id}: status unavailable (${st.error})`);
    }

    // ---- new payouts: everything at or above the minimum, biggest first
    const held = a => L.hold && L.hold[a] && L.hold[a].until > now;
    const due = Object.entries(L.balances).filter(([a, v]) => BigInt(v) >= C.MIN_PAYOUT && !L.pending.some(p => p.to === a) && !held(a))
      .sort((x, y) => (BigInt(y[1]) > BigInt(x[1]) ? 1 : BigInt(y[1]) < BigInt(x[1]) ? -1 : 0)).slice(0, C.MAX_PAYOUTS);
    for (const [addr, v] of due) {
      if (Date.now() - started > sendForMs) { say('payouts: out of time; the next run continues'); break; }
      const lamports = BigInt(v), n = L.payCount[addr] || 0, id = F.payId(addr, n);
      const q = await NI.quote({ lamports, to: addr, refundTo: C.KEEPER, dry: C.DRY, slippageBps: C.SLIPPAGE, env }).catch(e => { say(`payout ${F.short(addr)}: quote failed: ${e.message}`); return null; });
      if (!q) continue;
      say(`payout ${F.short(addr)}: ${F.sol(lamports)} SOL → about ${q.sats} sats ($${q.usdOut.toFixed(2)} of $${q.usdIn.toFixed(2)})`);
      if (C.DRY) { summary.paid.push({ to: addr, lamports: lamports.toString(), sats: q.sats, dry: true }); continue; }
      const p = { id, to: addr, lamports: lamports.toString(), dep: q.dep, quotedSats: q.sats, minSats: q.minSats, usdIn: q.usdIn, usdOut: q.usdOut, t: now, status: 'SENDING' };
      sub(L.balances, addr, lamports); L.payCount[addr] = n + 1; L.pending.push(p);
      await save();                                    // on record before the SOL moves
      try {
        p.sig = await send([lockIx(F.payLockSeed(id)), SystemProgram.transfer({ fromPubkey: keeperPk, toPubkey: new PublicKey(q.dep), lamports: Number(lamports) }), memoIx(F.payMemo(id, addr, lamports)), tagIx()], `payout ${F.short(addr)}`);
        p.status = 'SENT'; p.sentT = Math.floor(Date.now() / 1000);
        await save();
        await NI.submit(p.sig, p.dep, env).then(() => { p.submitted = true; }).catch(e => say('1Click submit:', e.message));
        summary.paid.push({ to: addr, lamports: p.lamports, sats: q.sats, sig: p.sig });
      } catch (err) {
        if (err instanceof Deadline) throw err;
        say(`payout ${F.short(addr)}: not confirmed (${err.message}); the next run checks whether it landed`);
      }
    }

    // ---- tidy: empty old lock accounts back into the keeper wallet
    const old = L.locks.filter(l => now - l.t > C.TIDY_AFTER).slice(0, 8);
    if (old.length && !C.DRY && Date.now() - started < sendForMs) {
      const accts = (await rpc(C.MAINNET, 'getMultipleAccounts', [old.map(l => lockAddr(l.seed)), { encoding: 'base64', commitment: 'confirmed' }])).value;
      const ixs = old.map((l, i) => (accts[i] ? unlockIx(l.seed, accts[i].lamports) : null)).filter(Boolean);
      if (ixs.length) await send(ixs, `tidy ${ixs.length} lock${ixs.length === 1 ? '' : 's'}`).catch(e => say('tidy failed:', e.message));
      L.locks = L.locks.filter(l => !old.includes(l)); summary.tidied = ixs.length;
      await save();
    }
    summary.ledger = { balances: Object.keys(L.balances).length, owed: sum(Object.values(L.balances)).toString(), pending: L.pending.length, rounds: L.totals.rounds, payouts: L.totals.payouts };
  } catch (e) {
    if (e instanceof Deadline) say(`out of time before ${e.message}; the next run continues`);
    else { say('error:', e.message); summary.error = e.message; }
  } finally {
    if (!C.DRY) { await S.unlock(runLock); if (Math.random() < 0.1) await S.tidyLocks().catch(() => {}); }
  }
  return summary;
}
