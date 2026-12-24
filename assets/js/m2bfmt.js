// The M2B format, shared by the page, the API and the keeper.
//
//   A proof is one Solana TESTNET transaction with two instructions:
//     1. System transfer of 0 lamports from the miner to the M2B tag, so any RPC can list every proof;
//     2. Memo "m2b:1 <round> <bitcoin address> <nonce> <zeros> <challenge>".
//   The round is the height of the Bitcoin block the proof was mined after: round h runs from Bitcoin block h until
//   Bitcoin finds block h+1. The challenge is the transaction's own recent blockhash, repeated in the memo so the
//   proof can be checked from the memo alone. The hash is
//     SHA-256( blockhash 32 ‖ SHA-256(bitcoin address) 32 ‖ nonce 8 )
//   and the proof counts when its leading zero bits reach the round's difficulty D. Points = 2^min(zeros − D, 8).
//   The pot is paid in native BTC to the Bitcoin address named in the proofs.
import { sha256, zeros, hex, unhex } from './sha.js';

export const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
export const SYSTEM = '11111111111111111111111111111111';
export const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const VERSION = 1, DIFFICULTY = 28, POINT_CAP = 8, BASE_FEE = 5000, TX_LIMIT = 1232;
export const D_MIN = 24, D_MAX = 40, TARGET_RATE = 200, STEP = 3;   // difficulty retargets every round toward 200 proofs a minute
export const EARLY = 300, LATE = 120;     // seconds a proof may land before its block's timestamp, or after the next block's
export const HISTORY = 24;                // rounds the API keeps boards for
export const RENT_SYSTEM = 890880, RENT_TOKEN = 2039280;
export const TESTNET = 'https://api.testnet.solana.com';

// ---- base58 (Bitcoin alphabet)
const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Int8Array(128).fill(-1); for (let i = 0; i < ALPH.length; i++) MAP[ALPH.charCodeAt(i)] = i;
export function b58encode(src) {
  if (!src.length) return '';
  let z = 0; while (z < src.length && src[z] === 0) z++;
  const size = (((src.length - z) * 138) / 100 + 1) >>> 0, b58 = new Uint8Array(size);
  let length = 0;
  for (let i = z; i < src.length; i++) {
    let carry = src[i], k = 0;
    for (let it = size - 1; (carry !== 0 || k < length) && it >= 0; it--, k++) { carry += 256 * b58[it]; b58[it] = carry % 58; carry = (carry / 58) | 0; }
    length = k;
  }
  let it = size - length; while (it !== size && b58[it] === 0) it++;
  let s = '1'.repeat(z); for (; it < size; it++) s += ALPH[b58[it]];
  return s;
}
export function b58decode(str) {
  if (!str.length) return new Uint8Array(0);
  let z = 0; while (z < str.length && str[z] === '1') z++;
  const size = (((str.length - z) * 733) / 1000 + 1) >>> 0, b256 = new Uint8Array(size);
  let length = 0;
  for (let i = z; i < str.length; i++) {
    const c = str.charCodeAt(i), v = c < 128 ? MAP[c] : -1;
    if (v < 0) throw new Error('Not base58: ' + str[i]);
    let carry = v, k = 0;
    for (let it = size - 1; (carry !== 0 || k < length) && it >= 0; it--, k++) { carry += 58 * b256[it]; b256[it] = carry % 256; carry = (carry / 256) | 0; }
    length = k;
  }
  let it = size - length; while (it !== size && b256[it] === 0) it++;
  const out = new Uint8Array(z + (size - it)); out.set(b256.subarray(it), z);
  return out;
}
export function isAddress(s) { try { return typeof s === 'string' && s.length >= 32 && s.length <= 44 && b58decode(s).length === 32; } catch { return false; } }
const utf8 = s => new TextEncoder().encode(s);
const cat = (...parts) => { const o = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; };

