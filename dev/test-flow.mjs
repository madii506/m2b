// End to end against the local doubles: mine proofs for a round, Bitcoin finds the next block, the real keeper seals the
// round, credits Bitcoin addresses, pays them through the 1Click double, records the delivery; then a refund, a busy slot.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
const PORT = 8997, H = `http://127.0.0.1:${PORT}`;
const srv = spawn('node', ['dev/server.mjs'], { env: { ...process.env, PORT: String(PORT), MOCK_KEEPER: '1', MOCK_KEEPER_SOL: '2.2' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(r => srv.stdout.once('data', r));
const get = async p => { const r = await fetch(H + p); const j = await r.json(); if (r.status >= 400) throw new Error(p + ': ' + JSON.stringify(j)); return j; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  const cfg = await get('/api/m2b?a=cfg');
  const h = cfg.round.h; console.log('tip', cfg.tip.height, 'round', h, 'D', cfg.round.d, 'keeper', cfg.keeper);
  const s = await get(`/dev/seed?n=18&h=${h}`); console.log('seeded', s);
  await sleep(900);
  const live = await get(`/api/m2b?a=board&h=${h}`); console.log('live board', live.proofs, 'proofs', live.miners, 'miners', live.points, 'points');
  assert.equal(live.proofs, 18); assert.equal(live.miners, 3);
  const wrong = await get(`/dev/seed?n=3&h=${h - 5}`);       // proofs that name an old round land outside its window
  await sleep(600);
  assert.equal((await get(`/api/m2b?a=board&h=${h}`)).proofs, 18);
  await sleep(8600);                                           // the API caches the newest proofs for 8 s
  // one proof verified in full
  const feed = await get('/api/m2b?a=feed'); const pr = await get(`/api/m2b?a=proof&sig=${feed.proofs.find(p => p.round === h).sig}`);
  assert.ok(pr.ok && pr.inside, 'proof verifies'); console.log('proof', pr.z, 'zeros, d', pr.d, 'inside', pr.inside);
  const old = await get(`/api/m2b?a=proof&sig=${feed.proofs.find(p => p.round === h - 5).sig}`); assert.equal(old.inside, false); assert.equal(old.ok, false);
  // Bitcoin finds the next block; the round closes; nothing is sealed until the window has passed
  await get(`/dev/block?t=${Math.floor(Date.now() / 1000)}`);
  const early = await get('/dev/keeper?ahead=30'); assert.equal(early.sealed.length, 0, 'not sealed while the window is open');
  const k1 = await get('/dev/keeper?ahead=200');
  console.log(k1.lines.join('\n'));
  assert.deepEqual(k1.sealed, [h]);
  await sleep(10500);                                          // the API caches the ledger for 10 s
  const b1 = await get(`/api/m2b?a=board&h=${h}`), due = b1.rows.filter(r => BigInt(r.credit) >= 200_000_000n).length;
  assert.ok(due >= 1); assert.equal(k1.paid.length, due, 'every address at or over the minimum is paid');
  await sleep(500);
  const k2 = await get('/dev/keeper?ahead=400'); console.log(k2.lines.join('\n'));
  assert.equal(k2.resolved.filter(x => x.status === 'PAID').length, due, 'every delivery recorded');
  await sleep(10500);
  const pays = await get('/api/m2b?a=payouts'); assert.equal(pays.payouts.length, due);
  const under = b1.rows.find(r => BigInt(r.credit) > 0n && BigInt(r.credit) < 200_000_000n);
  if (under) { const u = await get(`/api/m2b?a=addr&btc=${under.payout}`); assert.equal(u.balance, under.credit, 'a balance under the minimum waits'); } assert.ok(pays.payouts.every(p => p.status === 'PAID' && p.btcTx && Number(p.sats) > 0));
  const one = await get(`/api/m2b?a=addr&btc=${pays.payouts[0].to}`); assert.equal(one.balance, '0'); assert.ok(BigInt(one.paid) > 0n);
  const rounds = await get('/api/m2b?a=rounds'); assert.equal(rounds.rounds[0].h, h); assert.ok(BigInt(rounds.rounds[0].pot) > 0n);
  const sealedBoard = await get(`/api/m2b?a=board&h=${h}`); assert.equal(sealedBoard.live, false); assert.equal(sealedBoard.rows.length, 3);
  const credited = sealedBoard.rows.reduce((a, r) => a + BigInt(r.credit), 0n); assert.ok(credited <= BigInt(sealedBoard.pot));
  console.log('sealed pot', sealedBoard.pot, 'credited', credited.toString(), 'paid', pays.totals.paid, 'sats', pays.totals.sats);
  // a refund: the balance comes back
  await get('/dev/refund?on=1'); await get('/dev/fees?sol=0.6');
  const cfg2 = await get('/api/m2b?a=cfg'); await get(`/dev/seed?n=6&h=${cfg2.round.h}&addr=bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3`);
  await sleep(700); await get(`/dev/block?t=${Math.floor(Date.now() / 1000)}`);
  const k3 = await get('/dev/keeper?ahead=600'); console.log(k3.lines.join('\n')); assert.deepEqual(k3.sealed, [cfg2.round.h]); assert.equal(k3.paid.length, 1);
  await sleep(500);
  const k4 = await get('/dev/keeper?ahead=800'); console.log(k4.lines.join('\n')); assert.equal(k4.resolved[0].status, 'REFUNDED');
  await sleep(10500);
  const back = await get('/api/m2b?a=addr&btc=bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3'); assert.ok(BigInt(back.balance) > 0n, 'refunded balance is back');
  console.log('refunded balance', back.balance, 'keeper balance', k4.keeperBalance);
  // two runs at once: one holds the slot, the other stands down
  const [r1, r2] = await Promise.all([get('/dev/keeper?ahead=1000'), get('/dev/keeper?ahead=1000')]);
  assert.ok([r1.state, r2.state].includes('busy'), 'a second run in the same slot stands down');
  console.log('FLOW OK');
} finally { srv.kill(); }
