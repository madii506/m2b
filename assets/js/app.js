// M2B page. Bitcoin numbers are read in this browser from mempool.space; rounds, proofs and payouts from /api/m2b.
import * as F from './m2bfmt.js';
import { sha256, zeros, hex, unhex } from './sha.js';
import { Miner, readableError } from './miner.js';
import { startBg } from './bg.js';
import { startScene } from './scene.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => (n === null || n === undefined || n === '' || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString('en-US'));
const solFmt = (l, d = 4) => (l === null || l === undefined ? '—' : (Number(l) / 1e9).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: d }));
const btcFmt = s => (s ? (Number(s) / 1e8).toLocaleString('en-US', { minimumFractionDigits: 5, maximumFractionDigits: 8 }) : '—');
const rateFmt = r => (r >= 1e9 ? (r / 1e9).toFixed(2) + ' G' : r >= 1e6 ? (r / 1e6).toFixed(1) + ' M' : r >= 1e3 ? (r / 1e3).toFixed(0) + ' k' : String(Math.round(r)));
const ago = t => { const s = Math.max(0, Math.floor(Date.now() / 1000 - t)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
const when = t => { const d = new Date(t * 1000).toISOString(); return d.slice(5, 10).replace('-', '/') + ' ' + d.slice(11, 16) + ' UTC'; };
const solscan = sig => `https://solscan.io/tx/${sig}`;
const testnetTx = sig => `https://explorer.solana.com/tx/${sig}?cluster=testnet`;
const btcTx = h => `https://mempool.space/tx/${h}`;
const btcAddrUrl = a => `https://mempool.space/address/${a}`;
const btcBlock = h => `https://mempool.space/block/${h}`;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const api = async (a, q = '') => { const r = await fetch(`/api/m2b?a=${a}${q}`, { cache: 'no-store' }); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };
let toastT;
function toast(text) { const t = $('#toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3400); }
async function copy(text, label) { try { await navigator.clipboard.writeText(text); toast(label || 'Copied'); } catch { toast('Copy failed'); } }
const PAL = ['#f7931a', '#ffc46e', '#e8d9c4', '#c9771a', '#ffe3b8', '#9c5d17', '#f2b25c', '#d8c3a5', '#b86a12', '#fff1dc'];

// numbers glide to their new value instead of jumping
function count(el, to, fmt = v => num(Math.round(v))) {
  if (!el) return;
  const from = Number(el.dataset.v || 0); el.dataset.v = String(to);
  if (reduced || !Number.isFinite(from) || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), d = 700;
  const step = t => { const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3); el.textContent = fmt(from + (to - from) * e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
const S = { cfg: null, blocks: [], tip: null, round: null, d: null, board: null, me: '', mine: { proofs: 0, best: 0, roundPoints: 0 }, rounds: [], net: {} };
const bg = startBg($('#bg'));
const scene = startScene($('#chaincv'), { origin: () => { const r = $('#go').getBoundingClientRect(), c = $('#chaincv').getBoundingClientRect(); return r.width ? { x: r.right + 10 - c.left, y: r.top + r.height / 2 - c.top } : null; } });

// ---------------------------------------------------------------- Bitcoin, read in this browser
const btcBase = () => (S.cfg && S.cfg.btc) || 'https://mempool.space/api';
async function btcGet(path) { const r = await fetch(btcBase() + path, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); }
async function readBlocks() {
  for (const b of [btcBase(), 'https://blockstream.info/api']) {
    try {
      const list = await (await fetch(`${b}${/mempool/.test(b) ? '/v1' : ''}/blocks`, { cache: 'no-store' })).json();
      if (Array.isArray(list) && list.length) return list.map(x => ({ height: x.height, hash: x.id, t: x.timestamp, tx: x.tx_count, size: x.size, pool: x.extras && x.extras.pool ? x.extras.pool.name : null, reward: x.extras ? x.extras.reward : null, fees: x.extras ? x.extras.totalFees : null }));
    } catch {}
  }
  return null;
}
async function readNet() {
  const get = p => btcGet(p).catch(() => null);
  const [prices, fees, hr, da, mp] = await Promise.all([get('/v1/prices'), get('/v1/fees/recommended'), get('/v1/mining/hashrate/3d'), get('/v1/difficulty-adjustment'), get('/mempool')]);
  S.net = { usd: prices && prices.USD, fee: fees && fees.fastestFee, hash: hr && hr.currentHashrate, diff: hr && hr.currentDifficulty, adj: da && da.difficultyChange, rem: da && da.remainingBlocks, mempool: mp && mp.count };
  renderTape(); renderClocks();
}
function subOf(b) { return `${b.pool || 'unknown pool'} · ${ago(b.t)} ago`; }
async function refreshBlocks() {
  const list = await readBlocks();
  if (!list) return;
  const fresh = S.tip && list[0].height > S.tip.height;
  S.blocks = list; S.tip = list[0];
  const chain = list.map(b => ({ height: b.height, t: b.t, sub: subOf(b) }));
  if (fresh) {
    const p = scene.found(chain); bg.shock(p.x, p.y);
    toast(`Bitcoin found block ${num(S.tip.height)}. Round ${num(S.tip.height)} starts.`);
    setTimeout(() => { loadCfg(); loadRounds(); }, 4000);
  } else scene.setChain(chain, S.tip.t);
  if (S.round !== S.tip.height) { S.round = S.tip.height; S.mine.roundPoints = 0; miner.setRound(S.round); loadBoard(); }
  $('#bH').textContent = num(S.round);
  renderSpine(); tickClock(); renderTape(); renderClocks();
}
function tickClock() {
  if (!S.tip) return;
  $('#formingTxt').textContent = `Round ${num(S.tip.height)} · Bitcoin block ${num(S.tip.height + 1)} not found yet · ${ago(S.tip.t)}`;
  $('#bMeta').textContent = `Each dot is a proof mined after Bitcoin block ${num(S.tip.height)}, ${ago(S.tip.t)} ago. The round closes when Bitcoin finds block ${num(S.tip.height + 1)}.`;
}

// ---------------------------------------------------------------- the live tape (real numbers only; anything that fails is left out)
function renderTape() {
  const n = S.net, items = [];
  if (n.usd) items.push(`BTC <b>$${num(n.usd)}</b>`);
  if (n.fee) items.push(`Next-block fee <b>${n.fee} sat/vB</b>`);
  if (n.hash) items.push(`Bitcoin hashrate <b>${(n.hash / 1e18).toFixed(0)} EH/s</b>`);
  if (n.adj !== null && n.adj !== undefined && n.rem) items.push(`Difficulty <b>${n.adj > 0 ? '+' : ''}${n.adj.toFixed(2)}%</b> in ${num(n.rem)} blocks`);
  if (n.mempool) items.push(`Mempool <b>${num(n.mempool)}</b> transactions`);
  const el = $('#netrow'); if (el) el.innerHTML = items.map(i => `<span>${i}</span>`).join('');
}

// ---------------------------------------------------------------- config (difficulty, keeper, minimum)
async function loadCfg() {
  try {
    const c = await api('cfg'); S.cfg = c;
    if (c.round.h === S.round || !S.round) { S.d = c.round.d; miner.setDifficulty(c.round.d); }
    const minSol = (Number(c.minPayout) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 3 });
    $('#minPay').textContent = minSol;
    if (miner.url !== c.rpc) miner.url = c.rpc;
    if (!S.tip) { S.tip = { ...c.tip }; }
    renderTape();
  } catch {}
}

// ---------------------------------------------------------------- the miner and the rig
const miner = new Miner({ rpcUrl: 'https://api.testnet.solana.com', difficulty: F.DIFFICULTY });
const go = $('#go'), btcIn = $('#btc'), msg = $('#rigMsg');
const setGo = on => { go.classList.toggle('on', on); go.querySelector('.go-t').textContent = on ? 'Stop mining' : 'Start mining'; };
function say(text, kind = '') { msg.textContent = text; msg.className = 'rig-msg ' + kind; }
function checkAddr(show = true) {
  const raw = btcIn.value.trim(), n = F.btcAddress(raw), k = $('#addrKind');
  btcIn.classList.toggle('bad', !!raw && !n && show);
  k.className = 'addr-kind ' + (n ? 'ok' : raw && show ? 'bad' : '');
  k.textContent = n ? { segwit: 'segwit ✓', taproot: 'taproot ✓', p2sh: 'p2sh ✓', legacy: 'legacy ✓' }[F.btcKind(n)] : raw && show ? 'not valid' : '';
  return n;
}
if (miner.payout && F.btcAddress(miner.payout)) { btcIn.value = miner.payout; checkAddr(); S.me = miner.payout; }
btcIn.addEventListener('input', () => { const n = checkAddr(false); if (n) { miner.setPayout(n); S.me = n; markMe(); } });
btcIn.addEventListener('blur', () => checkAddr(true));
$('#rigform').addEventListener('submit', async e => {
  e.preventDefault();
  if (!miner.running) {
    const n = checkAddr(true);
    if (!n) { say('Paste a Bitcoin address first: bc1…, 1… or 3….', 'warn'); btcIn.focus(); return; }
    if (!window.nacl) { say('The page is still loading. Try again in a second.', 'warn'); return; }
    btcIn.value = n; miner.setPayout(n); S.me = n; btcIn.disabled = true; markMe();
    if (S.round) miner.setRound(S.round);
    if (S.d) miner.setDifficulty(S.d);
    setGo(true); say('Starting…');
    try { await miner.start(); } catch (err) { say(readableError(err), 'warn'); }
    if (!miner.running) { setGo(false); btcIn.disabled = false; }
  } else {
    miner.stop(); btcIn.disabled = false; setGo(false); $('#funds').hidden = true;
    say(S.mine.proofs ? `Stopped. ${num(S.mine.proofs)} proofs from this browser so far.` : 'Stopped.');
  }
});
miner.addEventListener('state', e => {
  const s = e.detail;
  if (s === 'funding') say('Checking this browser’s testnet key for fee SOL…');
  if (s === 'mining') { $('#funds').hidden = true; say(`Mining with ${miner.threads} thread${miner.threads > 1 ? 's' : ''} at difficulty ${miner.D}.`, 'ok'); }
  if (s === 'idle') { setGo(false); btcIn.disabled = false; }
});
miner.addEventListener('needfunds', e => { $('#funds').hidden = false; $('#tkey').textContent = e.detail.address; say('Waiting for testnet SOL. The faucet button is below.', 'warn'); });
$('#copyKey').addEventListener('click', () => copy($('#tkey').textContent, 'Testnet key copied'));
miner.addEventListener('log', e => { if (e.detail.kind === 'warn') say(e.detail.text, 'warn'); });
miner.addEventListener('engine', e => {
  const c = e.detail && e.detail.cpu, g = e.detail && e.detail.gpu;
  $('#engine').textContent = [c ? (c.engine === 'simd' ? 'WASM SIMD' : c.engine || 'JS') : null, g && g.state === 'on' ? 'GPU' : null].filter(Boolean).join(' + ') || '—';
});
$('#threads').textContent = miner.threads;
const maxThreads = Math.max(1, Math.min(16, navigator.hardwareConcurrency || 4));
$('#thMinus').addEventListener('click', () => { miner.setThreads(Math.max(1, miner.threads - 1)); $('#threads').textContent = miner.threads; });
$('#thPlus').addEventListener('click', () => { miner.setThreads(Math.min(maxThreads, miner.threads + 1)); $('#threads').textContent = miner.threads; });
if ('gpu' in navigator) { $('#gpuRow').hidden = false; $('#gpu').checked = miner.gpuOn; $('#gpu').addEventListener('change', e => miner.setGpu(e.target.checked)); }
const proofCards = [];
miner.addEventListener('proof', e => {
  const p = e.detail;
  if (p.state === 'signed') {
    S.mine.proofs += 1; S.mine.best = Math.max(S.mine.best, p.z);
    if (p.round === S.round) S.mine.roundPoints += p.points;
    count($('#myProofs'), S.mine.proofs); $('#myBest').textContent = S.mine.best; count($('#myPoints'), S.mine.roundPoints);
    scene.proof(true);
    proofCards.unshift(p); proofCards.splice(8);
  }
  if (p.state === 'failed') say(p.error || 'A proof failed.', 'warn');
  renderProofs();
});
let proofT = 0;
function renderProofs() {
  if (proofT) return;
  proofT = setTimeout(() => {
    proofT = 0;
    $('#proofList').innerHTML = proofCards.map(p => `<li><span class="st ${p.state}">${p.state}</span><b>${p.z} zeros · ${num(p.points)} pt</b>round ${num(p.round)}<br><a href="${testnetTx(p.sig)}" target="_blank" rel="noopener">${esc(p.sig.slice(0, 10))}…</a></li>`).join('');
  }, 250);
}
// hash rate sparkline
const spark = $('#spark'), sctx = spark.getContext('2d'), rates = [];
function drawSpark() {
  const r = spark.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
  if (spark.width !== Math.round(r.width * dpr)) { spark.width = Math.round(r.width * dpr); spark.height = Math.round(r.height * dpr); }
  sctx.setTransform(dpr, 0, 0, dpr, 0, 0); sctx.clearRect(0, 0, r.width, r.height);
  const max = Math.max(1, ...rates), w = r.width, h = r.height, top = 84;
  sctx.strokeStyle = 'rgba(244,239,232,.06)'; sctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) { const y = top + ((h - top - 14) * i) / 4; sctx.beginPath(); sctx.moveTo(0, y); sctx.lineTo(w, y); sctx.stroke(); }
  if (rates.length > 1) {
    sctx.beginPath();
    rates.forEach((v, i) => { const x = (i / 59) * w, y = h - 14 - (v / max) * (h - top - 14); i ? sctx.lineTo(x, y) : sctx.moveTo(x, y); });
    sctx.strokeStyle = '#f7931a'; sctx.lineWidth = 2; sctx.stroke();
    sctx.lineTo(((rates.length - 1) / 59) * w, h); sctx.lineTo(0, h); sctx.closePath();
    const g = sctx.createLinearGradient(0, top, 0, h); g.addColorStop(0, 'rgba(247,147,26,.22)'); g.addColorStop(1, 'rgba(247,147,26,0)'); sctx.fillStyle = g; sctx.fill();
  }
}
setInterval(() => {
  const r = miner.running ? miner.rate() : 0;
  rates.push(r); if (rates.length > 60) rates.shift();
  $('#rate').textContent = rateFmt(r);
  drawSpark();
  if (S.board && S.board.points && S.mine.roundPoints) $('#myShare').textContent = Math.min(100, (100 * S.mine.roundPoints) / Math.max(S.board.points, S.mine.roundPoints)).toFixed(1) + '%';
}, 1000);

// ---------------------------------------------------------------- the round: the block filling up
const mx = $('#matrix'), mctx = mx.getContext('2d');
let dots = [], dotsDrawn = 0;
function colorOf(addr, i) { return addr === S.me ? '#f7931a' : PAL[(i % (PAL.length - 1)) + 1]; }
function buildDots(b) {
  const rows = b.rows, total = rows.reduce((a, r) => a + r.proofs, 0), cap = 1600, per = Math.max(1, Math.ceil(total / cap));
  const out = [];
  rows.forEach((r, i) => { const n = Math.max(1, Math.round(r.proofs / per)); for (let k = 0; k < n; k++) out.push({ c: colorOf(r.payout, i), me: r.payout === S.me }); });
  for (let i = out.length - 1; i > 0; i--) { const j = (Math.sin(i * 9301 + 49297) * 233280) % 1; const k = Math.floor(Math.abs(j) * (i + 1)); [out[i], out[k]] = [out[k], out[i]]; }
  return { list: out, per };
}
function drawMatrix(animate) {
  const r = mx.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
  mx.width = Math.round(r.width * dpr); mx.height = Math.round(r.height * dpr); mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cols = 50, rowsN = 32, gap = 2, cw = (r.width - 24) / cols, ch = (r.height - 24) / rowsN, s = Math.min(cw, ch) - gap;
  mctx.clearRect(0, 0, r.width, r.height);
  for (let i = 0; i < cols * rowsN; i++) {
    const x = 12 + (i % cols) * cw, y = 12 + (rowsN - 1 - Math.floor(i / cols)) * ch, d = dots[i];
    mctx.fillStyle = d ? d.c : 'rgba(244,239,232,.045)';
    mctx.globalAlpha = d ? (animate && i >= dotsDrawn ? 0.35 : 1) : 1;
    mctx.fillRect(x, y, s, s);
  }
  mctx.globalAlpha = 1;
}
let popT = 0;
function popIn(from) {
  clearInterval(popT); let i = from;
  if (reduced) { drawMatrix(false); dotsDrawn = dots.length; return; }
  popT = setInterval(() => { i = Math.min(dots.length, i + Math.max(4, Math.ceil((dots.length - from) / 30))); dotsDrawn = i; drawMatrix(true); if (i >= dots.length) { clearInterval(popT); drawMatrix(false); } }, 40);
}
function markMe() { document.querySelectorAll('#leaders li').forEach(li => li.classList.toggle('me', !!S.me && li.dataset.a === S.me)); }
async function loadBoard() {
  if (!S.round) return;
  try {
    const b = await api('board', `&h=${S.round}`);
    if (b.h !== S.round) return;
    const before = S.board && S.board.h === b.h ? S.board.proofs : 0;
    S.board = b;
    count($('#bProofs'), b.proofs); count($('#bMiners'), b.miners); count($('#bPoints'), b.points); $('#bD').textContent = b.d;
    if (S.d !== b.d) { S.d = b.d; miner.setDifficulty(b.d); }
    $('#matrixEmpty').hidden = b.proofs > 0;
    const built = buildDots(b); const prevLen = dots.length; dots = built.list.slice(0, 1600);
    popIn(before && b.proofs >= before ? Math.min(prevLen, dots.length) : 0);
    const total = b.points || 1;
    $('#leaders').innerHTML = b.rows.slice(0, 10).map((r, i) => `<li data-a="${esc(r.payout)}"><span class="a"><i style="background:${colorOf(r.payout, i)}"></i><a href="${btcAddrUrl(r.payout)}" target="_blank" rel="noopener">${esc(F.short(r.payout))}</a></span><span class="s">${((100 * r.points) / total).toFixed(1)}%</span><span class="bar"><i style="width:${(100 * r.points) / total}%"></i></span></li>`).join('');
    markMe();
    const mine = S.me && b.rows.find(r => r.payout === S.me);
    if (mine) { S.mine.roundPoints = Math.max(S.mine.roundPoints, mine.points); $('#myPoints').textContent = num(S.mine.roundPoints); $('#myShare').textContent = ((100 * mine.points) / total).toFixed(1) + '%'; }
    if (b.proofs > before && before) for (let i = 0; i < Math.min(8, b.proofs - before); i++) setTimeout(() => scene.proof(false), i * 120);
    renderTape();
  } catch {}
}
addEventListener('resize', () => drawMatrix(false));

// ---------------------------------------------------------------- the chain: each Bitcoin block beside its M2B round
const opened = new Set();
function renderSpine() {
  const byH = new Map(S.rounds.map(r => [r.h, r]));
  const keeperOn = S.cfg && S.cfg.keeper;
  $('#spine').innerHTML = S.blocks.slice(0, 12).map((b, i) => {
    const r = byH.get(b.height), live = i === 0;
    const btc = `<div class="card btc"><h4><a href="${btcBlock(b.height)}" target="_blank" rel="noopener">Block ${num(b.height)}</a></h4>
      <p><span class="k">mined by</span> ${esc(b.pool || 'an unknown pool')} · ${ago(b.t)} ago</p>
      <p>${num(b.tx)} transactions · ${(b.size / 1e6).toFixed(2)} MB${b.reward ? ` · reward ${(b.reward / 1e8).toFixed(3)} BTC` : ''}</p></div>`;
    let m2b;
    if (live) m2b = `<div class="card m2b none"><span class="pill or">mining now</span><h4>Round ${num(b.height)}</h4><p>${S.board && S.board.h === b.height ? `${num(S.board.proofs)} proofs · ${num(S.board.miners)} miners · difficulty ${S.board.d}` : 'Reading the round…'}</p><p class="k">closes when Bitcoin finds block ${num(b.height + 1)}</p></div>`;
    else if (r) m2b = `<div class="card m2b" data-h="${r.h}"><span class="pill ok">sealed</span><h4>Round ${num(r.h)}</h4><p>${num(r.proofs)} proofs · ${num(r.miners)} miners · pot ${solFmt(r.pot)} SOL</p><p><span class="k">difficulty ${r.d} → ${r.next} ·</span> ${r.seal ? `<a href="${solscan(r.seal)}" target="_blank" rel="noopener" class="mono">seal ${esc(r.seal.slice(0, 8))}…</a>` : ''}</p>${opened.has(r.h) ? '<div class="board" data-board="' + r.h + '">Reading the board…</div>' : ''}</div>`;
    else m2b = `<div class="card m2b none"><span class="pill">${keeperOn ? 'not sealed' : 'before launch'}</span><h4>Round ${num(b.height)}</h4><p>${keeperOn ? 'Not in the keeper’s ledger.' : 'The keeper starts sealing rounds at launch.'}</p></div>`;
    return `<div class="link${live ? ' live' : ''}">${btc}<span class="node"></span>${m2b}</div>`;
  }).join('');
  document.querySelectorAll('#spine .card.m2b[data-h]').forEach(c => c.addEventListener('click', e => { if (e.target.closest('a')) return; const h = Number(c.dataset.h); opened.has(h) ? opened.delete(h) : opened.add(h); renderSpine(); }));
  document.querySelectorAll('#spine [data-board]').forEach(async el => {
    try { const b = await api('board', `&h=${el.dataset.board}`); el.innerHTML = b.rows.slice(0, 8).map(r => `${esc(F.short(r.payout))} · ${num(r.points)} pt · ${solFmt(r.credit, 6)} SOL`).join('<br>') || 'No miners.'; } catch { el.textContent = 'The board could not be read.'; }
  });
  spineIO();
}
const lio = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('vis'); lio.unobserve(e.target); } }), { threshold: 0.15 });
function spineIO() { document.querySelectorAll('#spine .link:not(.vis)').forEach((el, i) => { if (reduced) el.classList.add('vis'); else { el.style.transitionDelay = `${(i % 6) * 0.05}s`; lio.observe(el); } }); }
async function loadRounds() { try { const j = await api('rounds', '&n=30'); S.rounds = j.rounds; renderSpine(); } catch {} }

