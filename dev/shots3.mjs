// The clocks and Mine AI sections, plus a whole-page error and overflow check at 1400 and 390.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const H = 'http://127.0.0.1:8996', OUT = '/tmp/claude-0/s/000115185238/scratchpad/m2b2';
const b = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
const ov = async pg => pg.evaluate(() => { const vw = document.documentElement.clientWidth, bad = []; document.querySelectorAll('body *').forEach(el => { if (el.closest('.tape') || el.closest('.nav nav') || el.closest('.miners') || ['bg', 'chaincv'].includes(el.id) || el.classList.contains('grain')) return; const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 1 || r.left < -1)) bad.push(el.tagName + '.' + el.className + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); }); return bad.slice(0, 8); });
for (const [w, h] of [[1400, 900], [390, 844]]) {
  const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage();
  p.on('pageerror', e => errors.push(`${w} ${e.message}`)); p.on('console', m => { if (m.type() === 'error') errors.push(`${w} console ${m.text()}`); });
  await p.goto(H + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(2500);
  const go = async id => { await p.evaluate(i => { const el = document.getElementById(i); window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 92); }, id); await p.waitForTimeout(1500); };
  await go('clocks'); await p.screenshot({ path: `${OUT}/s-clocks-${w}.jpg`, quality: 82 });
  await go('ai'); await p.click('#aiSugg button'); await p.waitForTimeout(400);
  const typing = await p.evaluate(() => !!document.querySelector('#aiLog .typing'));
  await p.waitForTimeout(1500);
  await p.click('.who[data-who="kernel"]'); await p.fill('#aiIn', 'What is a mining pool?'); await p.click('#aiForm .btn'); await p.waitForTimeout(1500);
  await p.click('.who[data-who="gen"]'); await p.waitForTimeout(300);
  await p.screenshot({ path: `${OUT}/t-ai-${w}.jpg`, quality: 82 });
  const st = await p.evaluate(() => ({ msgs: document.querySelectorAll('#aiLog .msg').length, last: [...document.querySelectorAll('#aiLog .msg')].pop().textContent.slice(0, 90), halv: document.querySelector('#cHalvTxt').textContent.slice(0, 120), diff: document.querySelector('#cDiff').textContent }));
  console.log(w, 'typing shown', typing, JSON.stringify(st), 'overflow', JSON.stringify(await ov(p)));
}
console.log('errors', JSON.stringify(errors.slice(0, 6)));
await b.close();
