// The ledger: one JSON document per keeper, holding every Bitcoin address's balance, the sealed rounds and the payouts.
// On Vercel it is a public blob (Vercel Blob), written with an ETag check so two keeper runs can never overwrite each
// other; anyone can read it at its URL. Locally (no BLOB_READ_WRITE_TOKEN) it is a file in M2B_LEDGER_DIR.
// Every number in it can also be checked on chain: seals and payouts are memos on mainnet, proofs are on testnet.
import fs from 'node:fs';
import path from 'node:path';
const clean = v => String(v ?? '').trim();

export function empty(keeper) {
  return { v: 1, keeper, created: new Date().toISOString(), updated: null, rounds: [], balances: {}, earned: {}, paid: {}, sats: {},
    payCount: {}, pending: [], payouts: [], locks: [], hold: {}, totals: { rounds: 0, pot: '0', paid: '0', sats: '0', payouts: 0, refunded: 0 } };
}
const prefix = keeper => `m2b/${String(keeper || 'none').slice(0, 10)}`;

export function store(env = process.env, keeper) {
  const token = clean(env.BLOB_READ_WRITE_TOKEN), storeId = clean(env.BLOB_STORE_ID), root = prefix(keeper);
  if (!token && !storeId) {
    const dir = path.join(clean(env.M2B_LEDGER_DIR) || '/tmp/m2b-ledger', root);
    fs.mkdirSync(path.join(dir, 'locks'), { recursive: true }); fs.mkdirSync(path.join(dir, 'rounds'), { recursive: true });
    const file = path.join(dir, 'ledger.json');
    return {
      kind: 'file', where: file,
      async read() { if (!fs.existsSync(file)) return { doc: null, tag: null }; const s = fs.readFileSync(file, 'utf8'); return { doc: JSON.parse(s), tag: String(s.length) + ':' + fs.statSync(file).mtimeMs }; },
      async write(doc, tag) {
        const cur = fs.existsSync(file) ? (() => { const s = fs.readFileSync(file, 'utf8'); return String(s.length) + ':' + fs.statSync(file).mtimeMs; })() : null;
        if (cur !== tag) throw new Error('ledger changed under this run (another keeper run wrote it)');
        fs.writeFileSync(file + '.tmp', JSON.stringify(doc)); fs.renameSync(file + '.tmp', file);
        const s = fs.readFileSync(file, 'utf8'); return String(s.length) + ':' + fs.statSync(file).mtimeMs;
      },
      async lock(name) { try { fs.writeFileSync(path.join(dir, 'locks', name), String(Date.now()), { flag: 'wx' }); return true; } catch { return false; } },
      async unlock(name) { try { fs.unlinkSync(path.join(dir, 'locks', name)); } catch {} },
      async putRound(h, doc) { fs.writeFileSync(path.join(dir, 'rounds', `${h}.json`), JSON.stringify(doc)); },
      async getRound(h) { const f = path.join(dir, 'rounds', `${h}.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; },
      async tidyLocks() {},
    };
  }
  const opts = token ? { token } : { storeId };        // a read-write token, or the project's OIDC identity with BLOB_STORE_ID
  let blob;
  const B = async () => (blob ||= await import('@vercel/blob'));
  const text = async res => (res && res.stream ? await new Response(res.stream).text() : null);
  return {
    kind: 'blob', where: `${root}/ledger.json`,
    async read() {
      const { get } = await B();
      const res = await get(`${root}/ledger.json`, { ...opts, access: 'public', useCache: false }).catch(e => { if (e.name === 'BlobNotFoundError' || /not found|does not exist/i.test(e.message)) return null; throw e; });
      if (!res) return { doc: null, tag: null };
      return { doc: JSON.parse(await text(res)), tag: res.blob ? res.blob.etag : res.etag };
    },
    async write(doc, tag) {
      const { put } = await B();
      const r = await put(`${root}/ledger.json`, JSON.stringify(doc), { ...opts, access: 'public', addRandomSuffix: false, contentType: 'application/json',
        cacheControlMaxAge: 60, ...(tag ? { allowOverwrite: true, ifMatch: tag } : { allowOverwrite: false }) });
      return r.etag || (await this.read()).tag;
    },
    async lock(name) {
      const { put } = await B();
      try { await put(`${root}/locks/${name}`, String(Date.now()), { ...opts, access: 'public', addRandomSuffix: false, allowOverwrite: false, contentType: 'text/plain' }); return true; }
      catch (e) { if (/exist|precondition|conflict|409/i.test(e.message) || e.name === 'BlobPreconditionFailedError') return false; throw e; }
    },
    async unlock(name) { const { del } = await B(); await del(`${root}/locks/${name}`, opts).catch(() => {}); },
    async putRound(h, doc) {
      const { put } = await B();
      await put(`${root}/rounds/${h}.json`, JSON.stringify(doc), { ...opts, access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 300 });
    },
    async getRound(h) {
      const { get } = await B();
      const res = await get(`${root}/rounds/${h}.json`, { ...opts, access: 'public' }).catch(() => null);
      return res ? JSON.parse(await text(res)) : null;
    },
    async tidyLocks(olderThanMs = 3600e3) {
      const { list, del } = await B();
      const r = await list({ ...opts, prefix: `${root}/locks/`, limit: 1000 });
      const old = r.blobs.filter(b => Date.now() - new Date(b.uploadedAt).getTime() > olderThanMs).map(b => b.url);
      if (old.length) await del(old, opts);
    },
  };
}