// ---------------------------------------------------------------- payouts
(() => {
  const route = $('.route'), path = $('#routePath'), svg = route.querySelector('svg'), dots = [];
  for (let i = 0; i < 4; i++) { const d = document.createElement('span'); d.className = 'dot'; route.appendChild(d); dots.push(d); }
  const len = path.getTotalLength();
  function place(ts) {
    const r = svg.getBoundingClientRect(), sx = r.width / 900, sy = r.height / 120;
    dots.forEach((d, i) => { const f = ((ts / 3600) + i / dots.length) % 1, p = path.getPointAtLength(f * len); d.style.transform = `translate(${p.x * sx - 3.5}px, ${p.y * sy - 3.5}px)`; d.style.opacity = String(Math.sin(Math.PI * f)); });
    if (!reduced) requestAnimationFrame(place);
  }
  requestAnimationFrame(place);
})();
const pstatus = p => p.status === 'PAID' ? '<span class="pill ok">delivered</span>' : p.status === 'REFUNDED' ? '<span class="pill bad">refunded</span>' : p.status === 'SENDING' ? '<span class="pill warn">sending</span>' : `<span class="pill warn">${esc((p.state || 'swapping').toLowerCase().replace(/_/g, ' '))}</span>`;
async function loadPays() {
  try {
    const j = await api('payouts', '&n=12');
    const rows = [...j.pending, ...j.payouts];
    if (!rows.length) return;
    $('#payList').innerHTML = rows.map(p => `<div class="pcard"><span class="to"><a href="${btcAddrUrl(p.to)}" target="_blank" rel="noopener">${esc(F.short(p.to))}</a> ${pstatus(p)}</span>
      <span class="amt">${p.sats ? btcFmt(p.sats) + ' BTC' : p.quotedSats ? '≈ ' + btcFmt(p.quotedSats) + ' BTC' : '—'}</span>
      <span class="meta"><span>${solFmt(p.lamports)} SOL</span><span>${when(p.doneT || p.t)}</span>${p.sig ? `<a href="${solscan(p.sig)}" target="_blank" rel="noopener">Solana ${esc(p.sig.slice(0, 6))}…</a>` : ''}${p.btcTx ? `<a href="${btcTx(p.btcTx)}" target="_blank" rel="noopener">Bitcoin ${esc(p.btcTx.slice(0, 6))}…</a>` : ''}</span></div>`).join('');
  } catch {}
}
async function loadKeeper() {
  try {
    const k = await api('keeper');
    if (!k.keeper) { $('#tBal').textContent = '—'; $('#tLink').textContent = 'starts at launch'; $('#tOwed').textContent = '—'; $('#tRes').textContent = solFmt(k.reserve, 3); $('#tAvail').textContent = '—'; return; }
    $('#tBal').textContent = k.balance === null ? '—' : solFmt(k.balance) + ' SOL';
    const a = $('#tLink'); a.textContent = F.short(k.keeper); a.href = `https://solscan.io/account/${k.keeper}`;
    $('#tOwed').textContent = solFmt(k.owed) + ' SOL'; $('#tAddrs').textContent = `${num(k.addresses)} addresses have earned`;
    $('#tRes').textContent = solFmt(k.reserve, 3) + ' SOL';
    $('#tAvail').textContent = k.available === null ? '—' : solFmt(k.available) + ' SOL';
    $('#tUpd').textContent = k.updated ? `ledger written ${ago(Date.parse(k.updated) / 1000)} ago` : 'no ledger yet';
  } catch {}
}
async function loadTop() {
  try {
    const j = await api('top');
    if (!j.rows.length) return;
    $('#topList').innerHTML = j.rows.map(r => `<li><span class="a"><a href="${btcAddrUrl(r.a)}" target="_blank" rel="noopener">${esc(F.short(r.a))}</a></span><span class="e">${solFmt(r.earned)} SOL</span><span class="p">${num(r.sats)} sats paid</span></li>`).join('');
  } catch {}
}
$('#look').addEventListener('submit', async e => {
  e.preventDefault();
  const a = F.btcAddress($('#lookIn').value);
  if (!a) { toast('That is not a Bitcoin mainnet address'); return; }
  $('#lookIn').value = a;
  try {
    const j = await api('addr', `&btc=${encodeURIComponent(a)}`);
    $('#lookOut').hidden = false;
    $('#lBal').textContent = solFmt(j.balance, 6) + ' SOL'; $('#lEarned').textContent = solFmt(j.earned, 6) + ' SOL'; $('#lSats').textContent = num(j.sats) + ' sats'; $('#lLive').textContent = j.live ? num(j.live.points) + ' pt' : '—';
    const pct = Math.min(100, (100 * Number(j.balance)) / Number(j.minPayout));
    $('#lPct').textContent = pct.toFixed(0) + '%';
    requestAnimationFrame(() => { $('#ringArc').style.strokeDashoffset = String(326.7 * (1 - pct / 100)); });
    $('#lNote').textContent = j.pending.length ? 'A payout to this address is on its way.'
      : j.hold && j.hold.until * 1000 > Date.now() ? `The last payout was refunded by NEAR Intents; the next try is after ${new Date(j.hold.until * 1000).toUTCString().slice(17, 22)} UTC.`
      : Number(j.balance) > 0 ? `${pct.toFixed(0)}% of the way to the next payout.` : 'Nothing owed to this address right now.';
  } catch (err) { toast(err.message); }
});

