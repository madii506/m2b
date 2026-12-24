// Bitcoin blocks, read from public explorers: mempool.space, then blockstream.info. Both serve the same fields
// (id, height, timestamp) for the newest blocks and for pages of blocks below a height.
const clean = v => String(v ?? '').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function sources(env = process.env) {
  const own = clean(env.M2B_BTC_API);
  return own ? own.split(',').map(s => s.trim()).filter(Boolean) : ['https://mempool.space/api', 'https://blockstream.info/api'];
}
async function getJson(url) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 9000);
  try {
    const r = await fetch(url, { signal: c.signal, headers: { accept: 'application/json' } });
    if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}
// one page of blocks, newest first: the tip (h omitted) or h and the blocks just below it
async function page(base, h) {
  const v1 = /mempool/.test(base) ? '/v1' : '';
  const list = await getJson(`${base}${v1}/blocks${h === undefined ? '' : '/' + h}`);
  if (!Array.isArray(list) || !list.length) throw new Error(`${new URL(base).host}: no blocks`);
  return list.map(b => ({ height: b.height, hash: b.id, t: b.timestamp, difficulty: b.difficulty }));
}
async function any(env, fn) {
  let err;
  for (const base of sources(env)) {
    for (let a = 0; a < 2; a++) { try { return await fn(base); } catch (e) { err = e; await sleep(400); } }
  }
  throw new Error('Bitcoin explorers did not answer: ' + (err && err.message));
}
export const tip = (env = process.env) => any(env, async base => (await page(base))[0]);
export const newest = (env = process.env) => any(env, base => page(base));
// every block from `from` to `to` (inclusive), as a Map height -> { hash, t }
export async function range(from, to, env = process.env) {
  const out = new Map();
  let h = to;
  for (let guard = 0; h >= from && guard < 40; guard++) {
    const list = await any(env, base => page(base, h));
    for (const b of list) if (b.height >= from && b.height <= to) out.set(b.height, b);
    const low = Math.min(...list.map(b => b.height));
    if (low <= from) break;
    h = low - 1;
  }
  return out;
}
