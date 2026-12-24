import * as F from '../assets/js/m2bfmt.js';
import { hex, zeros } from '../assets/js/sha.js';
import assert from 'node:assert/strict';
const ok = [
  ['bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'],
  ['BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'],
  ['bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3', 'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3'],
  ['bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'],
  ['1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'],
  ['3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'],
  ['  bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq ', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'],
];
const bad = ['bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdr', 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 'bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs', 'bC1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
  '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb', 'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn', '9pyEz2HRLXpNQE7grx7Z41eBZE2moQc2UvyM5pRAwJwR', '', 'hello',
  'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj1'];
for (const [a, n] of ok) assert.equal(F.btcAddress(a), n, a);
for (const a of bad) assert.equal(F.btcAddress(a), null, a);
// a proof round trip at a low difficulty
const addr = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', bh = '9zrUHnA1nCByPksy3aL8tQ47vqdaG2vnFs4HrxgcZj4F';
const C = F.b58decode(bh), P = F.payoutBytes(addr);
let found = null;
for (let lo = 0; lo < 5e6 && !found; lo++) { const n = F.nonceBytes(lo, 7), h = F.proofHash(C, P, n), z = zeros(h); if (z >= 14) found = { n, z, h }; }
const memo = F.memoText(981444, addr, found.n, found.z, bh);
const c = F.checkMemo(memo, 14);
assert.ok(c && c.round === 981444 && c.payout === addr && c.z === found.z && c.hash === hex(found.h), 'memo check');
assert.equal(F.checkMemo(memo.replace('981444', '981445'), 14).round, 981445);
assert.equal(F.checkMemo(memo, found.z + 1), null);
assert.equal(F.parseMemo(memo.replace(addr, addr.toUpperCase())), null, 'uppercase bech32 in a memo is refused (canonical form only)');
console.log('memo', memo.length, 'bytes:', memo);
// rounds, difficulty, credits
assert.ok(F.inWindow(1000, 1000, 1600) && F.inWindow(700, 1000, 1600) && !F.inWindow(699, 1000, 1600) && F.inWindow(1719, 1000, 1600) && !F.inWindow(1720, 1000, 1600) && F.inWindow(5e9, 1000, Infinity));
assert.equal(F.retarget(28, 2000, 600), 28); assert.equal(F.retarget(28, 16000, 600), 31); assert.equal(F.retarget(28, 0, 600), 25); assert.equal(F.retarget(25, 10, 600), 24);
assert.equal(F.difficultyFor(100, 5000, [{ h: 98, t: 4990, next: 30 }, { h: 99, t: 5001, next: 31 }], 28), 30);
assert.equal(F.difficultyFor(100, 5000, [], 28), 28);
const cr = F.credits([{ payout: 'a', points: 3 }, { payout: 'b', points: 1 }], 1000n);
assert.deepEqual(cr.map(r => r.credit), [750n, 250n]);
const seal = F.sealMemo(981444, { proofs: 12345, miners: 120, points: 99999, pot: '123456789', d: 28, next: 29, hash: 'ab'.repeat(32) });
assert.deepEqual(F.parseSeal(seal), { h: 981444, proofs: 12345, miners: 120, points: 99999, pot: '123456789', d: 28, next: 29, hash: 'ab'.repeat(32) });
const id = F.payId(addr, 0), pm = F.payMemo(id, addr, '200000000');
assert.deepEqual(F.parsePay(pm), { id, to: addr, lamports: '200000000' });
assert.ok(F.payLockSeed(id).length <= 32 && F.lockSeed(981444).length <= 32);
console.log('TAG', F.TAG, 'PAYOUT_TAG', F.PAYOUT_TAG, 'seal', seal.length, 'pay', pm.length);
console.log('format ok');
