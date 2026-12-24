// The browser miner: a testnet key made here, the faucet, the challenge, the workers, and the proof transactions.
// The Bitcoin payout address is only ever read; nothing on mainnet or on Bitcoin is signed in this browser.
import * as F from './m2bfmt.js';
import { hex, zeros } from './sha.js';
import { rpc, b64 } from './rpc.js';

const KEY = 'm2b:testnet-key', PAYOUT = 'm2b:payout', THREADS = 'm2b:threads';
const MIN_BALANCE = 2_000_000;   // lamports: the 890,880 rent floor plus room for ~220 proofs at 5,000 each
const AIRDROP = 1_000_000_000;   // 1 testnet SOL per faucet request
const REFRESH = 30_000;          // a fresh blockhash every 30 s; one stays valid for ~150 blocks
const STALE = 55_000;            // a proof mined on an older blockhash is not sent
const sleep = ms => new Promise(r => setTimeout(r, ms));
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

export function readableError(e) {
  const m = String((e && (e.data && e.data.logs ? e.message + ' ' + e.data.logs.join(' ') : e.message)) || e);
  if (/no record of a prior credit|insufficient funds/i.test(m)) return 'The testnet key has no SOL left for fees.';
  if (/blockhash not found|block height exceeded/i.test(m)) return 'The challenge expired before the proof landed.';
  if (/429|rate/i.test(m)) return 'The testnet RPC is rate-limiting this browser.';
  if (/already been processed/i.test(m)) return 'Testnet already has this proof.';
  return m.length > 140 ? m.slice(0, 140) + '…' : m;
}

export class Miner extends EventTarget {
  constructor({ rpcUrl, difficulty }) {
    super();
    this.url = rpcUrl; this.D = difficulty;
    this.workers = []; this.threads = Math.max(1, Math.min(16, Number(store.get(THREADS)) || Math.max(1, (navigator.hardwareConcurrency || 4) - 1)));
    this.jobs = new Map(); this.job = 0; this.seq = 0;
    this.running = false; this.state = 'idle';
    this.total = 0; this.samples = []; this.best = 0; this.bestHash = ''; this.lastHash = ''; this.nonce = 0;
    this.queue = []; this.inflight = 0; this.pending = new Map(); this.proofs = [];
    this.balance = null; this.lastAirdrop = 0; this.payout = store.get(PAYOUT) || '';
    this.poller = null; this.refreshing = false;
    this.gpuOn = store.get('m2b:gpu') === '1' && 'gpu' in navigator; this.round = null; this.gpuWorker = null; this.engine = { cpu: null, gpu: null };
    this.split = { cpu: [], gpu: [] };
  }
  setGpu(on) {
    this.gpuOn = !!on && 'gpu' in navigator; store.set('m2b:gpu', this.gpuOn ? '1' : '0');
    if (this.running && this.state === 'mining') this.spawn();
    this.emit('engine', this.engine);
  }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  say(text, kind = 'info') { this.emit('log', { text, kind, t: Date.now() }); }
  setState(s) { this.state = s; this.emit('state', s); }

  get key() {
    if (this.kp) return this.kp;
    const saved = store.get(KEY);
    if (saved && /^[0-9a-f]{128}$/.test(saved)) {
      const sk = new Uint8Array(saved.match(/../g).map(h => parseInt(h, 16)));
      this.kp = window.nacl.sign.keyPair.fromSecretKey(sk);
    } else {
      this.kp = window.nacl.sign.keyPair();
      store.set(KEY, hex(this.kp.secretKey));
    }
    return this.kp;
  }
  get address() { return F.b58encode(this.key.publicKey); }
  hasKey() { return !!store.get(KEY); }
  setPayout(a) { const n = F.btcAddress(a); this.payout = n || String(a || '').trim(); if (n) store.set(PAYOUT, n); }
  // the Bitcoin block the proofs are mined after; a new block starts a new job at once
  setRound(h) { if (h && h !== this.round) { this.round = h; if (this.running && this.state === 'mining') this.newChallenge().catch(() => {}); this.emit('round', h); } }
  setThreads(n) {
    this.threads = Math.max(1, Math.min(16, n | 0)); store.set(THREADS, String(this.threads));
    if (this.running && this.state === 'mining') this.spawn();
    this.emit('threads', this.threads);
  }
  setDifficulty(D) { if (D !== this.D) { this.D = D; if (this.running && this.state === 'mining') this.newChallenge().catch(() => {}); } }

