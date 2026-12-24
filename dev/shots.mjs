// Screenshots and a walk-through against the local world: PORT=8996 node dev/server.mjs first.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const H = process.env.H || 'http://127.0.0.1:8996', OUT = process.env.OUT || '/tmp/claude-0/s/000115185238/scratchpad/m2b';
import fs from 'node:fs'; fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ args: ['--no-sandbox'] });
const errors = [];
async function page(w, h) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(`${w}: ${e.message}`));
  p.on('console', m => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) errors.push(`${w} console: ${m.text()}`); });
  await p.goto(H + '/', { waitUntil: 'networkidle' });
  return p;
}
const p = await page(1400, 900);
await p.waitForTimeout(1500);
await p.screenshot({ path: `${OUT}/d-hero.jpg`, quality: 80 });
// mine
await p.fill('#btc', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq');
await p.click('.gen');
await p.waitForTimeout(9000);
const live = await p.evaluate(() => ({ msg: document.querySelector('#rigMsg').textContent, rate: document.querySelector('#rate').textContent, proofs: document.querySelector('#myProofs').textContent, funds: !document.querySelector('#funds').hidden }));
console.log('mining', JSON.stringify(live));
await p.screenshot({ path: `${OUT}/d-mining.jpg`, quality: 80 });
await p.waitForTimeout(11000);
await p.evaluate(() => document.querySelector('#round').scrollIntoView());
await p.waitForTimeout(800);
await p.screenshot({ path: `${OUT}/d-round.jpg`, quality: 80 });
const board = await p.evaluate(() => ({ rows: document.querySelectorAll('#board tbody tr').length, me: !!document.querySelector('#board tr.me'), proofs: document.querySelector('#rProofs').textContent }));
console.log('board', JSON.stringify(board));
// overflow check at both widths
async function overflow(pg) { return pg.evaluate(() => { const vw = document.documentElement.clientWidth, bad = [];
  document.querySelectorAll('body *').forEach(el => { if (el.closest('.table-wrap') || el.closest('.nav nav') || el.id === 'chipc' || el.id === 'dust') return; const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 1 || r.left < -1)) bad.push(el.tagName + '.' + el.className + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); });
  return bad.slice(0, 8); }); }
console.log('overflow 1400', JSON.stringify(await overflow(p)));
const m = await page(390, 844);
await m.waitForTimeout(1500);
await m.screenshot({ path: `${OUT}/m-hero.jpg`, quality: 80 });
console.log('overflow 390', JSON.stringify(await overflow(m)));
await m.evaluate(() => document.querySelector('#payouts').scrollIntoView());
await m.waitForTimeout(600);
await m.screenshot({ path: `${OUT}/m-payouts.jpg`, quality: 80 });
fs.writeFileSync(`${OUT}/errors.json`, JSON.stringify(errors, null, 1));
console.log('errors', errors.length, errors.slice(0, 5));
await b.close();