// ---------------------------------------------------------------- verify a proof: the server's verdict, and the hash recomputed here
let vState = null;
function bitsOf(h) { const b = []; for (let i = 0; i < 6; i++) for (let k = 7; k >= 0; k--) b.push((h[i] >> k) & 1); return b; }
function showHash(h, D) {
  const z = zeros(h), hx = hex(h), zc = Math.floor(z / 4);
  $('#vHash').innerHTML = `<span class="z">${hx.slice(0, zc)}</span>${hx.slice(zc)}`;
  $('#vBits').innerHTML = bitsOf(h).map((v, i) => `<i class="${v === 0 && i < z ? 'z' : ''}${i === D - 1 ? ' cut' : ''}"></i>`).join('');
  return z;
}
async function verify(sig) {
  $('#vout').hidden = false; $('#vChecks').innerHTML = '<span class="pill">checking…</span>';
  try {
    const v = await api('proof', `&sig=${encodeURIComponent(sig)}`);
    if (!v.memo) { $('#vMemo').textContent = v.reason || 'Not an M2B proof.'; $('#vHash').textContent = '—'; $('#vBits').innerHTML = ''; $('#vChecks').innerHTML = `<span class="pill bad">${esc(v.reason || 'not a proof')}</span>`; return; }
    const m = F.parseMemo(v.memo);
    $('#vMemo').textContent = v.memo;
    const h = F.proofHash(F.b58decode(m.challenge), F.payoutBytes(m.payout), m.nonce), z = showHash(h, v.d || F.DIFFICULTY);
    vState = { m, d: v.d || F.DIFFICULTY };
    const checks = [
      ...(v.hash ? [[hex(h) === v.hash, 'browser hash = server hash']] : []), [z === m.z, `${z} zero bits, as the memo says`], [z >= vState.d, `difficulty ${vState.d} reached`],
      [v.inside, `landed inside round ${num(m.round)}'s window`], [v.ok, v.ok ? `counts: ${num(F.points(z, vState.d))} points` : `does not count${v.reason ? ': ' + v.reason : ''}`],
    ];
    $('#vChecks').innerHTML = checks.map(([ok, t]) => `<span class="pill ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗'} ${esc(t)}</span>`).join('') + ` <a class="pill" href="${testnetTx(sig)}" target="_blank" rel="noopener">open on the testnet explorer</a>`;
  } catch (e) { $('#vChecks').innerHTML = `<span class="pill bad">${esc(e.message)}</span>`; }
}
$('#vform').addEventListener('submit', e => { e.preventDefault(); const s = $('#vsig').value.trim(); if (s) verify(s); });
$('#vNewest').addEventListener('click', async () => {
  try { const j = await api('feed'); const p = j.proofs[0]; if (!p) { toast('No proofs on testnet yet'); return; } $('#vsig').value = p.sig; verify(p.sig); } catch { toast('The feed could not be read'); }
});
$('#vFlip').addEventListener('click', () => {
  if (!vState) return;
  const n = new Uint8Array(vState.m.nonce); n[0] ^= 1; vState.m.nonce = n;
  const h = F.proofHash(F.b58decode(vState.m.challenge), F.payoutBytes(vState.m.payout), n), z = showHash(h, vState.d);
  $('#vChecks').innerHTML = `<span class="pill ${z >= vState.d ? 'ok' : 'bad'}">${z >= vState.d ? '✓' : '✗'} with nonce ${hex(n)} the hash has ${z} zero bits: ${z >= vState.d ? 'still' : 'no longer'} a proof</span>`;
});

