// Local world for M2B: the static site, the REAL api/m2b.js and api/_keeper.js, and doubles for everything they talk to
// (the sandbox cannot reach Solana, Bitcoin explorers or NEAR Intents):
//   /rpc/testnet, /rpc/mainnet     Solana RPC doubles (signatures verified, fees and rent charged)
//   /mock-mempool/api/v1/blocks     a Bitcoin chain double; /dev/block adds a block
//   /oneclick/v0/...                a NEAR Intents 1Click double: quote -> deposit address, SOL in -> "BTC" out
//   /dev/fund?a=&sol=               testnet SOL for a miner (stands in for the faucet)
//   /dev/seed?n=&h=                 mines n real proofs for round h from a few local miners
//   /dev/fees?sol=                  creator fees arriving in the keeper wallet
//   /dev/keeper?ahead=S             runs the real keeper once, as if S seconds later
//   /dev/refund?on=1                the 1Click double refunds instead of delivering
//   PORT=8996 M2B_DIFFICULTY=16 MOCK_KEEPER=1 node dev/server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { cluster } from './mockrpc.mjs';
import * as F from '../assets/js/m2bfmt.js';
import { prover, zerosW } from '../assets/js/sha.js';
const require = createRequire(import.meta.url);
const nacl = require('./nacl.cjs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8996), HOST = `http://127.0.0.1:${PORT}`;
Object.assign(process.env, {
  TESTNET_RPC: `${HOST}/rpc/testnet`, MAINNET_RPC: `${HOST}/rpc/mainnet`, M2B_BROWSER_RPC: '/rpc/testnet',
  M2B_BTC_API: `${HOST}/mock-mempool/api`, M2B_BROWSER_BTC: '/mock-mempool/api', ONECLICK_BASE: `${HOST}/oneclick`,
  M2B_LEDGER_DIR: process.env.M2B_LEDGER_DIR || `/tmp/m2b-dev-${PORT}`,
  M2B_AI_GATEWAY: `${HOST}/mock-gateway/v1/chat/completions`, AI_GATEWAY_API_KEY: 'dev',
});
process.env.M2B_DIFFICULTY ||= '16';
process.env.M2B_D_MIN ||= '14';
fs.rmSync(process.env.M2B_LEDGER_DIR, { recursive: true, force: true });
const testnet = cluster('testnet', { airdrop: process.env.MOCK_AIRDROP === '1', slot0: 380_000_000 });
const mainnet = cluster('mainnet', { slot0: 389_000_000, heightLag: 22_000_000, version: '3.0.11' });

// ---- the keeper wallet on the mainnet double
let keeper = null;
if (process.env.MOCK_KEEPER === '1') {
  keeper = nacl.sign.keyPair();
  process.env.M2B_KEEPER_KEY = F.b58encode(keeper.secretKey);
  process.env.DRY = process.env.DRY || '0';
  mainnet.fund(F.b58encode(keeper.publicKey), Number(process.env.MOCK_KEEPER_SOL || 0.3) * 1e9);
}

// ---- Bitcoin double: blocks every few minutes in the past, the tip a few minutes ago
const btc = [], POOLS = ['Foundry USA', 'AntPool', 'ViaBTC', 'F2Pool', 'MARA Pool', 'SpiderPool', 'SECPOOL'];
{
  const now = Math.floor(Date.now() / 1000), H0 = 981_440;
  for (let i = 0; i < 20; i++) btc.push({ id: crypto.createHash('sha256').update('btc' + i).digest('hex'), height: H0 + i, timestamp: now - (19 - i) * 540 - 240, difficulty: 135.6e12, tx_count: 2400 + ((i * 397) % 1800), size: 1_200_000 + ((i * 91_000) % 600_000), extras: { pool: { name: POOLS[i % POOLS.length] }, reward: 312_500_000 + ((i * 1_300_000) % 12_000_000) } });
}
const addBlock = t => { const last = btc[btc.length - 1], i = btc.length; btc.push({ id: crypto.createHash('sha256').update('btc' + (last.height + 1) + ':' + t).digest('hex'), height: last.height + 1, timestamp: t, difficulty: last.difficulty, tx_count: 3100, size: 1_540_000, extras: { pool: { name: POOLS[i % POOLS.length] }, reward: 323_000_000 } }); return btc[btc.length - 1]; };
const blocksFrom = h => btc.filter(b => b.height <= h).slice(-15).reverse();

// ---- NEAR Intents 1Click double
const quotes = new Map(); let refundMode = false;
function oneclick(req, body) {
  const u = new URL(req.url, HOST);
  if (u.pathname.endsWith('/v0/quote')) {
    const q = JSON.parse(body);
    if (!F.btcAddress(q.recipient)) return [400, { message: 'invalid recipient' }];
    if (BigInt(q.amount) < 67_456_152n) return [400, { message: 'Amount is too low for bridge, try at least 67456152' }];
    const sats = String(Math.floor(Number(q.amount) * 0.000107));        // about 0.2 SOL -> 21,400 sats
    const dep = q.dry ? undefined : F.b58encode(crypto.randomBytes(32));
    if (dep) quotes.set(dep, { ...q, sats, refund: refundMode, at: Date.now() });
    return [201, { quote: { amountIn: q.amount, amountOut: sats, minAmountOut: String(Math.floor(sats * 0.99)), amountInUsd: (Number(q.amount) / 1e9 * 61.4).toFixed(4), amountOutUsd: (sats * 0.000493).toFixed(4), timeEstimate: 465, deadline: new Date(Date.now() + 3 * 86400e3).toISOString(), depositAddress: dep }, signature: 'ed25519:mock' }];
  }
  if (u.pathname.endsWith('/v0/deposit/submit')) return [200, { ok: true }];
  if (u.pathname.endsWith('/v0/status')) {
    const dep = u.searchParams.get('depositAddress'), q = quotes.get(dep);
    if (!q) return [404, { message: 'deposit address not found' }];
    const got = mainnet.balances.get(dep) || 0;
    if (got < Number(q.amount)) return [200, { status: 'PENDING_DEPOSIT', swapDetails: { destinationChainTxHashes: [], originChainTxHashes: [] } }];
    if (q.refund) {
      if (!q.refunded) { mainnet.balances.set(dep, 0); mainnet.fund(q.refundTo, got - 2_000_000); q.refunded = String(got - 2_000_000); }
      return [200, { status: 'REFUNDED', swapDetails: { refundedAmount: q.refunded, refundReason: 'mock refund', destinationChainTxHashes: [] } }];
    }
    q.btcTx ||= crypto.randomBytes(32).toString('hex');
    return [200, { status: 'SUCCESS', swapDetails: { amountOut: q.sats, destinationChainTxHashes: [{ hash: q.btcTx, explorerUrl: '' }], originChainTxHashes: [] } }];
  }
  return [404, { message: 'no such route' }];
}

// ---- miners for /dev/seed
const ADDRS = ['bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'];
const miners = ADDRS.map(() => nacl.sign.keyPair());
async function seed(n, h, D, addrs = ADDRS) {
  let made = 0;
  for (let i = 0; i < n; i++) {
    const k = i % addrs.length === addrs.length - 1 && i % 2 ? 0 : i % addrs.length, kp = miners[k % miners.length], payout = addrs[k], miner = F.b58encode(kp.publicKey);
    if (!testnet.balances.has(miner)) testnet.fund(miner, 1e9);
    const bh = testnet.hashAt(testnet.height()), C = F.b58decode(bh), run = prover(C, F.payoutBytes(payout));
    const hi = crypto.randomBytes(4).readUInt32LE();
    for (let lo = 0; ; lo++) {
      const z = zerosW(run(lo, hi));
      if (z >= D) { testnet.submit(F.proofTx(miner, C, F.memoText(h, payout, F.nonceBytes(lo, hi), z, bh), m => nacl.sign.detached(m, kp.secretKey))); made++; break; }
    }
  }
  return made;
}

const { default: api } = await import('../api/m2b.js');
const { default: aiApi } = await import('../api/ai.js');
const { runKeeper } = await import('../api/_keeper.js');
const CSP = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')).headers[0].headers[0].value
  .replace('connect-src', `connect-src ${HOST}`);
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.txt': 'text/plain', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json' };
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body, (k, v) => (typeof v === 'bigint' ? v.toString() : v))); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, HOST);
  let body = ''; for await (const c of req) body += c;
  try {
    if (u.pathname === '/rpc/testnet' || u.pathname === '/rpc/mainnet') return json(res, 200, await (u.pathname.endsWith('testnet') ? testnet : mainnet).handle(JSON.parse(body)));
    if (u.pathname === '/mock-mempool/api/v1/prices') return json(res, 200, { USD: 49526 });
    if (u.pathname === '/mock-mempool/api/v1/fees/recommended') return json(res, 200, { fastestFee: 6, halfHourFee: 5, hourFee: 4 });
    if (u.pathname === '/mock-mempool/api/v1/mining/hashrate/3d') return json(res, 200, { currentHashrate: 8.494e20, currentDifficulty: 1.3468e14 });
    if (u.pathname === '/mock-mempool/api/v1/difficulty-adjustment') return json(res, 200, { progressPercent: 82.7, difficultyChange: -6.15, remainingBlocks: 348 });
    if (u.pathname === '/mock-mempool/api/mempool') return json(res, 200, { count: 98672 });
    if (u.pathname.startsWith('/mock-mempool/api/v1/blocks')) {
      const h = u.pathname.split('/').pop();
      return json(res, 200, blocksFrom(/^\d+$/.test(h) ? Number(h) : Infinity));
    }
    if (u.pathname.startsWith('/oneclick/')) { const [c, b] = oneclick(req, body); return json(res, c, b); }
    if (u.pathname === '/api/m2b') return api(Object.assign(req, { url: req.url }), res);
    if (u.pathname === '/api/ai') { try { req.body = JSON.parse(body || '{}'); } catch { req.body = {}; } return aiApi(req, res); }
    if (u.pathname === '/mock-gateway/v1/chat/completions') {
      const q = JSON.parse(body), sys = q.messages[0].content, last = q.messages[q.messages.length - 1].content, who = /You are (\w+)/.exec(sys)[1];
      return json(res, 200, { choices: [{ message: { role: 'assistant', content: `${who} here (local test answer). You asked: "${last.slice(0, 80)}". ${/Live numbers[^.]*\.[^.]*height ([\d,]+)/.exec(sys) ? 'The tip I was given is block ' + /height ([\d,]+)/.exec(sys)[1] + '.' : ''}` } }] });
    }
    if (u.pathname === '/dev/block') return json(res, 200, addBlock(Number(u.searchParams.get('t')) || Math.floor(Date.now() / 1000)));
    if (u.pathname === '/dev/fund') { testnet.fund(u.searchParams.get('a'), Number(u.searchParams.get('sol') || 1) * 1e9); return json(res, 200, { ok: true }); }
    if (u.pathname === '/dev/fees') { mainnet.fund(F.b58encode(keeper.publicKey), Number(u.searchParams.get('sol') || 0.5) * 1e9); return json(res, 200, { balance: mainnet.balances.get(F.b58encode(keeper.publicKey)) }); }
    if (u.pathname === '/dev/refund') { refundMode = u.searchParams.get('on') === '1'; return json(res, 200, { refundMode }); }
    if (u.pathname === '/dev/seed') {
      const cfg = await (await fetch(`${HOST}/api/m2b?a=cfg`)).json();
      const h = Number(u.searchParams.get('h')) || cfg.round.h, D = Number(u.searchParams.get('d')) || cfg.round.d;
      const addrs = u.searchParams.get('addr') ? u.searchParams.get('addr').split(',') : ADDRS;
      return json(res, 200, { made: await seed(Number(u.searchParams.get('n') || 12), h, D, addrs), h, D });
    }
    if (u.pathname === '/dev/keeper') {
      const ahead = Number(u.searchParams.get('ahead') || 0);
      const out = await runKeeper({ now: Math.floor(Date.now() / 1000) + ahead, log: () => {} });
      return json(res, 200, { ...out, keeperBalance: keeper ? mainnet.balances.get(F.b58encode(keeper.publicKey)) : null });
    }
    if (u.pathname === '/dev/state') return json(res, 200, { tip: btc[btc.length - 1], keeper: keeper && F.b58encode(keeper.publicKey), keeperBalance: keeper && mainnet.balances.get(F.b58encode(keeper.publicKey)), ledger: fs.existsSync(process.env.M2B_LEDGER_DIR) ? process.env.M2B_LEDGER_DIR : null });
    // static files (clean URLs like Vercel)
    let p = decodeURIComponent(u.pathname); if (p.endsWith('/')) p += 'index.html';
    let f = path.join(ROOT, p); if (!path.extname(f) && fs.existsSync(f + '.html')) f += '.html';
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory() || /\/(api|dev|node_modules)\//.test(f.slice(ROOT.length))) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'content-security-policy': CSP, 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { json(res, 500, { error: e.message, stack: e.stack.split('\n').slice(0, 4) }); }
}).listen(PORT, () => console.log(`m2b dev on ${HOST}${keeper ? ' · keeper ' + F.b58encode(keeper.publicKey) : ''}`));
