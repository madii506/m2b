// The GPU miner (WebGPU). One invocation hashes `iters` nonces; the shader is generated fully unrolled with the
// constant words of the second block folded in. Before it is trusted, a self-test compares its hits with the CPU.
//   const g = await gpuMiner();  g.set(challenge, payout, hi, D);  const r = await g.run(base, n)  // { found, bestH0, bestLo, n }
import { midstate, prover, zerosW } from './sha.js';

const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
const WG = 256, MAXHITS = 64;

export function wgsl() {
  const hx = v => `0x${(v >>> 0).toString(16)}u`;
  const CONST = { 2: 0x80000000, 15: 576 }; for (let t = 3; t <= 14; t++) CONST[t] = 0;
  const W = t => (t < 16 && CONST[t] !== undefined ? hx(CONST[t]) : `w${t % 16}`);
  const zero = t => t < 16 && CONST[t] === 0;
  let s = '', r = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  for (let t = 0; t < 64; t++) {
    if (t >= 16) {
      const terms = [`ss1(${W(t - 2)})`];
      if (!zero(t - 7)) terms.push(W(t - 7));
      if (!zero(t - 15)) terms.push(`ss0(${W(t - 15)})`);
      if (!zero(t - 16)) terms.push(W(t - 16));
      s += `    w${t % 16} = ${terms.join(' + ')};\n`;
    }
    const [a, b, c, d, e, f, g, h] = r, wt = t >= 16 ? `w${t % 16}` : (CONST[t] === 0 ? '' : ` + ${W(t)}`);
    s += `    t1 = ${h} + bs1(${e}) + ((${e} & ${f}) ^ (~${e} & ${g})) + ${hx(K[t])}${t >= 16 ? ' + ' + wt : wt};\n`;
    s += `    t2 = bs0(${a}) + ((${a} & ${b}) ^ (${a} & ${c}) ^ (${b} & ${c}));\n    ${d} = ${d} + t1;\n    ${h} = t1 + t2;\n`;
    r = [h, a, b, c, d, e, f, g];
  }
  return `
struct Params { m0: vec4<u32>, m1: vec4<u32>, hi: u32, base: u32, thr0: u32, thr1: u32, mode: u32, iters: u32, p0: u32, p1: u32 };
struct Out { count: atomic<u32>, best: atomic<u32>, bestLo: u32, pad: u32, hits: array<vec2<u32>, ${MAXHITS}> };
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> O: Out;
fn rotr(x: u32, n: u32) -> u32 { return (x >> n) | (x << (32u - n)); }
fn bs0(x: u32) -> u32 { return rotr(x, 2u) ^ rotr(x, 13u) ^ rotr(x, 22u); }
fn bs1(x: u32) -> u32 { return rotr(x, 6u) ^ rotr(x, 11u) ^ rotr(x, 25u); }
fn ss0(x: u32) -> u32 { return rotr(x, 7u) ^ rotr(x, 18u) ^ (x >> 3u); }
fn ss1(x: u32) -> u32 { return rotr(x, 17u) ^ rotr(x, 19u) ^ (x >> 10u); }
fn bswap(x: u32) -> u32 { return ((x & 0xffu) << 24u) | ((x & 0xff00u) << 8u) | ((x >> 8u) & 0xff00u) | (x >> 24u); }
@compute @workgroup_size(${WG})
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let w1c = bswap(P.hi);
  for (var it: u32 = 0u; it < P.iters; it = it + 1u) {
    let lo = P.base + gid.x * P.iters + it;
    var w0 = bswap(lo); var w1 = w1c;
    var w2 = 0u; var w3 = 0u; var w4 = 0u; var w5 = 0u; var w6 = 0u; var w7 = 0u; var w8 = 0u; var w9 = 0u;
    var w10 = 0u; var w11 = 0u; var w12 = 0u; var w13 = 0u; var w14 = 0u; var w15 = 0u;
    var a = P.m0.x; var b = P.m0.y; var c = P.m0.z; var d = P.m0.w; var e = P.m1.x; var f = P.m1.y; var g = P.m1.z; var h = P.m1.w;
    var t1 = 0u; var t2 = 0u;
${s}
    let h0 = P.m0.x + ${r[0]};
    let h1 = P.m0.y + ${r[1]};
    var ok = false;
    if (P.mode == 0u) { ok = h0 < P.thr0; } else { ok = (h0 == 0u) && (h1 < P.thr1); }
    if (ok) {
      let i = atomicAdd(&O.count, 1u);
      if (i < ${MAXHITS}u) {
        var z = countLeadingZeros(h0);
        if (h0 == 0u) { z = 32u + countLeadingZeros(h1); }
        O.hits[i] = vec2<u32>(lo, z);
      }
    }
    let prev = atomicMin(&O.best, h0);
    if (h0 < prev) { O.bestLo = lo; }
  }
}`;
}

