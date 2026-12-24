// The redesigned page: every section at 1400 and the key ones at 390, while mining, then after a block and a payout.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const H = 'http://127.0.0.1:8996', OUT = '/tmp/claude-0/s/000115185238/scratchpad/m2b2';
fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ args: ['--no-sandbox', '--enable-unsafe-webgpu'] });
const errors = [];
const g = async u => (await fetch(H + u)).json();
const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
const p = await ctx.newPage();
p.on('pageerror', e => errors.push('1400 ' + e.message)); p.on('console', m => { if (m.type() === 'error') errors.push('1400 console ' + m.text()); });
await p.goto(H + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(2500);
await p.screenshot({ path: `${OUT}/a-hero.jpg`, quality: 82 });
await p.fill('#btc', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'); await p.click('.gen');
await g('/dev/seed?n=40');
await p.waitForTimeout(9000);
await p.screenshot({ path: `${OUT}/b-hero-mining.jpg`, quality: 82 });
const shot = async (id, name, extra = 0) => { await p.evaluate(([i, e]) => { const el = document.getElementById(i); window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 92 + e); }, [id, extra]); await p.waitForTimeout(1400); await p.screenshot({ path: `${OUT}/${name}.jpg`, quality: 82 }); };
await shot('rig', 'c-rig'); await shot('block', 'd-block'); await shot('chain', 'e-chain');
// a block, a seal and a payout
await p.click('.gen');
await g(`/dev/block?t=${Math.floor(Date.now() / 1000)}`);
await g('/dev/keeper?ahead=200'); await p.waitForTimeout(400); await g('/dev/keeper?ahead=260');
await p.waitForTimeout(16000);
await shot('chain', 'f-chain-after');
await shot('payouts', 'g-payouts');
await p.fill('#lookIn', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'); await p.click('#look .btn'); await p.waitForTimeout(1500);
await shot('payouts', 'h-payouts-look');
await shot('verify', 'i-verify'); await p.click('#vNewest'); await p.waitForTimeout(2500); await p.screenshot({ path: `${OUT}/j-verify-done.jpg`, quality: 82 });
await p.click('#vFlip'); await p.waitForTimeout(600); await p.screenshot({ path: `${OUT}/k-verify-flip.jpg`, quality: 82 });
await shot('how', 'l-how'); await shot('faq', 'm-faq');
const info = await p.evaluate(() => ({ tape: document.querySelector('#tape').textContent.slice(0, 260), spine: document.querySelectorAll('#spine .link').length, sealed: document.querySelectorAll('#spine .pill.ok').length, pays: document.querySelectorAll('.pcard').length,
  checks: [...document.querySelectorAll('#vChecks .pill')].map(x => x.textContent).join(' | ').slice(0, 300) }));
console.log(JSON.stringify(info, null, 1));
const ov = async pg => pg.evaluate(() => { const vw = document.documentElement.clientWidth, bad = []; document.querySelectorAll('body *').forEach(el => { if (el.closest('.tape') || el.closest('.nav nav') || ['bg', 'chaincv'].includes(el.id) || el.classList.contains('grain')) return; const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 1 || r.left < -1)) bad.push(el.tagName + '.' + el.className + ' ' + Math.round(r.left) + '..' + Math.round(r.right)); }); return bad.slice(0, 8); });
console.log('overflow 1400', JSON.stringify(await ov(p)));
const m = await (await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 })).newPage();
m.on('pageerror', e => errors.push('390 ' + e.message));
await m.goto(H + '/', { waitUntil: 'networkidle' }); await m.waitForTimeout(2500);
await m.screenshot({ path: `${OUT}/n-m-hero.jpg`, quality: 82 });
for (const [id, name] of [['rig', 'o-m-rig'], ['block', 'p-m-block'], ['chain', 'q-m-chain'], ['payouts', 'r-m-payouts']]) { await m.evaluate(i => { const el = document.getElementById(i); window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 88); }, id); await m.waitForTimeout(1200); await m.screenshot({ path: `${OUT}/${name}.jpg`, quality: 82 }); }
console.log('overflow 390', JSON.stringify(await ov(m)));
console.log('errors', JSON.stringify(errors.slice(0, 8)));
await b.close();
