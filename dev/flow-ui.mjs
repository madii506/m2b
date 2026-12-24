// The page through a whole round: mine, Bitcoin finds a block, the keeper seals and pays, the page shows it.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const H = process.env.H || 'http://127.0.0.1:8996', OUT = '/tmp/claude-0/s/000115185238/scratchpad/m2b';
const b = await chromium.launch({ args: ['--no-sandbox'] });
const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
const errors = []; p.on('pageerror', e => errors.push(e.message));
await p.goto(H + '/', { waitUntil: 'networkidle' });
await p.fill('#btc', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0');
await p.click('.gen');
await p.waitForTimeout(6000);
const g = async u => (await fetch(H + u)).json();
await g('/dev/seed?n=10');                                        // other miners in the same round
await p.waitForTimeout(3000);
await p.click('.gen');                                            // stop
await g(`/dev/block?t=${Math.floor(Date.now() / 1000)}`);         // Bitcoin finds the next block
await p.waitForTimeout(16500);                                    // the page sees it (15 s poll)
const roundAfter = await p.evaluate(() => document.querySelector('#tipH').textContent);
const k = await g('/dev/keeper?ahead=200'); console.log(k.lines.slice(0, 12).join('\n'));
await p.waitForTimeout(500); const k2 = await g('/dev/keeper?ahead=260'); console.log(k2.lines.filter(l => /delivered|payout/.test(l)).join('\n'));
await p.waitForTimeout(11000);
await p.evaluate(() => window.scrollTo(0, 0)); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(2500);
await p.evaluate(() => document.querySelector('#payouts').scrollIntoView()); await p.waitForTimeout(700);
await p.fill('#lookIn', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'); await p.click('#look .btn'); await p.waitForTimeout(1500);
await p.screenshot({ path: `${OUT}/f-payouts.jpg`, quality: 80 });
await p.evaluate(() => document.querySelector('#rounds').scrollIntoView()); await p.waitForTimeout(700);
await p.screenshot({ path: `${OUT}/f-rounds.jpg`, quality: 80 });
const s = await p.evaluate(() => ({ tip: document.querySelector('#tipH').textContent, pays: document.querySelectorAll('#pays tbody tr').length, delivered: document.querySelectorAll('#pays .pill.ok').length,
  sealed: document.querySelectorAll('#sealed tbody tr').length, bal: document.querySelector('#lBal').textContent, sats: document.querySelector('#lSats').textContent, note: document.querySelector('#lNote').textContent }));
console.log('page', roundAfter, JSON.stringify(s), 'errors', errors);
await b.close();
