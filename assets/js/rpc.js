// JSON-RPC over fetch, with a timeout and a readable error.
export class RpcError extends Error {
  constructor(message, code, data) { super(message); this.code = code; this.data = data; }
}
let seq = 0;
export async function rpc(url, method, params = [], { timeout = 12000 } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }), signal: ctl.signal });
    if (r.status === 429) throw new RpcError('The testnet RPC is rate-limiting this connection. Waiting a moment.', 429);
    if (!r.ok) throw new RpcError(`RPC answered HTTP ${r.status}`, r.status);
    const j = await r.json();
    if (j.error) throw new RpcError(j.error.message || 'RPC error', j.error.code, j.error.data);
    return j.result;
  } catch (e) {
    if (e.name === 'AbortError') throw new RpcError(`${method} timed out`, 'timeout');
    if (e instanceof RpcError) throw e;
    throw new RpcError(`Could not reach the RPC (${e.message})`, 'network');
  } finally { clearTimeout(timer); }
}
export const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return btoa(s); };
export const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export const explorer = (sig, cluster) => `https://explorer.solana.com/tx/${sig}${cluster === 'mainnet' ? '' : '?cluster=' + cluster}`;
export const explorerAddr = (a, cluster) => `https://explorer.solana.com/address/${a}${cluster === 'mainnet' ? '' : '?cluster=' + cluster}`;
