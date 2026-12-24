// SHA-256 in plain JavaScript, plus the MINE inner loop.
// A MINE proof hashes 72 bytes: challenge (32) ‖ payout (32) ‖ nonce (8). The first 64 bytes never change while the
// nonce rolls, so they are compressed once (the midstate) and every try costs one compression of the last block.
const K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const IV = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);

// one compression of the 16 words already in W[0..15]; reads state st, writes out
function compress(st, W, out) {
  for (let i = 16; i < 64; i++) {
    const a = W[i - 15], b = W[i - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }
  let a = st[0], b = st[1], c = st[2], d = st[3], e = st[4], f = st[5], g = st[6], h = st[7];
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  out[0] = (st[0] + a) | 0; out[1] = (st[1] + b) | 0; out[2] = (st[2] + c) | 0; out[3] = (st[3] + d) | 0;
  out[4] = (st[4] + e) | 0; out[5] = (st[5] + f) | 0; out[6] = (st[6] + g) | 0; out[7] = (st[7] + h) | 0;
}
const be = (b, o) => (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
const bswap = x => ((x & 0xff) << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24);

export function sha256(data) {
  const n = data.length, H = Int32Array.from(IV), W = new Int32Array(64);
  const block = (src, o) => { for (let i = 0; i < 16; i++) W[i] = be(src, o + i * 4); compress(H, W, H); };
  const full = n >>> 6;
  for (let i = 0; i < full; i++) block(data, i * 64);
  const rem = n - full * 64, tail = new Uint8Array(rem < 56 ? 64 : 128);
  tail.set(data.subarray(full * 64)); tail[rem] = 0x80;
  const bits = n * 8, hi = Math.floor(bits / 4294967296), lo = bits >>> 0, L = tail.length;
  tail[L - 8] = hi >>> 24; tail[L - 7] = hi >>> 16; tail[L - 6] = hi >>> 8; tail[L - 5] = hi;
  tail[L - 4] = lo >>> 24; tail[L - 3] = lo >>> 16; tail[L - 2] = lo >>> 8; tail[L - 1] = lo;
  for (let o = 0; o < L; o += 64) block(tail, o);
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { out[i * 4] = H[i] >>> 24; out[i * 4 + 1] = H[i] >>> 16; out[i * 4 + 2] = H[i] >>> 8; out[i * 4 + 3] = H[i]; }
  return out;
}

// Every round of the second block's compression, for the round visualizer: the message schedule W, the eight working
// variables before each round (65 states: 0..63 and the result), the midstate and the digest.
export function trace(challenge, payout, lo, hi) {
  const mid = midstate(challenge, payout), W = new Int32Array(64);
  W[0] = bswap(lo | 0); W[1] = bswap(hi | 0); W[2] = 0x80000000 | 0; W[15] = 576;
  for (let i = 16; i < 64; i++) {
    const a = W[i - 15], b = W[i - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }
  let [a, b, c, d, e, f, g, h] = mid;
  const states = [Int32Array.of(a, b, c, d, e, f, g, h)];
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    states.push(Int32Array.of(a, b, c, d, e, f, g, h));
  }
  const digest = Int32Array.from(states[64], (v, k) => (mid[k] + v) | 0);
  return { mid, W, K, states, digest };
}
// The midstate after compressing the first 64 bytes (challenge ‖ payout), as eight big-endian words.
export function midstate(challenge, payout) {
  const W = new Int32Array(64), mid = new Int32Array(8), head = new Uint8Array(64);
  head.set(challenge, 0); head.set(payout, 32);
  for (let i = 0; i < 16; i++) W[i] = be(head, i * 4);
  compress(IV, W, mid);
  return mid;
}
// The MINE inner loop. challenge, payout: 32 bytes each. The nonce is 8 bytes, little-endian: lo then hi (u32 each).
// Returns run(lo, hi) -> Int32Array(8), the digest as big-endian words.
export function prover(challenge, payout) {
  const W = new Int32Array(64), mid = new Int32Array(8), out = new Int32Array(8);
  const head = new Uint8Array(64); head.set(challenge, 0); head.set(payout, 32);
  for (let i = 0; i < 16; i++) W[i] = be(head, i * 4);
  compress(IV, W, mid);
  return function run(lo, hi) {
    W[0] = bswap(lo | 0); W[1] = bswap(hi | 0); W[2] = 0x80000000 | 0;
    W[3] = 0; W[4] = 0; W[5] = 0; W[6] = 0; W[7] = 0; W[8] = 0; W[9] = 0; W[10] = 0; W[11] = 0; W[12] = 0; W[13] = 0; W[14] = 0; W[15] = 576;
    compress(mid, W, out);
    return out;
  };
}
// leading zero bits of a digest given as big-endian words
export function zerosW(h) {
  for (let i = 0; i < 8; i++) if (h[i] !== 0) return i * 32 + Math.clz32(h[i]);
  return 256;
}
export function hexW(h) { let s = ''; for (let i = 0; i < 8; i++) s += (h[i] >>> 0).toString(16).padStart(8, '0'); return s; }
// leading zero bits of a digest given as bytes
export function zeros(b) {
  let z = 0;
  for (let i = 0; i < b.length; i++) { if (b[i] === 0) { z += 8; continue; } return z + Math.clz32(b[i]) - 24; }
  return z;
}
const HX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
export const hex = b => { let s = ''; for (let i = 0; i < b.length; i++) s += HX[b[i]]; return s; };
export function unhex(s) { const o = new Uint8Array(s.length >> 1); for (let i = 0; i < o.length; i++) o[i] = parseInt(s.substr(i * 2, 2), 16); return o; }