// ---------------------------------------------------------------- Bitcoin's clocks
function setArc(id, f) { $(id).style.strokeDashoffset = String(326.7 * (1 - Math.max(0, Math.min(1, f)))); }
function renderClocks() {
  if (!S.tip) return;
  const h = S.tip.height, since = Date.now() / 1000 - S.tip.t;
  $('#tlNow').textContent = num(h); $('#tlLeft').textContent = num((Math.floor(h / 210000) + 1) * 210000 - h);
  $('#cBlock').textContent = ago(S.tip.t); setArc('#cBlockArc', since / 600);
  $('#cBlockTxt').innerHTML = `Block <b>${num(h)}</b> was found ${ago(S.tip.t)} ago. Bitcoin aims for one every ten minutes; the next closes M2B round <b>${num(h)}</b>.`;
  const ep = h % 2016, left = 2016 - ep, n = S.net;
  $('#cDiff').textContent = `${((100 * ep) / 2016).toFixed(1)}%`; setArc('#cDiffArc', ep / 2016);
  $('#cDiffTxt').innerHTML = `<b>${num(left)}</b> blocks to the next adjustment${n.adj !== undefined && n.adj !== null ? `, now estimated at <b>${n.adj > 0 ? '+' : ''}${n.adj.toFixed(2)}%</b>` : ''}. Every 2,016 blocks Bitcoin retunes how hard a block is to find.`;
  const era = Math.floor(h / 210000), next = (era + 1) * 210000, hl = next - h, sub = 50 / 2 ** era, days = Math.round((hl * 10) / 1440);
  $('#cHalv').textContent = `${((100 * (h - era * 210000)) / 210000).toFixed(1)}%`; setArc('#cHalvArc', (h - era * 210000) / 210000);
  $('#cHalvTxt').innerHTML = `<b>${num(hl)}</b> blocks to the halving at block ${num(next)}, about ${num(days)} days at ten minutes a block. The subsidy goes from <b>${sub} BTC</b> to <b>${sub / 2} BTC</b>.`;
}

