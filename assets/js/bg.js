// The page background: falling trails of hash digits that re-roll as they fall, dust drifting through, and a
// shockwave across everything when Bitcoin finds a block. ~24 fps, paused when the tab is hidden.
export function startBg(cv) {
  const ctx = cv.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const CH = '0123456789abcdef', FS = 13, CW = 17;
  let W = 0, H = 0, cols = 0, trails = [], dust = [], shocks = [], last = 0, raf = 0;
  const rnd = (a, b) => a + Math.random() * (b - a);
  function trail(anywhere) {
    return { col: (Math.random() * cols) | 0, y: anywhere ? rnd(0, H) : rnd(-260, -20), v: rnd(26, 120), len: 6 + ((Math.random() * 20) | 0),
      chars: Array.from({ length: 28 }, () => CH[(Math.random() * 16) | 0]), a: rnd(0.09, 0.26), hot: 0 };
  }
  function mote(anywhere) { return { x: anywhere ? rnd(0, W) : -8, y: rnd(0, H), v: rnd(10, 38), a: rnd(0.1, 0.45), s: Math.random() < 0.85 ? 1.2 : 2.1, ph: rnd(0, 6.3) }; }
  function size() {
    const dpr = Math.min(1.5, devicePixelRatio || 1);
    W = innerWidth; H = innerHeight; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cols = Math.ceil(W / CW);
    trails = Array.from({ length: Math.round(cols * (W < 700 ? 0.2 : 0.3)) }, () => trail(true));
    dust = Array.from({ length: Math.round(Math.min(220, (W * H) / 8000)) }, () => mote(true));
  }
  function draw(ts) {
    const dt = Math.min(0.1, (ts - last) / 1000 || 0.04); last = ts;
    ctx.clearRect(0, 0, W, H);
    ctx.font = `500 ${FS}px M, ui-monospace, monospace`; ctx.textBaseline = 'top';
    for (const s of shocks) s.r += dt * Math.max(W, H) * 0.9;
    shocks = shocks.filter(s => s.r < Math.hypot(W, H) * 1.1);
    for (const s of shocks) {
      const t = s.r / Math.hypot(W, H);
      ctx.strokeStyle = `rgba(247,147,26,${0.32 * (1 - t)})`; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 7); ctx.stroke();
      ctx.strokeStyle = `rgba(255,214,160,${0.16 * (1 - t)})`; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r * 0.86, 0, 7); ctx.stroke();
    }
    for (const tr of trails) {
      tr.y += tr.v * dt * (1 + tr.hot * 2.5);
      tr.hot = Math.max(0, tr.hot - dt * 0.9);
      const x = tr.col * CW + 2;
      for (const s of shocks) { const d = Math.hypot(x - s.x, tr.y - s.y); if (Math.abs(d - s.r) < 40) tr.hot = 1; }
      for (let k = 0; k < tr.len; k++) {
        const y = tr.y - k * FS;
        if (y < -FS || y > H + FS) continue;
        if (Math.random() < 0.06) tr.chars[k] = CH[(Math.random() * 16) | 0];        // churn: the digits re-roll as they fall
        const f = 1 - k / tr.len, a = tr.a * Math.pow(f, 1.5) * (1 + tr.hot * 2.4);
        ctx.fillStyle = k === 0 ? `rgba(255,226,180,${Math.min(0.95, a * 2.6)})` : `rgba(247,147,26,${Math.min(0.8, a)})`;
        ctx.fillText(tr.chars[k], x, y);
      }
      if (tr.y - tr.len * FS > H) Object.assign(tr, trail(false));
    }
    for (const p of dust) {
      p.x += p.v * dt; p.y += Math.sin(ts / 1800 + p.ph) * 0.16;
      if (p.x > W + 8) Object.assign(p, mote(false));
      const f = Math.min(1, Math.max(0, p.x / W)), r = 240 + 7 * f, g = 228 - 81 * f, b = 214 - 188 * f;
      ctx.fillStyle = `rgba(${r | 0},${g | 0},${b | 0},${p.a * (0.3 + 0.7 * Math.sin(Math.PI * f))})`;
      ctx.fillRect(p.x, p.y, p.s, p.s);
    }
  }
  function loop(ts) {
    if (document.hidden) { raf = 0; return; }
    if (ts - last >= 41) draw(ts);
    raf = requestAnimationFrame(loop);
  }
  addEventListener('resize', size);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !raf && !reduced) { last = performance.now(); raf = requestAnimationFrame(loop); } });
  size();
  if (reduced) { draw(performance.now()); return { shock() {} }; }
  raf = requestAnimationFrame(loop);
  return { shock(x, y) { shocks.push({ x, y, r: 0 }); } };
}