  async getBalance() {
    const r = await rpc(this.url, 'getBalance', [this.address, { commitment: 'confirmed' }]);
    this.balance = r.value; this.emit('balance', r.value); return r.value;
  }
  async airdrop() {
    this.lastAirdrop = Date.now();
    this.say('Asking the testnet faucet for 1 SOL…');
    const sig = await rpc(this.url, 'requestAirdrop', [this.address, AIRDROP, { commitment: 'confirmed' }], { timeout: 20000 });
    for (let i = 0; i < 40 && this.running; i++) {
      await sleep(1000);
      const st = await rpc(this.url, 'getSignatureStatuses', [[sig]]).catch(() => null);
      const s = st && st.value && st.value[0];
      if (s && s.err) throw new Error('The faucet transaction failed.');
      if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) { this.say('Faucet paid 1 testnet SOL.', 'ok'); return sig; }
    }
    return sig;
  }
  async fund() {
    let bal = await this.getBalance();
    if (bal >= MIN_BALANCE) return bal;
    try { await this.airdrop(); bal = await this.getBalance(); }
    catch (e) { this.say(readableError(e), 'warn'); }
    if (bal >= MIN_BALANCE) return bal;
    this.setState('needfunds');
    this.emit('needfunds', { address: this.address });
    while (this.running) {
      await sleep(5000);
      bal = await this.getBalance().catch(() => bal);
      if (bal >= MIN_BALANCE) { this.say('Testnet SOL arrived.', 'ok'); return bal; }
    }
    return bal;
  }

  async start() {
    if (this.running) return;
    if (!F.btcAddress(this.payout)) throw new Error('Paste the Bitcoin address that should be paid.');
    if (!this.round) throw new Error('Waiting for the Bitcoin block height.');
    this.running = true; void this.key; this.setState('funding');
    try {
      await this.fund();
      if (!this.running) return;
      await this.newChallenge();
      this.spawn();
      this.setState('mining');
      this.say(`Mining with ${this.threads} thread${this.threads > 1 ? 's' : ''} at difficulty ${this.D}.`);
      clearInterval(this.poller); this.poller = setInterval(() => this.tick(), 2500);
    } catch (e) {
      this.say(readableError(e), 'warn'); this.stop();
    }
  }
  stop() {
    this.running = false;
    for (const w of this.workers) { w.postMessage({ cmd: 'stop' }); w.terminate(); }
    if (this.gpuWorker) { this.gpuWorker.terminate(); this.gpuWorker = null; }
    this.workers = []; this.samples = []; this.split = { cpu: [], gpu: [] }; this.lanes = new Map(); clearInterval(this.poller); this.poller = null;
    this.setState('idle'); this.emit('rate', 0);
  }

  async newChallenge() {
    const r = await rpc(this.url, 'getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const job = ++this.seq;
    this.jobs.set(job, { blockhash: r.value.blockhash, bytes: F.b58decode(r.value.blockhash), lastValid: r.value.lastValidBlockHeight, slot: r.context.slot, t: Date.now(), payout: this.payout, payoutBytes: F.payoutBytes(this.payout), round: this.round, D: this.D });
    for (const [k, v] of this.jobs) if (Date.now() - v.t > 120_000) this.jobs.delete(k);
    this.job = job;
    this.post();
    this.emit('challenge', this.jobs.get(job));
  }
  post() {
    const j = this.jobs.get(this.job); if (!j) return;
    const payout = j.payoutBytes, hi = new Uint32Array(this.workers.length + 1);
    crypto.getRandomValues(hi);
    this.workers.forEach((w, i) => w.postMessage({ cmd: 'start', challenge: j.bytes, payout, hi: hi[i], D: j.D, job: this.job, engine: 'cpu', quiet: !!this.engine.cpu }));
    if (this.gpuWorker) this.gpuWorker.postMessage({ cmd: 'start', challenge: j.bytes, payout, hi: hi[this.workers.length], D: j.D, job: this.job, engine: 'gpu' });
  }
  spawn() {
    while (this.workers.length > this.threads) this.workers.pop().terminate();
    while (this.workers.length < this.threads) {
      const w = new Worker(new URL('./miner-worker.js', import.meta.url), { type: 'module' });
      w.kind = 'cpu'; w.idx = this.workers.length; w.onmessage = e => this.onWorker(e.data, 'cpu', w.idx);
      w.onerror = e => this.say('A mining thread stopped: ' + (e.message || 'worker error'), 'warn');
      this.workers.push(w);
    }
    if (this.gpuOn && !this.gpuWorker) {
      const w = new Worker(new URL('./miner-worker.js', import.meta.url), { type: 'module' });
      w.kind = 'gpu'; w.idx = 'gpu'; w.onmessage = e => this.onWorker(e.data, 'gpu', 'gpu');
      w.onerror = () => this.gpuFail('the GPU thread stopped');
      this.gpuWorker = w; this.engine.gpu = { state: 'testing' }; this.emit('engine', this.engine);
    } else if (!this.gpuOn && this.gpuWorker) { this.gpuWorker.terminate(); this.gpuWorker = null; this.engine.gpu = null; this.split.gpu = []; this.emit('engine', this.engine); }
    this.post();
  }
  gpuFail(reason) {
    if (this.gpuWorker) { this.gpuWorker.terminate(); this.gpuWorker = null; }
    this.gpuOn = false; this.engine.gpu = { state: 'off', error: reason }; this.split.gpu = [];
    this.say('GPU mining is off: ' + reason, 'warn'); this.emit('engine', this.engine);
  }
  onWorker(m, kind = 'cpu', idx = 0) {
    if (m.ready !== undefined) {
      if (kind === 'gpu') { if (m.ready) { this.engine.gpu = { state: 'on', detail: m.detail }; this.say('GPU passed its self-test and is mining.', 'ok'); } else return this.gpuFail(m.error || 'unavailable'); }
      else this.engine.cpu = { state: 'on', engine: m.engine, detail: m.detail };
      this.emit('engine', this.engine); return;
    }
    if (m.found) return this.onFound(m.job, m.found, kind);
    const now = performance.now();
    this.total += m.n; this.samples.push([now, m.n]);
    while (this.samples.length && now - this.samples[0][0] > 3000) this.samples.shift();
    const sp = this.split[kind]; sp.push([now, m.n]); while (sp.length && now - sp[0][0] > 3000) sp.shift();
    const lane = (this.lanes ||= new Map()).get(idx) || []; lane.push([now, m.n]); while (lane.length && now - lane[0][0] > 3000) lane.shift(); this.lanes.set(idx, lane);
    if (m.best > this.best) { this.best = m.best; this.bestHash = m.bestHash; this.emit('best', { z: m.best, hash: m.bestHash }); }
    this.lastHash = m.lastHash; this.nonce = m.lo; this.nonceHi = m.hi;
    const j = this.jobs.get(this.job);
    if (j && Date.now() - j.t > REFRESH && !this.refreshing && this.running) {
      this.refreshing = true;
      this.newChallenge().catch(e => this.say(readableError(e), 'warn')).finally(() => { this.refreshing = false; });
    }
  }
  laneRates() {
    const out = [], now = performance.now();
    for (const [k, S] of this.lanes || []) { if (k !== 'gpu' && (k >= this.workers.length)) continue; if (k === 'gpu' && !this.gpuWorker) continue; if (S.length < 2) continue; out.push({ k, rate: S.slice(1).reduce((a, s) => a + s[1], 0) / ((now - S[0][0]) / 1000) }); }
    return out.sort((a, b) => (a.k === 'gpu') - (b.k === 'gpu') || a.k - b.k);
  }
  rate(kind) {
    const S = kind ? this.split[kind] : this.samples;
    if (S.length < 2) return 0;
    const span = (performance.now() - S[0][0]) / 1000;
    const n = S.slice(1).reduce((a, s) => a + s[1], 0);
    return span > 0.2 ? n / span : 0;
  }

  onFound(job, f, kind = 'cpu') {
    const j = this.jobs.get(job);
    if (!j || !this.running) return;
    if (Date.now() - j.t > STALE) return;
    const nonce = F.nonceBytes(f.lo, f.hi);
    const check = F.proofHash(j.bytes, j.payoutBytes, nonce);                 // never sign a proof this thread did not see
    if (zeros(check) !== f.z || hex(check) !== f.hash) { this.say(`A ${kind.toUpperCase()} result failed the re-check and was dropped.`, 'warn'); return; }
    const memo = F.memoText(j.round, j.payout, nonce, f.z, j.blockhash);
    const raw = F.proofTx(this.address, j.bytes, memo, m => window.nacl.sign.detached(m, this.key.secretKey));
    const p = { kind, sig: F.b58encode(raw.subarray(1, 65)), z: f.z, points: F.points(f.z, j.D), hash: f.hash, nonce: hex(nonce), challenge: j.blockhash, payout: j.payout, memo, raw, size: raw.length, state: 'signed', t: Date.now(), round: j.round };
    this.proofs.unshift(p); if (this.proofs.length > 200) this.proofs.pop();
    this.queue.push(p); this.emit('proof', p); this.pump();
  }
  pump() {
    if (this.queue.length > 24) { this.queue.sort((a, b) => b.points - a.points || b.t - a.t); for (const p of this.queue.splice(24)) { p.state = 'skipped'; p.error = 'the RPC could not keep up; higher proofs went first'; this.emit('proof', p); } }
    while (this.queue.length && this.inflight < 3) {
      const p = this.queue.shift();
      if (Date.now() - p.t > STALE) { p.state = 'expired'; this.emit('proof', p); continue; }
      this.inflight++;
      this.send(p).finally(() => { this.inflight--; this.pump(); });
    }
  }
  async send(p) {
    try {
      await rpc(this.url, 'sendTransaction', [b64(p.raw), { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 5 }]);
      p.state = 'sent'; p.sentAt = Date.now(); this.pending.set(p.sig, p);
    } catch (e) {
      p.state = 'failed'; p.error = readableError(e);
      if (/no SOL left/.test(p.error) && this.running && Date.now() - this.lastAirdrop > 60_000) this.refill();
    }
    this.emit('proof', p);
  }
  async refill() {
    try { await this.airdrop(); await this.getBalance(); } catch (e) { this.say(readableError(e), 'warn'); this.emit('needfunds', { address: this.address }); }
  }
  async tick() {
    const sigs = [...this.pending.keys()].slice(0, 200);
    if (sigs.length) {
      const st = await rpc(this.url, 'getSignatureStatuses', [sigs]).catch(() => null);
      if (st) st.value.forEach((s, i) => {
        const p = this.pending.get(sigs[i]); if (!p) return;
        if (s && s.err) { p.state = 'failed'; p.error = 'Testnet rejected it: ' + JSON.stringify(s.err); this.pending.delete(p.sig); this.emit('proof', p); }
        else if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) { p.state = 'confirmed'; p.slot = s.slot; p.confAt = Date.now(); this.pending.delete(p.sig); this.emit('proof', p); }
        else if (Date.now() - p.t > 90_000) { p.state = 'expired'; this.pending.delete(p.sig); this.emit('proof', p); }
      });
    }
    if (this.running && Math.random() < 0.15) {
      const bal = await this.getBalance().catch(() => null);
      if (bal !== null && bal < MIN_BALANCE && Date.now() - this.lastAirdrop > 60_000) this.refill();
    }
  }
}
