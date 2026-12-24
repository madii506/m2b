// A small Solana RPC double for local work (the sandbox cannot reach Solana). Signatures are really verified
// with tweetnacl, blockhashes really expire after 150 blocks, and fees and rent are really charged.
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import * as F from '../assets/js/m2bfmt.js';
const require = createRequire(import.meta.url);
const nacl = require('./nacl.cjs');

export function cluster(name, { slot0 = 361_000_000, heightLag = 14_000_000, airdrop = false, version = '3.1.4' } = {}) {
  const T0 = Date.now(), SLOT_MS = 400;
  const balances = new Map(), txs = new Map(), byAddr = new Map(), hashes = new Map(), listeners = new Set();
  const slot = () => slot0 + Math.floor((Date.now() - T0) / SLOT_MS);
  const height = () => slot() - heightLag;
  const hashAt = h => { if (!hashes.has(h)) hashes.set(h, F.b58encode(crypto.createHash('sha256').update(name + ':' + h).digest())); return hashes.get(h); };
  const valid = bh => { const h = height(); for (let k = h; k >= h - 150; k--) if (hashAt(k) === bh) return true; return false; };
  const balL = new Set(), tell = a => balL.forEach(f => f(a, balances.get(a) || 0));
  // just enough of the System, Token and ATA programs for the keeper: lock accounts, mint info, token balances
  const owners = new Map(), mints = new Map(), tokens = new Map(), atas = new Set();
  const TOKEN_IDS = new Set([F.TOKEN, 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']), ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
  const u64 = (d, o) => Number(new DataView(d.buffer, d.byteOffset + o, 8).getBigUint64(0, true));
  const u32 = (d, o) => new DataView(d.buffer, d.byteOffset + o, 4).getUint32(0, true);
  function simulate(tx) {
    const bal = new Map(), tok = new Map(), made = new Set(), madeAta = new Set(), get = a => (bal.has(a) ? bal.get(a) : balances.get(a) || 0), tget = a => (tok.has(a) ? tok.get(a) : tokens.get(a) || 0n);
    const fail = (i, why) => { throw rpcErr(-32002, `Transaction simulation failed: Error processing Instruction ${i}: ${why}`); };
    tx.ixs.forEach((ix, i) => {
      const d = ix.data;
      if (ix.program === F.SYSTEM && d.length >= 4) {
        const k = u32(d, 0);
        if (k === 2) { const l = u64(d, 4), [a, b] = ix.accounts; if (get(a) < l) fail(i, 'custom program error: 0x1'); bal.set(a, get(a) - l); bal.set(b, get(b) + l); }
        if (k === 3) {
          const base = F.b58encode(d.subarray(4, 36)), n = u64(d, 36), seed = Buffer.from(d.subarray(44, 44 + n)).toString(), o = 44 + n;
          const l = u64(d, o), owner = F.b58encode(d.subarray(o + 16, o + 48)), [from, to] = ix.accounts;
          if (F.addressWithSeed(base, seed, owner) !== to) fail(i, 'custom program error: 0x5');
          if (get(to) > 0 || made.has(to)) fail(i, 'custom program error: 0x0');          // AccountAlreadyInUse
          if (get(from) < l) fail(i, 'custom program error: 0x1');
          bal.set(from, get(from) - l); bal.set(to, l); made.add(to);
        }
        if (k === 11) {
          const l = u64(d, 4), n = u64(d, 12), seed = Buffer.from(d.subarray(20, 20 + n)).toString(), owner = F.b58encode(d.subarray(20 + n, 52 + n)), [from, base, to] = ix.accounts;
          if (F.addressWithSeed(base, seed, owner) !== from) fail(i, 'custom program error: 0x5');
          if (get(from) < l) fail(i, 'custom program error: 0x1');
          bal.set(from, get(from) - l); bal.set(to, get(to) + l);
        }
      }
      if (ix.program === ATA && (d.length === 0 || d[0] === 0 || d[0] === 1)) {
        const [payer, ata] = ix.accounts;
        if (!atas.has(ata) && !madeAta.has(ata)) { if (get(payer) < F.RENT_TOKEN) fail(i, 'custom program error: 0x1'); bal.set(payer, get(payer) - F.RENT_TOKEN); madeAta.add(ata); }
      }
      if (TOKEN_IDS.has(ix.program) && d[0] === 12) {                                        // TransferChecked
        const amt = BigInt(u64(d, 1)), [src, , dst] = ix.accounts;
        if (tget(src) < amt) fail(i, 'custom program error: 0x1');
        tok.set(src, tget(src) - amt); tok.set(dst, tget(dst) + amt);
      }
    });
    return () => { for (const [a, v] of bal) { if (v > 0) balances.set(a, v); else balances.delete(a); tell(a); } for (const [a, v] of tok) tokens.set(a, v); for (const a of madeAta) atas.add(a); };
  }
  const fund = (addr, lamports) => { balances.set(addr, (balances.get(addr) || 0) + lamports); tell(addr); };
  function record(sig, keys, entry) {
    txs.set(sig, entry);
    for (const k of new Set(keys)) { if (!byAddr.has(k)) byAddr.set(k, []); byAddr.get(k).unshift(sig); }
  }
  const memoField = texts => texts.length ? texts.map(t => `[${Buffer.byteLength(t)}] ${t}`).join('; ') : null;
  function submit(raw) {
    const tx = F.readTx(raw), n = raw[0], msg = raw.subarray(1 + 64 * n);
    for (let i = 0; i < n; i++) if (!nacl.sign.detached.verify(msg, raw.subarray(1 + 64 * i, 65 + 64 * i), F.b58decode(tx.keys[i]))) throw rpcErr(-32003, 'Transaction signature verification failure');
    if (raw.length > F.TX_LIMIT) throw rpcErr(-32602, 'transaction too large');
    if (!valid(F.b58encode(tx.blockhash))) throw rpcErr(-32002, 'Transaction simulation failed: Blockhash not found');
    const payer = tx.signer, fee = 5000 * n, bal = balances.get(payer);
    if (bal === undefined) throw rpcErr(-32002, 'Transaction simulation failed: Attempt to debit an account but found no record of a prior credit.');
    if (bal < fee) throw rpcErr(-32002, 'Transaction simulation failed: insufficient funds for fee');
    if (bal - fee !== 0 && bal - fee < F.RENT_SYSTEM) throw rpcErr(-32002, 'Transaction simulation failed: Transaction results in an account (0) with insufficient funds for rent');
    if (txs.has(tx.signature)) throw rpcErr(-32002, 'Transaction simulation failed: This transaction has already been processed');
    balances.set(payer, bal - fee);
    let apply; try { apply = simulate(tx); } catch (e) { balances.set(payer, bal); throw e; }
    apply(); setTimeout(() => tell(payer), 420);
    const texts = tx.ixs.filter(ix => ix.program === F.MEMO).map(ix => Buffer.from(ix.data).toString());
    const entry = { slot: slot() + 1, blockTime: Math.floor(Date.now() / 1000), raw: Buffer.from(raw), memo: memoField(texts), fee };
    record(tx.signature, tx.keys, entry);
    const logs = [];
    for (const ix of tx.ixs) {
      logs.push(`Program ${ix.program} invoke [1]`);
      if (ix.program === F.MEMO) { const t = Buffer.from(ix.data).toString(); logs.push(`Program log: Memo (len ${Buffer.byteLength(t)}): ${JSON.stringify(t)}`, `Program ${ix.program} consumed 7319 of 200000 compute units`); }
      logs.push(`Program ${ix.program} success`);
    }
    setTimeout(() => listeners.forEach(f => f({ signature: tx.signature, keys: tx.keys, slot: entry.slot, logs })), 450);
    return tx.signature;
  }
  const rpcErr = (code, message) => Object.assign(new Error(message), { code });
  function info(a, enc) {
    if (mints.has(a)) { const m = mints.get(a); return { lamports: 1461600, owner: m.program, executable: false, rentEpoch: 0, space: 82, data: enc === 'jsonParsed' ? { program: 'spl-token', parsed: { type: 'mint', info: { decimals: m.decimals, supply: m.supply, isInitialized: true, mintAuthority: null, freezeAuthority: null } }, space: 82 } : ['', 'base64'] }; }
    if (tokens.has(a) || atas.has(a)) return { lamports: F.RENT_TOKEN, owner: F.TOKEN, executable: false, rentEpoch: 0, space: 165, data: ['', 'base64'] };
    const l = balances.get(a); if (!l) return null;
    return { lamports: l, owner: owners.get(a) || F.SYSTEM, executable: false, rentEpoch: 0, space: 0, data: enc === 'jsonParsed' ? ['', 'base64'] : ['', 'base64'] };
  }
  const methods = {
    getSlot: () => slot(),
    getBlockHeight: () => height(),
    getLatestBlockhash: () => ({ context: { slot: slot() }, value: { blockhash: hashAt(height()), lastValidBlockHeight: height() + 150 } }),
    isBlockhashValid: ([bh]) => ({ context: { slot: slot() }, value: valid(bh) }),
    getBalance: ([a]) => ({ context: { slot: slot() }, value: balances.get(a) || 0 }),
    requestAirdrop: ([a, l]) => {
      if (!airdrop) throw rpcErr(-32600, 'airdrop request failed. This can happen when the rate limit is reached.');
      fund(a, l); const sig = F.b58encode(crypto.randomBytes(64));
      txs.set(sig, { slot: slot() + 1, blockTime: Math.floor(Date.now() / 1000), raw: null, memo: null, fee: 0 }); return sig;
    },
    sendTransaction: ([b64]) => submit(new Uint8Array(Buffer.from(b64, 'base64'))),
    getSignatureStatuses: ([sigs]) => ({ context: { slot: slot() }, value: sigs.map(s => { const t = txs.get(s); if (!t) return null; const conf = slot() - t.slot; return conf < 0 ? null : { slot: t.slot, confirmations: conf > 31 ? null : conf, err: null, confirmationStatus: conf > 31 ? 'finalized' : 'confirmed' }; }) }),
    getSignaturesForAddress: ([a, o = {}]) => {
      let list = (byAddr.get(a) || []).filter(s => txs.get(s).slot <= slot());
      if (o.before) { const i = list.indexOf(o.before); list = i < 0 ? [] : list.slice(i + 1); }
      if (o.until) { const i = list.indexOf(o.until); if (i >= 0) list = list.slice(0, i); }
      return list.slice(0, o.limit || 1000).map(s => { const t = txs.get(s); return { signature: s, slot: t.slot, err: null, memo: t.memo, blockTime: t.blockTime, confirmationStatus: 'confirmed' }; });
    },
    getTransaction: ([s]) => { const t = txs.get(s); if (!t || !t.raw || t.slot > slot()) return null; return { slot: t.slot, blockTime: t.blockTime, transaction: [t.raw.toString('base64'), 'base64'], meta: { err: null, fee: t.fee }, version: 'legacy' }; },
    getEpochInfo: () => { const s = slot(); return { absoluteSlot: s, blockHeight: height(), epoch: Math.floor(s / 432000), slotIndex: s % 432000, slotsInEpoch: 432000, transactionCount: 400_000_000_000 + (s - slot0) * 2100 }; },
    getRecentPerformanceSamples: ([n = 30]) => Array.from({ length: n }, (_, i) => ({ slot: slot() - i * 150, numSlots: 148 + (i % 4), numTransactions: 150 * (name === 'mainnet' ? 4100 : 2600) + i * 900, numNonVoteTransactions: 150 * (name === 'mainnet' ? 1300 : 140) + i * 300, samplePeriodSecs: 60 })),
    getVersion: () => ({ 'solana-core': version, 'feature-set': name === 'mainnet' ? 3294202862 : 1081765049 }),
    getHealth: () => 'ok',
    getTokenAccountsByOwner: () => ({ context: { slot: slot() }, value: [] }),
    getAccountInfo: ([a, o = {}]) => ({ context: { slot: slot() }, value: info(a, o.encoding) }),
    getMultipleAccounts: ([as, o = {}]) => ({ context: { slot: slot() }, value: as.map(a => info(a, o.encoding)) }),
    getTokenAccountBalance: ([a]) => { if (!tokens.has(a)) throw rpcErr(-32602, 'Invalid param: could not find account'); const m = [...mints.values()][0] || { decimals: 6 }, v = tokens.get(a); return { context: { slot: slot() }, value: { amount: v.toString(), decimals: m.decimals, uiAmount: Number(v) / 10 ** m.decimals, uiAmountString: String(Number(v) / 10 ** m.decimals) } }; },
    getVoteAccounts: () => { const mk = (i, d) => ({ votePubkey: F.b58encode(crypto.createHash('sha256').update('v' + i).digest()), nodePubkey: F.b58encode(crypto.createHash('sha256').update('n' + i).digest()), activatedStake: (1 + (i * 7919) % 97) * 1e13, delinquent: d }); return { current: Array.from({ length: 42 }, (_, i) => mk(i, false)), delinquent: Array.from({ length: 3 }, (_, i) => mk(100 + i, true)) }; },
    getSlotLeaders: ([start, limit]) => Array.from({ length: limit }, (_, i) => F.b58encode(crypto.createHash('sha256').update('n' + (Math.floor((start + i) / 4) % 42)).digest())),
  };
  async function handle(body) {
    const one = async q => {
      try {
        if (!methods[q.method]) throw rpcErr(-32601, 'Method not found');
        return { jsonrpc: '2.0', id: q.id, result: await methods[q.method](q.params || []) };
      } catch (e) { return { jsonrpc: '2.0', id: q.id, error: { code: e.code || -32603, message: e.message } }; }
    };
    return Array.isArray(body) ? Promise.all(body.map(one)) : one(body);
  }
  return { handle, fund, submit, slot, height, hashAt, balances, txs, record, memoField, mints, tokens, onTx: f => listeners.add(f), onBalance: f => balL.add(f) };
}
