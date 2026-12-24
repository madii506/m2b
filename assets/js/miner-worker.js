// One hashing thread. The page starts one per spare CPU core, plus one for the GPU when it is switched on.
//   start { challenge, payout, hi, D, job, engine: 'cpu' | 'gpu' }   stop
// Posts { ready, engine, detail } once, { job, n, best, bestHash, lastHash, lo, hi } about every 120 ms,
// and { job, found: { lo, hi, z, hash } } per proof. The CPU engine is WebAssembly SIMD (four nonces per
// instruction) with a plain JavaScript fallback; the GPU engine is WebGPU.
import { prover, hexW, zerosW } from './sha.js';
import { loadSimd, simdSupported } from './sha4.js';

let run = null, simd = null, gpu = null, engine = 'cpu', lo = 0, hi = 0, D = 28, job = 0, active = false, best = 0, bestHash = '';
let challenge = null, payout = null, gpuIters = 8, gpuGroups = 256, gpuInit = null;
const ready = (async () => {
  try { if (simdSupported()) simd = await loadSimd(new URL('./sha4.wasm', import.meta.url)); } catch { simd = null; }
})();

onmessage = async e => {
  const m = e.data;
  if (m.cmd === 'start') {
    await ready;
    if (m.engine === 'gpu' && !gpu) {
      gpuInit = gpuInit || import('./gpu.js').then(x => x.gpuMiner());
      try { const g = await gpuInit; if (!gpu) { gpu = g; postMessage({ ready: true, engine: 'gpu', detail: gpu.adapter || 'WebGPU' }); } }
      catch (err) { postMessage({ ready: false, engine: 'gpu', error: err.message }); return; }
    }
    engine = m.engine === 'gpu' ? 'gpu' : 'cpu';
    challenge = m.challenge; payout = m.payout; hi = m.hi >>> 0; D = m.D | 0; job = m.job; lo = 0; best = 0; bestHash = '';
    run = prover(challenge, payout);
    if (engine === 'gpu') gpu.set(challenge, payout, hi, D);
    else if (simd) simd.set(challenge, payout, hi, D);
    if (engine === 'cpu' && !m.quiet) postMessage({ ready: true, engine: simd ? 'simd' : 'js', detail: simd ? 'WebAssembly SIMD' : 'JavaScript' });
    if (!active) { active = true; setTimeout(engine === 'gpu' ? gpuLoop : loop, 0); }
  } else if (m.cmd === 'stop') { active = false; }
  else if (m.cmd === 'bench') postMessage({ bench: await bench(m.engine) });
};

// a short, honest benchmark of one engine on this device: hashes per second over ~1.5 s of real work
async function bench(kind) {
  await ready;
  const C = crypto.getRandomValues(new Uint8Array(32)), P = crypto.getRandomValues(new Uint8Array(32)), H = 7;
  try {
    if (kind === 'js') { const r = prover(C, P); let n = 0; const t0 = performance.now(); while (performance.now() - t0 < 1500) { for (let i = 0; i < 8192; i++) zerosW(r(n++, H)); } return { kind, rate: n / ((performance.now() - t0) / 1000) }; }
    if (kind === 'simd') { if (!simd) return { kind, error: 'no WebAssembly SIMD here' }; simd.set(C, P, H, 40); let n = 0; const t0 = performance.now(); while (performance.now() - t0 < 1500) { simd.run(n, 65536); n += 65536; } return { kind, rate: n / ((performance.now() - t0) / 1000) }; }
    if (kind === 'gpu') {
      gpuInit = gpuInit || import('./gpu.js').then(x => x.gpuMiner());
      const g = await gpuInit; gpu = gpu || g; g.set(C, P, H, 40);
      let n = 0, it = 8; const t0 = performance.now();
      while (performance.now() - t0 < 2000) { const t1 = performance.now(); const r = await g.run(n, 256, it); n += r.n; if (performance.now() - t1 < 30 && it < 256) it *= 2; }
      return { kind, rate: n / ((performance.now() - t0) / 1000), detail: g.adapter };
    }
  } catch (e) { return { kind, error: e.message }; }
}

function track(h0lo, z) {
  if (z > best) { best = z; bestHash = hexW(run(h0lo, hi)); }
}
function report(j, n) { postMessage({ job: j, n, best, bestHash, lastHash: hexW(run(lo, hi)), lo, hi }); }

function loop() {
  if (!active) return;
  if (engine === 'gpu') return gpuLoop();
  const j = job, t0 = performance.now();
  let n = 0;
  if (simd) {
    do {
      const r = simd.run(lo, 65536);
      for (const f of r.found) { const h = run(f.lo, hi); if (zerosW(h) === f.z) postMessage({ job: j, found: { lo: f.lo, hi, z: f.z, hash: hexW(h) } }); }
      const z = r.bestH0 ? Math.clz32(r.bestH0) : zerosW(run(r.bestLo, hi));
      track(r.bestLo, z);
      lo += 65536; n += 65536;
      if (lo >= 0xfffe0000) { lo = 0; hi = (hi + 1) >>> 0; simd.set(challenge, payout, hi, D); }
    } while (performance.now() - t0 < 120 && active && j === job);
  } else {
    do {
      for (let i = 0; i < 8192; i++) {
        const h = run(lo, hi), z = zerosW(h);
        if (z > best) { best = z; bestHash = hexW(h); }
        if (z >= D) postMessage({ job: j, found: { lo, hi, z, hash: hexW(h) } });
        if (++lo > 0xffffffff) { lo = 0; hi = (hi + 1) >>> 0; }
      }
      n += 8192;
    } while (performance.now() - t0 < 120 && active && j === job);
  }
  report(j, n);
  setTimeout(loop, 0);
}

async function gpuLoop() {
  if (!active) return;
  if (engine !== 'gpu') return loop();
  const j = job, t0 = performance.now();
  try {
    const per = gpuGroups * 256 * gpuIters;
    if (lo + per >= 0xffffffff) { lo = 0; hi = (hi + 1) >>> 0; gpu.set(challenge, payout, hi, D); }
    const r = await gpu.run(lo, gpuGroups, gpuIters);
    if (j === job) {
      for (const f of r.found) { const h = run(f.lo, hi); if (zerosW(h) === f.z) postMessage({ job: j, found: { lo: f.lo, hi, z: f.z, hash: hexW(h) }, engine: 'gpu' }); }
      const z = zerosW(run(r.bestLo, hi)); track(r.bestLo, z);
      lo += r.n;
      report(j, r.n);
    }
    const ms = performance.now() - t0;                     // aim for ~60 ms per dispatch
    if (ms < 30) { if (gpuIters < 256) gpuIters *= 2; else if (gpuGroups < 8192) gpuGroups *= 2; }
    else if (ms > 120) { if (gpuGroups > 256) gpuGroups >>= 1; else if (gpuIters > 1) gpuIters >>= 1; }
  } catch (err) { postMessage({ ready: false, engine: 'gpu', error: err.message }); active = false; return; }
  setTimeout(gpuLoop, 0);
}