// ---- Bitcoin mainnet addresses: bech32 (bc1q…), bech32m (bc1p…) and base58check (1…, 3…).
// Returns the address in its canonical form (bech32 in lower case), or null when it is not a valid mainnet address.
const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) { const b = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk ^= G[i]; }
  return chk >>> 0;
}
const hrpExpand = h => [...[...h].map(c => c.charCodeAt(0) >> 5), 0, ...[...h].map(c => c.charCodeAt(0) & 31)];
function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0; const out = [], maxv = (1 << to) - 1;
  for (const v of data) { if (v < 0 || v >> from) return null; acc = (acc << from) | v; bits += from; while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); } }
  if (pad) { if (bits) out.push((acc << (to - bits)) & maxv); } else if (bits >= from || ((acc << (to - bits)) & maxv)) return null;
  return out;
}
export function btcAddress(input) {
  const s = String(input || '').trim();
  if (/^bc1/i.test(s)) {
    if (s !== s.toLowerCase() && s !== s.toUpperCase()) return null;
    const a = s.toLowerCase();
    if (a.length < 14 || a.length > 74) return null;
    const data = [];
    for (const c of a.slice(3)) { const v = BECH.indexOf(c); if (v < 0) return null; data.push(v); }
    if (data.length < 7) return null;
    const pm = polymod([...hrpExpand('bc'), ...data]);
    const ver = data[0], prog = convertBits(data.slice(1, -6), 5, 8, false);
    if (!prog || ver > 1) return null;                     // segwit v0 and taproot (v1) only: what payouts are tested with
    if (ver === 0) { if (pm !== 1 || (prog.length !== 20 && prog.length !== 32)) return null; }
    else { if (pm !== 0x2bc830a3 || prog.length < 2 || prog.length > 40 || (ver === 1 && prog.length !== 32)) return null; }
    return a;
  }
  if (/^[13][1-9A-HJ-NP-Za-km-z]{24,34}$/.test(s)) {
    let b; try { b = b58decode(s); } catch { return null; }
    if (b.length !== 25 || (b[0] !== 0x00 && b[0] !== 0x05)) return null;
    const ck = sha256(sha256(b.subarray(0, 21)));
    for (let i = 0; i < 4; i++) if (ck[i] !== b[21 + i]) return null;
    return s;
  }
  return null;
}
export const btcKind = a => (a.startsWith('bc1p') ? 'taproot' : a.startsWith('bc1q') ? 'segwit' : a.startsWith('3') ? 'p2sh' : 'legacy');

// Solana's createWithSeed: sha256(base ‖ seed ‖ owner). Nobody holds a key for these addresses.
export function addressWithSeed(base, seed, owner) {
  if (utf8(seed).length > 32) throw new Error('A seed is at most 32 bytes.');
  return b58encode(sha256(cat(b58decode(base), utf8(seed), b58decode(owner))));
}
export const TAG = addressWithSeed(SYSTEM, 'm2b:proofs', MEMO);          // every testnet proof touches this
export const PAYOUT_TAG = addressWithSeed(SYSTEM, 'm2b:payouts', MEMO);  // every mainnet seal and payout touches this

// ---- proofs
export const payoutBytes = addr => sha256(utf8(addr));
export function nonceBytes(lo, hi) { const b = new Uint8Array(8); const v = new DataView(b.buffer); v.setUint32(0, lo >>> 0, true); v.setUint32(4, hi >>> 0, true); return b; }
export function proofHash(challenge, payout, nonce) { return sha256(cat(challenge, payout, nonce)); }
export const points = (z, D = DIFFICULTY) => (z < D ? 0 : 2 ** Math.min(z - D, POINT_CAP));
export const memoText = (round, payout, nonce, z, challenge) => `m2b:${VERSION} ${round} ${payout} ${hex(nonce)} ${z} ${challenge}`;
const B58 = '[1-9A-HJ-NP-Za-km-z]';
const MEMO_RE = new RegExp(`^m2b:(\\d+) (\\d{1,9}) ([13]${B58}{24,34}|bc1[02-9ac-hj-np-z]{11,71}) ([0-9a-f]{16}) (\\d{1,3}) (${B58}{32,44})$`);
export function parseMemo(text) {
  const m = MEMO_RE.exec(text);
  if (!m || Number(m[1]) !== VERSION || btcAddress(m[3]) !== m[3] || !isAddress(m[6])) return null;
  return { version: Number(m[1]), round: Number(m[2]), payout: m[3], nonce: unhex(m[4]), z: Number(m[5]), challenge: m[6] };
}
// RPC memo field: "[len] text; [len] text" -> the texts
export function memoTexts(field) {
  if (!field) return [];
  const out = []; let p = 0;
  while (p < field.length) {
    const m = /^\[(\d+)\] /.exec(field.slice(p));
    if (!m) { out.push(field.slice(p)); break; }
    const len = Number(m[1]), start = p + m[0].length;
    out.push(field.slice(start, start + len)); p = start + len;
    if (field.startsWith('; ', p)) p += 2;
  }
  return out;
}
// The light check, from a memo alone: the hash and its zero bits.
export function checkMemo(text, D = DIFFICULTY) {
  const m = parseMemo(text); if (!m) return null;
  const h = proofHash(b58decode(m.challenge), payoutBytes(m.payout), m.nonce), z = zeros(h);
  if (z !== m.z || z < D) return null;
  return { round: m.round, payout: m.payout, z, points: points(z, D), hash: hex(h), challenge: m.challenge, nonce: hex(m.nonce) };
}
// A proof landed at unix time t counts for round h when t is inside the round's window. t0 is Bitcoin block h's
// timestamp, t1 block h+1's (Infinity while Bitcoin has not found it). Block timestamps are set by Bitcoin miners and
// can be a few minutes off, so the window is a little wider than the gap between the two blocks.
export const inWindow = (t, t0, t1) => t >= t0 - EARLY && t < t1 + LATE;

