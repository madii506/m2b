// Docs: live numbers in the copy, and a Try button per endpoint that fetches the real thing.
const $ = s => document.querySelector(s);
const out = $('#out');
fetch('/api/m2b?a=cfg').then(r => r.json()).then(c => {
  document.querySelectorAll('.tagT').forEach(e => { e.textContent = c.tag; });
  document.querySelectorAll('.minPayTxt').forEach(e => { e.textContent = (Number(c.minPayout) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 3 }); });
  document.querySelectorAll('.try[data-u="board"]').forEach(b => { b.dataset.u = `/api/m2b?a=board&h=${c.round.h}`; });
}).catch(() => {});
document.querySelectorAll('.try').forEach(b => b.addEventListener('click', async () => {
  out.hidden = false; out.textContent = 'Fetching ' + b.dataset.u + ' …';
  const t = performance.now();
  try { const r = await fetch(b.dataset.u); const j = await r.json(); out.textContent = `${b.dataset.u}  ·  ${r.status}  ·  ${Math.round(performance.now() - t)} ms\n\n` + JSON.stringify(j, null, 2).slice(0, 4000); }
  catch (e) { out.textContent = 'Failed: ' + e.message; }
}));
const links = [...document.querySelectorAll('.toc a')], secs = links.map(a => document.querySelector(a.getAttribute('href')));
addEventListener('scroll', () => { let cur = secs[0]; for (const s of secs) if (s && s.getBoundingClientRect().top < 140) cur = s; links.forEach((a, i) => a.classList.toggle('on', secs[i] === cur)); }, { passive: true });
