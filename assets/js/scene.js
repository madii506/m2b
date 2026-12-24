// The hero: the chain of real Bitcoin blocks drawn as isometric blocks, and the next block forming from the proofs
// people mine. Proofs fly into it; when Bitcoin finds the block it locks and the whole chain moves down one link.
const C30 = Math.cos(Math.PI / 6), S30 = 0.5;
export function startScene(cv, { origin } = {}) {
  const ctx = cv.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 0, H = 0, L = 60, P0 = { x: 0, y: 0 }, step = { x: 0, y: 0 }, mobile = false;
  let past = [], forming = null, shift = 1, flash = 0, parts = [], sparks = [], last = 0, raf = 0, visible = true;
  const iso = (Q, x, y, z) => [Q.x + (x - z) * C30 * L, Q.y + (x + z) * S30 * L - y * L];
  function layout() {
    const r = cv.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    W = r.width; H = r.height; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mobile = W < 700;
    if (mobile) { L = Math.min(52, W * 0.13); P0 = { x: W * 0.6, y: 64 }; step = { x: -L * 1.55, y: L * 0.92 }; }
    else { L = Math.max(54, Math.min(88, W * 0.06, H * 0.11)); P0 = { x: W * 0.77, y: H * 0.17 }; step = { x: -L * 0.62, y: L * 1.42 }; }
  }
  const slot = k => ({ x: P0.x + k * step.x, y: P0.y + k * step.y });
  function poly(pts, fill, stroke, dash) {
    ctx.beginPath(); ctx.moveTo(...pts[0]); for (let i = 1; i < pts.length; i++) ctx.lineTo(...pts[i]); ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.setLineDash(dash || []); ctx.strokeStyle = stroke; ctx.lineWidth = 1.2; ctx.stroke(); ctx.setLineDash([]); }
  }
  const faces = Q => ({
    top: [iso(Q, 0, 1, 0), iso(Q, 1, 1, 0), iso(Q, 1, 1, 1), iso(Q, 0, 1, 1)],
    left: [iso(Q, 0, 0, 1), iso(Q, 1, 0, 1), iso(Q, 1, 1, 1), iso(Q, 0, 1, 1)],
    right: [iso(Q, 1, 0, 0), iso(Q, 1, 1, 0), iso(Q, 1, 1, 1), iso(Q, 1, 0, 1)],
  });
  const centre = Q => iso(Q, 0.5, 0.5, 0.5);
  function cube(Q, a, b, label, sub, newest) {
    const F = faces(Q);
    ctx.globalAlpha = a;
    poly(F.right, `rgba(20,13,7,.96)`, null); poly(F.right, `rgba(0,0,0,.18)`, `rgba(247,147,26,${0.55 + b * 0.4})`);
    poly(F.left, `rgba(26,17,9,.96)`, null); poly(F.left, `rgba(247,147,26,${0.06 + b * 0.1})`, `rgba(247,147,26,${0.55 + b * 0.4})`);
    poly(F.top, `rgba(34,22,11,.97)`, null); poly(F.top, `rgba(247,147,26,${0.14 + b * 0.24})`, `rgba(255,196,110,${0.6 + b * 0.4})`);
    const t = iso(Q, 0.5, 1, 0.5);
    ctx.fillStyle = newest ? 'rgba(255,236,210,.96)' : 'rgba(244,239,232,.82)'; ctx.font = `600 ${Math.round(L * 0.19)}px M, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, t[0], t[1]);
    if (sub && !mobile) { const s = iso(Q, 1, 0.5, 0); ctx.textAlign = 'left'; ctx.font = `500 11.5px M, monospace`; ctx.fillStyle = 'rgba(170,160,149,.9)'; ctx.fillText(sub, s[0] + 12, s[1]); }
    ctx.globalAlpha = 1;
  }
  function formingCube(Q, a, fill) {
    const F = faces(Q), f = Math.max(0.04, Math.min(1, fill));
    ctx.globalAlpha = a;
    const lift = (A, B, D, C) => [A, B, [B[0] + (C[0] - B[0]) * f, B[1] + (C[1] - B[1]) * f], [A[0] + (D[0] - A[0]) * f, A[1] + (D[1] - A[1]) * f]];
    const l = F.left, r = F.right;
    poly(lift(l[0], l[1], l[3], l[2]), `rgba(247,147,26,${0.2 + flash * 0.6})`, null);
    poly(lift(r[3], r[0], r[2], r[1]), `rgba(196,108,16,${0.22 + flash * 0.6})`, null);
    const glow = 0.55 + 0.45 * Math.sin(performance.now() / 420);
    for (const k of ['right', 'left', 'top']) poly(F[k], null, `rgba(255,214,160,${0.45 + 0.35 * glow + flash * 0.5})`, [4, 5]);
    const t = iso(Q, 0.5, 1, 0.5);
    ctx.fillStyle = 'rgba(255,214,160,.95)'; ctx.font = `600 ${Math.round(L * 0.19)}px M, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(forming ? forming.label : '', t[0], t[1]);
    ctx.globalAlpha = 1;
  }
  function link(A, B, a) {
    const p = iso(A, 0.5, 0, 0.5), q = iso(B, 0.5, 1, 0.5);
    ctx.globalAlpha = a; ctx.setLineDash([2, 5]); ctx.strokeStyle = 'rgba(247,147,26,.6)'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
  }
  function spawn(mine) {
    if (!forming) return;
    const Q = slot(0), c = centre(Q);
    let o = mine && origin ? origin() : null;
    if (!o) o = mobile ? { x: Math.random() * W, y: H * (0.15 + Math.random() * 0.15) } : { x: W * (0.4 + Math.random() * 0.25), y: H * (0.55 + Math.random() * 0.5) };
    const cx = mine && !mobile ? c[0] - 60 + Math.random() * 80 : (o.x + c[0]) / 2 + (Math.random() - 0.5) * 220;
    const cy = mine && !mobile ? o.y + Math.random() * 50 : Math.min(o.y, c[1]) - 60 - Math.random() * 120;
    parts.push({ x0: o.x, y0: o.y, x1: c[0], y1: c[1], cx, cy, t: 0, dur: 1.0 + Math.random() * 0.8, mine });
    if (parts.length > 120) parts.shift();
  }
  function burst(x, y, n, mine) { for (let i = 0; i < n; i++) { const a = Math.random() * 6.28, v = 30 + Math.random() * 120; sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0.5 + Math.random() * 0.6, mine }); } }
  function draw(ts) {
    const dt = Math.min(0.08, (ts - last) / 1000 || 0.03); last = ts;
    ctx.clearRect(0, 0, W, H);
    if (shift < 1) shift = Math.min(1, shift + dt / 1.1);
    const e = shift < 1 ? 1 - Math.pow(1 - shift, 3) : 1;
    flash = Math.max(0, flash - dt * 0.9);
    const n = Math.min(past.length, mobile ? 3 : 6);
    // links first, then blocks from the oldest (back) to the newest (front)
    for (let i = n - 1; i >= 0; i--) {
      const kA = i + e, A = slot(kA), B = slot(kA + 1), a = Math.max(0, Math.min(1, 1.25 - kA / (n + 0.5)));
      if (i < n - 1) link(A, B, a * 0.9);
    }
    if (forming && past.length) link(slot(0), slot(e), e);
    for (let i = n - 1; i >= 0; i--) {
      const k = i + e, Q = slot(k), a = Math.max(0, Math.min(1, 1.25 - k / (n + 0.5)));
      const b = past[i];
      cube(Q, a, i === 0 ? 0.6 + flash * 0.4 : 0.15, String(b.height), b.sub, i === 0);
    }
    if (forming) {
      const fill = Math.min(0.96, (Date.now() / 1000 - forming.t0) / 600);
      formingCube(slot(0), shift < 1 ? e : 1, fill);
    }
    // proofs in flight
    for (const p of parts) {
      p.t += dt / p.dur;
      const u = Math.min(1, p.t), x = (1 - u) * (1 - u) * p.x0 + 2 * (1 - u) * u * p.cx + u * u * p.x1, y = (1 - u) * (1 - u) * p.y0 + 2 * (1 - u) * u * p.cy + u * u * p.y1;
      for (let k = 0; k < 6; k++) {
        const w = Math.max(0, u - k * 0.03), xx = (1 - w) * (1 - w) * p.x0 + 2 * (1 - w) * w * p.cx + w * w * p.x1, yy = (1 - w) * (1 - w) * p.y0 + 2 * (1 - w) * w * p.cy + w * w * p.y1;
        ctx.fillStyle = p.mine ? `rgba(255,${206 - k * 12},${130 - k * 14},${(1 - k / 6) * 0.95})` : `rgba(247,147,26,${(1 - k / 6) * 0.5})`;
        const s = p.mine ? 3 : 2.2; ctx.fillRect(xx - s / 2, yy - s / 2, s, s);
      }
      if (p.t >= 1 && !p.done) { p.done = true; burst(x, y, p.mine ? 10 : 3, p.mine); }
    }
    parts = parts.filter(p => p.t < 1);
    for (const s of sparks) { s.life -= dt; s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 40 * dt; ctx.fillStyle = s.mine ? `rgba(255,214,160,${Math.max(0, s.life)})` : `rgba(247,147,26,${Math.max(0, s.life) * 0.6})`; ctx.fillRect(s.x, s.y, 2, 2); }
    sparks = sparks.filter(s => s.life > 0);
  }
  function loop(ts) {
    if (document.hidden || !visible) { raf = 0; return; }
    if (ts - last >= 33) draw(ts);
    raf = requestAnimationFrame(loop);
  }
  const kick = () => { if (!raf && !reduced) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  new IntersectionObserver(es => { visible = es[0].isIntersecting; if (visible) kick(); }).observe(cv);
  document.addEventListener('visibilitychange', kick);
  addEventListener('resize', () => { layout(); if (reduced) draw(performance.now()); });
  layout();
  if (reduced) draw(performance.now()); else kick();
  let idle = setInterval(() => { if (!reduced && Math.random() < 0.5) spawn(false); }, 700);
  return {
    // newest first: [{ height, t, sub }] — the real Bitcoin blocks already found
    setChain(list, tipT) {
      const first = !past.length;
      past = list.slice(0, 7);
      forming = { label: String(past[0].height + 1), t0: tipT || past[0].t };
      if (first) shift = 1;
      if (reduced) draw(performance.now());
    },
    found(list) {
      past = list.slice(0, 7); forming = { label: String(past[0].height + 1), t0: past[0].t };
      shift = 0; flash = 1;
      const c = centre(slot(0)); burst(c[0], c[1], 40, true);
      if (reduced) draw(performance.now());
      const r = cv.getBoundingClientRect();
      return { x: r.left + c[0], y: r.top + c[1] };
    },
    proof(mine) { if (!reduced) spawn(mine); },
    formingPoint() { const r = cv.getBoundingClientRect(), c = centre(slot(0)); return { x: r.left + c[0], y: r.top + c[1] }; },
  };
}
