import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const H = 'http://127.0.0.1:8996', OUT = '/tmp/claude-0/s/000115185238/scratchpad/m2b3';
const b = await chromium.launch({ args: ['--no-sandbox'] }); const errors = [];
for (const [w, h] of [[1400, 900], [390, 844]]) {
  const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage(); p.on('pageerror', e => errors.push(e.message));
  await p.goto(H + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(2200);
  await p.screenshot({ path: `${OUT}/hero-${w}.jpg`, quality: 82 });
  await p.fill('#btc', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'); await p.click('#go'); await p.waitForTimeout(7000);
  await p.screenshot({ path: `${OUT}/hero-mining-${w}.jpg`, quality: 82 });
  const st = await p.evaluate(() => ({ btn: document.querySelector('#go').textContent.trim(), on: document.querySelector('#go').classList.contains('on'), msg: document.querySelector('#rigMsg').textContent }));
  await p.click('#go'); await p.waitForTimeout(500);
  const st2 = await p.evaluate(() => ({ btn: document.querySelector('#go').textContent.trim(), msg: document.querySelector('#rigMsg').textContent }));
  console.log(w, JSON.stringify(st), JSON.stringify(st2));
}
console.log('errors', JSON.stringify(errors)); await b.close();
