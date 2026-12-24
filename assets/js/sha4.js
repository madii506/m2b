// The SIMD miner: a WebAssembly module that hashes four nonces per instruction (i32x4 lanes).
// load(bytes) -> { set(challenge, payout, hi, D), run(lo, n) -> { found: [{ lo, z }], bestH0, bestLo } }
// n must be a multiple of 4. hi is the nonce's high u32 word, fixed per job.
import { midstate } from './sha.js';

export async function loadSimd(source) {
  const bytes = source instanceof ArrayBuffer || ArrayBuffer.isView(source) ? source : await (await fetch(source)).arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const { mem, run } = instance.exports;
  const u32 = new Uint32Array(mem.buffer), i32 = new Int32Array(mem.buffer);
  return {
    set(challenge, payout, hi, D) {
      const mid = midstate(challenge, payout);
      for (let k = 0; k < 8; k++) i32[k] = mid[k];
      u32[8] = hi >>> 0; u32[9] = D;
      if (D <= 32) { u32[10] = D >= 32 ? 1 : 2 ** (32 - D); u32[11] = 0; u32[12] = 0; }
      else { u32[10] = 0; u32[11] = D >= 64 ? 1 : 2 ** (64 - D); u32[12] = 1; }
    },
    run(lo, n) {
      const c = run(lo | 0, n | 0), found = [];
      for (let k = 0; k < c; k++) found.push({ lo: u32[32 + k * 2], z: u32[33 + k * 2] });
      return { found, bestH0: u32[16], bestLo: u32[17] };
    },
  };
}
export const simdSupported = () => {
  try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch { return false; }
};