// ---- transactions (legacy message, one signer)
function cu16(n) { const o = []; do { let b = n & 0x7f; n >>= 7; if (n) b |= 0x80; o.push(b); } while (n); return Uint8Array.from(o); }
function rcu16(b, p) { let v = 0, s = 0, x; do { x = b[p++]; v |= (x & 0x7f) << s; s += 7; } while (x & 0x80); return [v, p]; }
export function proofMessage(miner, blockhash, memo, tag = TAG) {
  const keys = [b58decode(miner), b58decode(tag), b58decode(SYSTEM), b58decode(MEMO)];
  const transfer = cat(Uint8Array.of(2, 0, 0, 0), new Uint8Array(8));
  const text = utf8(memo);
  return cat(
    Uint8Array.of(1, 0, 2), cu16(keys.length), ...keys, typeof blockhash === 'string' ? b58decode(blockhash) : blockhash,
    cu16(2),
    Uint8Array.of(2), cu16(2), Uint8Array.of(0, 1), cu16(transfer.length), transfer,
    Uint8Array.of(3), cu16(0), cu16(text.length), text,
  );
}
export function proofTx(miner, blockhash, memo, sign, tag = TAG) {
  const msg = proofMessage(miner, blockhash, memo, tag);
  return cat(cu16(1), sign(msg), msg);
}
export function readTx(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let [n, p] = rcu16(b, 0);
  const sigs = [];
  for (let i = 0; i < n; i++, p += 64) sigs.push(b.subarray(p, p + 64));
  const versioned = (b[p] & 0x80) !== 0; if (versioned) p++;
  const header = [b[p], b[p + 1], b[p + 2]]; p += 3;
  [n, p] = rcu16(b, p);
  const keys = [];
  for (let i = 0; i < n; i++, p += 32) keys.push(b58encode(b.subarray(p, p + 32)));
  const blockhash = b.subarray(p, p + 32); p += 32;
  [n, p] = rcu16(b, p);
  const ixs = [];
  for (let i = 0; i < n; i++) {
    const prog = b[p++]; let c;
    [c, p] = rcu16(b, p); const acc = [];
    for (let k = 0; k < c; k++) acc.push(keys[b[p++]] || null);
    [c, p] = rcu16(b, p);
    ixs.push({ program: keys[prog] || null, accounts: acc, data: b.subarray(p, p + c) }); p += c;
  }
  return { signature: sigs[0] ? b58encode(sigs[0]) : null, signer: keys[0] || null, header, keys, blockhash, ixs, versioned, size: b.length };
}
// Checks one proof transaction in full. Returns { ok, reason, round, payout, z, points, hash, nonce, miner }.
export function verifyProof(tx, D = DIFFICULTY) {
  const memo = tx.ixs.find(ix => ix.program === MEMO);
  if (!memo) return { ok: false, reason: 'no memo' };
  const tagged = tx.ixs.some(ix => ix.program === SYSTEM && ix.accounts[1] === TAG && ix.data.length === 12 && ix.data[0] === 2);
  if (!tagged) return { ok: false, reason: 'not tagged' };
  let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(memo.data); } catch { return { ok: false, reason: 'memo is not text' }; }
  const m = parseMemo(text);
  if (!m) return { ok: false, reason: 'memo is not an M2B proof' };
  if (m.challenge !== b58encode(tx.blockhash)) return { ok: false, reason: 'the memo names a different blockhash than the transaction used' };
  const h = proofHash(tx.blockhash, payoutBytes(m.payout), m.nonce), z = zeros(h);
  if (z !== m.z) return { ok: false, reason: `claims ${m.z} zero bits, hash has ${z}` };
  if (z < D) return { ok: false, reason: `${z} zero bits, under the difficulty of ${D}` };
  return { ok: true, round: m.round, payout: m.payout, z, points: points(z, D), hash: hex(h), nonce: hex(m.nonce), miner: tx.signer, challenge: m.challenge };
}