// ---------------------------------------------------------------- Mine AI: ask the old miners
const AI = {
  who: 'gen', logs: { gen: [], kernel: [], ace: [] }, busy: false,
  hello: {
    gen: 'Pull up a chair. Back in 2009 I left a beige desktop ticking away on "Generate coins", and a block paid 50 BTC. Ask me anything about Bitcoin.',
    kernel: 'Fans on full, kernels tuned. I mined on graphics cards when pools were new. What do you want to know about Bitcoin?',
    ace: 'ASICs, halvings, hashrate in the exahashes. I watched mining become an industry. Ask me about Bitcoin.',
  },
  sugg: {
    gen: ['What was mining like in 2009?', 'What is a nonce?', 'Why does Bitcoin need proof of work?'],
    kernel: ['Why did GPUs beat CPUs?', 'What is a mining pool?', 'How do I keep my coins safe?'],
    ace: ['When is the next halving?', 'How does difficulty adjust?', 'How is M2B different from real mining?'],
  },
};
const NAMES = { gen: 'Gen · CPU 2009', kernel: 'Kernel · GPU 2011', ace: 'Ace · ASIC 2013' };
function renderAI() {
  const log = $('#aiLog'), msgs = AI.logs[AI.who];
  log.innerHTML = `<div class="msg them"><i>${NAMES[AI.who]}</i>${esc(AI.hello[AI.who])}</div>` + msgs.map(m => m.role === 'user' ? `<div class="msg me">${esc(m.content)}</div>` : m.role === 'error' ? `<div class="msg err">${esc(m.content)}</div>` : `<div class="msg them"><i>${NAMES[AI.who]}</i>${esc(m.content)}</div>`).join('') + (AI.busy ? `<div class="msg them"><i>${NAMES[AI.who]}</i><span class="typing"><span></span><span></span><span></span></span></div>` : '');
  log.scrollTop = log.scrollHeight;
  $('#aiSugg').innerHTML = msgs.length ? '' : AI.sugg[AI.who].map(q => `<button type="button">${esc(q)}</button>`).join('');
  $('#aiSugg').querySelectorAll('button').forEach(b => b.addEventListener('click', () => ask(b.textContent)));
  document.querySelectorAll('.who').forEach(b => { const on = b.dataset.who === AI.who; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
}
async function ask(text) {
  text = String(text || '').trim(); if (!text || AI.busy) return;
  const who = AI.who, log = AI.logs[who];
  log.push({ role: 'user', content: text }); AI.busy = true; renderAI();
  try {
    const r = await fetch('/api/ai', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ who, messages: log.filter(m => m.role !== 'error').slice(-8) }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'The miners could not answer.');
    log.push({ role: 'assistant', content: j.reply });
  } catch (e) { log.push({ role: 'error', content: e.message }); }
  AI.busy = false; if (AI.who === who) renderAI();
}
document.querySelectorAll('.who').forEach(b => b.addEventListener('click', () => { AI.who = b.dataset.who; renderAI(); }));
$('#aiForm').addEventListener('submit', e => { e.preventDefault(); const v = $('#aiIn').value; $('#aiIn').value = ''; ask(v); });
renderAI();

// ---------------------------------------------------------------- how: the packet runs along the six steps
(() => {
  const nodes = [...document.querySelectorAll('.fnode')]; let i = 0;
  if (reduced) return;
  setInterval(() => { nodes.forEach((n, k) => n.classList.toggle('hot', k === i)); i = (i + 1) % nodes.length; }, 1100);
})();

// ---------------------------------------------------------------- smooth scroll, word-by-word headings, staggered lists, parallax
let lenis = null;
if (!reduced && matchMedia('(pointer: fine)').matches) {
  import('./vendor/lenis.mjs').then(({ default: Lenis }) => {
    lenis = new Lenis({ autoRaf: true, lerp: 0.09, smoothWheel: true });
    lenis.on('scroll', () => { spy(); parallax(); });
  }).catch(() => {});
}
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="#"]'); if (!a) return;
  const el = document.querySelector(a.getAttribute('href')); if (!el) return;
  e.preventDefault(); history.replaceState(null, '', a.getAttribute('href'));
  if (lenis) lenis.scrollTo(el, { offset: el.id === 'mine' ? -200 : -64, duration: 1.3 }); else el.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
});
document.querySelectorAll('.sec h2').forEach(h => {
  const walk = node => [...node.childNodes].forEach(n => {
    if (n.nodeType === 3) { const parts = n.textContent.split(/(\s+)/); const frag = document.createDocumentFragment(); parts.forEach(p => { if (!p) return; if (/^\s+$/.test(p)) frag.appendChild(document.createTextNode(p)); else { const w = document.createElement('span'); w.className = 'w'; const i = document.createElement('span'); i.textContent = p; w.appendChild(i); frag.appendChild(w); } }); n.replaceWith(frag); }
    else if (n.nodeType === 1 && !n.classList.contains('w')) walk(n);
  });
  walk(h);
  h.querySelectorAll('.w>span').forEach((s, i) => { s.style.transitionDelay = `${i * 0.05}s`; });
});
document.querySelectorAll('.notes li, .tl li, .gloss div, .flow .fnode, .clocks .dial').forEach(el => {
  const i = [...el.parentElement.children].indexOf(el); el.classList.add('rv'); el.style.setProperty('--d', `${Math.min(i, 10) * 0.06}s`);
});
const hio = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('vis'); e.target.querySelector('h2') && e.target.querySelector('h2').classList.add('vis'); hio.unobserve(e.target); } }), { threshold: 0.3 });
document.querySelectorAll('.sec .sh').forEach(el => hio.observe(el));
const copyEl = $('.scene-copy'), sceneCv = $('#chaincv');
function parallax() {
  if (reduced) return;
  const y = scrollY, h = innerHeight;
  if (y > h * 1.2) return;
  copyEl.style.transform = `translateY(${y * 0.12}px)`; copyEl.style.opacity = String(Math.max(0, 1 - y / (h * 0.9)));
  sceneCv.style.transform = `translateY(${y * 0.3}px)`;
}
addEventListener('scroll', parallax, { passive: true });