export async function gpuMiner() {
  if (!('gpu' in navigator)) throw new Error('This browser has no WebGPU.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No GPU adapter is available.');
  const device = await adapter.requestDevice();
  const module = device.createShaderModule({ code: wgsl() });
  const info = await module.getCompilationInfo?.();
  if (info && info.messages.some(m => m.type === 'error')) throw new Error('Shader failed: ' + info.messages.map(m => m.message).join('; '));
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const params = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const OUTB = 16 + MAXHITS * 8;
  const out = device.createBuffer({ size: OUTB, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const read = device.createBuffer({ size: OUTB, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: params } }, { binding: 1, resource: { buffer: out } }] });
  const P = new Uint32Array(16), reset = new Uint32Array(4); reset[1] = 0xffffffff;
  let lost = null; device.lost.then(i => { lost = i.message || 'device lost'; });
  const api = {
    adapter: adapter.info ? [adapter.info.vendor, adapter.info.architecture, adapter.info.description].filter(Boolean).join(' ') : '',
    set(challenge, payout, hi, D) {
      const mid = midstate(challenge, payout);
      for (let k = 0; k < 8; k++) P[k] = mid[k] >>> 0;
      P[8] = hi >>> 0;
      if (D <= 32) { P[10] = D >= 32 ? 1 : 2 ** (32 - D); P[11] = 0; P[12] = 0; } else { P[10] = 0; P[11] = D >= 64 ? 1 : 2 ** (64 - D); P[12] = 1; }
      api.challenge = challenge; api.payout = payout; api.hi = hi >>> 0;
    },
    async run(base, groups, iters) {
      if (lost) throw new Error('The GPU was lost: ' + lost);
      P[9] = base >>> 0; P[13] = iters;
      device.queue.writeBuffer(params, 0, P);
      device.queue.writeBuffer(out, 0, reset);
      const enc = device.createCommandEncoder(), pass = enc.beginComputePass();
      pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.dispatchWorkgroups(groups); pass.end();
      enc.copyBufferToBuffer(out, 0, read, 0, OUTB);
      device.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const v = new Uint32Array(read.getMappedRange().slice(0)); read.unmap();
      const found = []; for (let k = 0; k < Math.min(v[0], MAXHITS); k++) found.push({ lo: v[4 + k * 2], z: v[5 + k * 2] });
      return { found, bestH0: v[1], bestLo: v[2], n: groups * WG * iters };
    },
  };
  // self-test: 4,096 nonces at difficulty 6 must give exactly the CPU's hits
  const C = crypto.getRandomValues(new Uint8Array(32)), Pp = crypto.getRandomValues(new Uint8Array(32)), hi = crypto.getRandomValues(new Uint32Array(1))[0];
  api.set(C, Pp, hi, 6);
  const r = await api.run(1000, 4, 4);
  const cpu = prover(C, Pp), want = [];
  for (let lo = 1000; lo < 1000 + 4096; lo++) { const z = zerosW(cpu(lo, hi)); if (z >= 6) want.push({ lo, z }); }
  const got = r.found.sort((a, b) => a.lo - b.lo);
  const same = JSON.stringify(got) === JSON.stringify(want.slice(0, MAXHITS)) || (want.length > MAXHITS && got.length === MAXHITS && got.every(g => want.some(w => w.lo === g.lo && w.z === g.z)));
  if (!same) throw new Error(`GPU self-test failed (${got.length} hits, CPU found ${want.length}).`);
  api.selfTest = { hits: got.length };
  return api;
}
