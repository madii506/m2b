// Whole page after the copy and motion pass: top, every section, both widths, errors and overflow.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const H = 'http://127.0.0.1:8996', OUT = '/tmp/claude-0/s/000115185238/scratchpad/m2b3';
import fs from 'node:fs'; fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
const ov = async pg => pg.evaluate(() => { const vw = document.documentElement.clientWidth, bad = []; document.querySelectorAll('body *').forEach(el => { if (el.closest('.nav nav') || el.closest('.miners') || ['bg', 'chaincv'].includes(el.id) || el.classList.contains('grain')) return; const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 1 || r.left < -1)) bad.push(el.tagName + '.' + el.className + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); }); return bad.slice(0, 8); });
for (const [w, h] of [[1400, 900], [390, 844]]) {
  const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage();
  p.on('pageerror', e => errors.push(`${w} ${e.message}`)); p.on('console', m => { if (m.type() === 'error') errors.push(`${w} console ${m.text()}`); });
  await p.goto(H + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(2600);
  await p.screenshot({ path: `${OUT}/${w}-0-top.jpg`, quality: 80 });
  let i = 1;
  for (const id of ['rig', 'block', 'chain', 'clocks', 'payouts', 'ai', 'verify', 'how', 'history', 'words', 'faq']) {
    await p.evaluate(x => { const el = document.getElementById(x); window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 70); }, id);
    await p.waitForTimeout(1300);
    if (w === 1400 || ['history', 'words', 'ai'].includes(id)) await p.screenshot({ path: `${OUT}/${w}-${String(i).padStart(2, '0')}-${id}.jpg`, quality: 80 });
    i++;
  }
  const st = await p.evaluate(() => ({ h2vis: document.querySelectorAll('h2.vis').length, h2: document.querySelectorAll('.sec h2').length, rvHidden: [...document.querySelectorAll('.rv')].filter(e => !e.classList.contains('vis')).length, net: document.querySelector('#netrow').textContent.slice(0, 120), tl: document.querySelector('#tlLeft').textContent }));
  console.log(w, JSON.stringify(st), 'overflow', JSON.stringify(await ov(p)));
}
console.log('errors', JSON.stringify(errors.slice(0, 6)));
await b.close();
