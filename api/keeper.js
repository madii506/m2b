// The keeper's clock: Vercel Cron calls this every three minutes (see "crons" in vercel.json).
// Only the scheduler can run a keeper that holds a key: Vercel sends "Authorization: Bearer <CRON_SECRET>"
// on every scheduled call once the CRON_SECRET environment variable is set, and anything else is refused.
import { runKeeper } from './_keeper.js';

export default async function handler(req, res) {
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  const end = (status, body) => { res.statusCode = status; res.end(JSON.stringify(body)); };
  if (!String(process.env.M2B_KEEPER_KEY || '').trim()) return end(200, { state: 'idle', note: 'M2B_KEEPER_KEY is not set, so there is nothing to seal yet.' });
  const secret = String(process.env.CRON_SECRET || '').trim(), auth = String((req.headers && req.headers.authorization) || '');
  if (!secret) return end(503, { error: 'CRON_SECRET is not set. Set it in the Vercel project so only the scheduler can run the keeper.' });
  if (auth !== `Bearer ${secret}`) return end(401, { error: 'Only the scheduler runs the keeper.' });
  try {
    const out = await runKeeper({ sendForMs: 110_000 });
    end(out.error ? 500 : 200, out);
  } catch (e) { end(500, { error: e.message }); }
}
export const config = { maxDuration: 170 };
