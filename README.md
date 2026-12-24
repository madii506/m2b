# M2B

Mine in your browser. Get paid in Bitcoin.

Your browser mines SHA-256 proofs as free Solana **testnet** transactions. Rounds open and close on Bitcoin's real
blocks. The coin's creator fees on Raydium LaunchLab are split by points and paid in **native BTC** to each miner's
Bitcoin address through NEAR Intents (1Click), once a balance reaches the minimum.

## How it fits together

| Piece | File |
|---|---|
| Proof format, Bitcoin address checks, rounds, difficulty, memos | `assets/js/m2bfmt.js` (shared by page, API and keeper) |
| Browser miner (testnet key, faucet, workers, proof transactions) | `assets/js/miner.js`, `miner-worker.js`, `sha.js`, `sha4.wasm` |
| Page | `index.html`, `assets/js/app.js`, `assets/css/m2b.css`, `docs.html` |
| Site API | `api/m2b.js` |
| Keeper (Vercel Cron, every 3 min) | `api/keeper.js` → `api/_keeper.js` |
| Bitcoin blocks (mempool.space, blockstream.info) | `api/_btc.js` |
| BTC payouts (NEAR Intents 1Click) | `api/_intents.js` |
| Ledger (Vercel Blob, ETag-checked) | `api/_ledger.js` |
| Raydium LaunchLab fee claim | `api/_raydium.js` |
| Mine AI (three made-up old-school miners, Bitcoin questions only) | `api/ai.js` |

## Rules

- A proof: `m2b:1 <round> <bitcoin address> <nonce> <zeros> <challenge>` in a memo on testnet, touching the tag.
  Hash = SHA-256(testnet blockhash ‖ SHA-256(address) ‖ nonce). Points = 2^min(zeros − D, 8).
- Round *h* = Bitcoin block *h* until block *h + 1* (proofs may land 5 min before / 2 min after, for timestamp drift).
- Difficulty retargets each seal toward 200 proofs a minute (24–40, steps of ≤ 3).
- Pot = keeper SOL − 0.05 reserve − everything owed − this run's fees and locks, split over sealed rounds with proofs,
  then by points. Balances add up; at `M2B_MIN_PAYOUT_SOL` (0.2) the whole balance goes out as BTC.
- Every seal and payout creates a lock account (`m2b:r<h>`, `m2b:p<id>`), so neither can happen twice. Locks are
  emptied back after two hours.

## Environment (Vercel project)

Set by the operator only:

| Variable | What |
|---|---|
| `M2B_KEEPER_KEY` | The keeper wallet's secret key (base58 or JSON array). Secret. |
| `CRON_SECRET` | Any long random string; Vercel Cron sends it, nothing else can run the keeper. Secret. |
| `DRY` | `0` to send for real. Anything else (default) reads, prices and logs only. |
| `M2B_CA` | The coin's mint, once it exists. |
| `M2B_CLAIM` | `raydium` to claim LaunchLab creator fees (the keeper must be the coin's creator wallet). |
| Blob store | Connect a Vercel Blob store to the project (Storage → Blob). It sets `BLOB_READ_WRITE_TOKEN`. |

Mine AI uses the Vercel AI Gateway with the project's own OIDC identity (no key; the team needs AI Gateway
credits). `AI_GATEWAY_API_KEY` overrides it, `M2B_AI_MODEL` picks the model (default `anthropic/claude-haiku-5.5`).

Optional: `M2B_MIN_PAYOUT_SOL` (0.2), `M2B_RESERVE_SOL` (0.05), `M2B_START_HEIGHT` (first round to seal),
`M2B_DIFFICULTY` (28), `MAINNET_RPC` / `HELIUS_API_KEY`, `TESTNET_RPC`, `M2B_X`, `ONECLICK_JWT`.

## Local

```
PORT=8996 MOCK_KEEPER=1 MOCK_AIRDROP=1 node dev/server.mjs   # site + real API + doubles for Solana, Bitcoin, 1Click
node dev/test-format.mjs                                      # addresses, memos, rounds, difficulty, credits
node dev/test-flow.mjs                                        # mine → block → seal → credit → pay → deliver, refund, busy slot
```