// ---- the board of a round: one line per Bitcoin address, sorted by points, then address
export function tally(proofs) {
  const by = new Map(), seen = new Set();
  for (const p of proofs) {
    if (seen.has(p.hash)) continue; seen.add(p.hash);
    const r = by.get(p.payout) || { payout: p.payout, points: 0, proofs: 0, best: 0 };
    r.points += p.points; r.proofs += 1; r.best = Math.max(r.best, p.z); by.set(p.payout, r);
  }
  return [...by.values()].sort((a, b) => b.points - a.points || (a.payout < b.payout ? -1 : 1));
}
export const boardText = (h, b) => [`m2b:board h=${h} btc=${b.btc} t0=${b.t0} t1=${b.t1}`, ...b.rows.map(r => `${r.payout} ${r.points} ${r.proofs}`)].join('\n');
export const boardHash = (h, b) => hex(sha256(utf8(boardText(h, b))));

// ---- difficulty: each round's seal fixes the next difficulty; a round uses the newest seal on chain before it began
export function retarget(D, proofs, seconds, target = TARGET_RATE, lo = D_MIN, hi = D_MAX) {
  const minutes = Math.max(1, (seconds || 600) / 60);
  const step = proofs > 0 ? Math.round(Math.log2(proofs / minutes / target)) : -STEP;
  return Math.max(lo, Math.min(hi, D + Math.max(-STEP, Math.min(STEP, step))));
}
export function difficultyFor(h, t0, seals, D0 = DIFFICULTY) {
  let best = null;
  for (const s of seals) if (s.h < h && s.t != null && s.t < t0 && (!best || s.h > best.h)) best = s;
  return best ? best.next : D0;
}

// ---- the pot of a round, split by points (floor; what is left stays in the keeper for the next round)
export function credits(rows, pot) {
  pot = BigInt(pot);
  const total = rows.reduce((a, r) => a + BigInt(r.points), 0n);
  return rows.map(r => ({ ...r, credit: total && pot ? (pot * BigInt(r.points)) / total : 0n }));
}

// ---- memos and locks on mainnet
export const sealMemo = (h, s) => `m2b:seal h=${h} proofs=${s.proofs} miners=${s.miners} points=${s.points} pot=${s.pot} d=${s.d} next=${s.next} board=${s.hash}`;
export function parseSeal(text) {
  const m = /^m2b:seal h=(\d+) proofs=(\d+) miners=(\d+) points=(\d+) pot=(\d+) d=(\d+) next=(\d+) board=([0-9a-f]{64})$/.exec(text);
  return m ? { h: +m[1], proofs: +m[2], miners: +m[3], points: +m[4], pot: m[5], d: +m[6], next: +m[7], hash: m[8] } : null;
}
export const payMemo = (id, to, lamports) => `m2b:pay id=${id} to=${to} lamports=${lamports}`;
export function parsePay(text) {
  const m = /^m2b:pay id=([0-9a-f]{16}) to=(\S+) lamports=(\d+)$/.exec(text);
  return m && btcAddress(m[2]) === m[2] ? { id: m[1], to: m[2], lamports: m[3] } : null;
}
// The seal of round h creates an empty account at createWithSeed(keeper, "m2b:r<h>", System), and every payout one at
// "m2b:p<id>". Solana creates an account only once, so a round can never be sealed twice and a payout never sent twice.
export const lockSeed = h => `m2b:r${h}`;
export const payLockSeed = id => `m2b:p${id}`;
export const payId = (addr, n) => hex(sha256(utf8(`m2b:pay:${addr}:${n}`))).slice(0, 16);

export const short = a => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
export const sol = lamports => Number(lamports) / 1e9;