// ---------------------------------------------------------------- reveal and scroll-spy
const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('vis'); io.unobserve(e.target); } }), { threshold: 0.12 });
document.querySelectorAll('.rv').forEach(el => io.observe(el));
const links = [...document.querySelectorAll('.nav nav a[href^="#"]')], secs = links.map(a => document.querySelector(a.getAttribute('href')));
function spy() {
  let cur = secs[0];
  for (const s of secs) if (s && s.getBoundingClientRect().top < innerHeight * 0.35) cur = s;
  links.forEach((a, i) => a.classList.toggle('on', secs[i] === cur));
  document.querySelectorAll('.rv:not(.vis)').forEach(el => { if (el.getBoundingClientRect().top < innerHeight) el.classList.add('vis'); });
  document.querySelectorAll('.sec .sh:not(.vis)').forEach(el => { if (el.getBoundingClientRect().top < innerHeight * 0.9) { el.classList.add('vis'); const h = el.querySelector('h2'); if (h) h.classList.add('vis'); } });
}
addEventListener('scroll', spy, { passive: true }); addEventListener('hashchange', spy);

// ---------------------------------------------------------------- network proofs fly into the forming block
let seen = new Set();
async function loadFeed() {
  try {
    const j = await api('feed');
    const fresh = j.proofs.filter(p => !seen.has(p.sig) && p.payout !== S.me);
    if (seen.size) fresh.slice(0, 14).forEach((p, i) => setTimeout(() => scene.proof(false), i * 110));
    seen = new Set(j.proofs.map(p => p.sig));
  } catch {}
}

async function boot() {
  await loadCfg();
  await refreshBlocks();
  readNet(); loadBoard(); loadRounds(); loadPays(); loadKeeper(); loadTop(); loadFeed(); spy(); drawSpark(); drawMatrix(false);
  setInterval(tickClock, 1000);
  setInterval(renderClocks, 5000);
  setInterval(refreshBlocks, 15000);
  setInterval(() => { if (!document.hidden) readNet(); }, 60000);
  setInterval(loadCfg, 30000);
  setInterval(() => { if (!document.hidden) loadBoard(); }, 8000);
  setInterval(() => { if (!document.hidden) loadFeed(); }, 10000);
  setInterval(() => { if (!document.hidden) { loadPays(); loadRounds(); loadKeeper(); loadTop(); } }, 30000);
  setInterval(() => { if (!document.hidden) renderSpine(); }, 60000);
}
boot();
