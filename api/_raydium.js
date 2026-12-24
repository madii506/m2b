// Raydium LaunchLab creator fees, claimed by the coin's creator wallet (the keeper).
//   before graduation: LaunchLab's creator fee vault, one per creator and quote mint, paid in SOL
//   after graduation:  the creator fee of the coin's CPMM pool, paid in SOL on Raydium's own platform
// Instructions are built by hand from the program layouts (raydium-sdk-v2 0.2.89) and checked by
// simulating them on mainnet against live LaunchLab coins before use.
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, getAssociatedTokenAddressSync,
} from '@solana/spl-token';

export const LAUNCHLAB = new PublicKey('LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj');
export const CPMM = new PublicKey('CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C');
export const RAYDIUM_PLATFORM = '4Bu96XjU84XjPDSpveTVf6LYGCkfW5FK7SNkREWcEfV4';   // raydium.io's own LaunchLab platform

const CLAIM_CREATOR_FEE = Buffer.from([26, 97, 138, 203, 132, 171, 141, 252]);    // launchpad::claim_creator_fee
const COLLECT_CREATOR_FEE = Buffer.from([20, 22, 86, 123, 198, 28, 219, 132]);    // cp_swap::collect_creator_fee
const pda = (seeds, program) => PublicKey.findProgramAddressSync(seeds, program)[0];
const w = pubkey => ({ pubkey, isSigner: false, isWritable: true });
const r = pubkey => ({ pubkey, isSigner: false, isWritable: false });
const u64 = (b, o) => b.readBigUInt64LE(o);

export const curveVaultAuth = () => pda([Buffer.from('creator_fee_vault_auth_seed')], LAUNCHLAB);
export const curveVault = (creator, quote = NATIVE_MINT) => pda([Buffer.from('creator_fee_vault_seed'), creator.toBuffer(), quote.toBuffer()], LAUNCHLAB);
export const cpmmAuth = () => pda([Buffer.from('vault_and_lp_mint_auth_seed')], CPMM);
export function cpmmPoolId(config, mint, quote = NATIVE_MINT) {
  const [a, b] = Buffer.compare(mint.toBuffer(), quote.toBuffer()) < 0 ? [mint, quote] : [quote, mint];
  return pda([Buffer.from('pool'), config.toBuffer(), a.toBuffer(), b.toBuffer()], CPMM);
}

// LaunchLab PlatformConfig: the CPMM config its coins graduate into sits at byte 688
export const platformCpConfig = data => new PublicKey(data.subarray(688, 720));
export const platformCreatorFeeRate = data => u64(data, 720);                      // millionths of each curve trade

// CPMM PoolState
export function parsePool(d) {
  const pk = o => new PublicKey(d.subarray(o, o + 32));
  return {
    config: pk(8), creator: pk(40), vaultA: pk(72), vaultB: pk(104), mintA: pk(168), mintB: pk(200), progA: pk(232), progB: pk(264),
    enableCreatorFee: d[390] === 1, feesA: u64(d, 397), feesB: u64(d, 405),
  };
}

// curve phase: create the keeper's wrapped-SOL account, claim into it, close it so the SOL arrives unwrapped
export function claimCurveIxs(creator) {
  const ata = getAssociatedTokenAddressSync(NATIVE_MINT, creator, true, TOKEN_PROGRAM_ID);
  return [
    createAssociatedTokenAccountIdempotentInstruction(creator, ata, creator, NATIVE_MINT, TOKEN_PROGRAM_ID),
    new TransactionInstruction({
      programId: LAUNCHLAB, data: CLAIM_CREATOR_FEE,
      keys: [{ pubkey: creator, isSigner: true, isWritable: true }, r(curveVaultAuth()), w(curveVault(creator)), w(ata), r(NATIVE_MINT), r(TOKEN_PROGRAM_ID), r(SystemProgram.programId), r(ASSOCIATED_TOKEN_PROGRAM_ID)],
    }),
    createCloseAccountInstruction(ata, creator, creator, [], TOKEN_PROGRAM_ID),
  ];
}

// after graduation: collect the pool's creator fee; the SOL side is unwrapped, a $MINE side lands in the keeper's pot
export function claimPoolIxs(creator, poolId, p) {
  const ataA = getAssociatedTokenAddressSync(p.mintA, creator, true, p.progA), ataB = getAssociatedTokenAddressSync(p.mintB, creator, true, p.progB);
  const ixs = [
    createAssociatedTokenAccountIdempotentInstruction(creator, ataA, creator, p.mintA, p.progA),
    createAssociatedTokenAccountIdempotentInstruction(creator, ataB, creator, p.mintB, p.progB),
    new TransactionInstruction({
      programId: CPMM, data: COLLECT_CREATOR_FEE,
      keys: [{ pubkey: creator, isSigner: true, isWritable: false }, r(cpmmAuth()), w(poolId), r(p.config), w(p.vaultA), w(p.vaultB), r(p.mintA), r(p.mintB),
        w(ataA), w(ataB), r(p.progA), r(p.progB), r(ASSOCIATED_TOKEN_PROGRAM_ID), r(SystemProgram.programId),
        r(pda([Buffer.from('creator_fee_share'), creator.toBuffer(), p.config.toBuffer()], CPMM))],
    }),
  ];
  const wsol = p.mintA.equals(NATIVE_MINT) ? ataA : p.mintB.equals(NATIVE_MINT) ? ataB : null;
  if (wsol) ixs.push(createCloseAccountInstruction(wsol, creator, creator, [], TOKEN_PROGRAM_ID));
  return ixs;
}

// what the creator can claim right now; rpc(method, params) is the caller's mainnet RPC
export async function claimable(rpc, creator, mint, platform = RAYDIUM_PLATFORM) {
  const out = { curve: 0n, pool: null, txs: [] };                                  // one transaction per claim
  const vault = await rpc('getTokenAccountBalance', [curveVault(creator).toBase58(), { commitment: 'confirmed' }]).catch(() => null);
  out.curve = vault && vault.value ? BigInt(vault.value.amount) : 0n;
  if (out.curve > 0n) out.txs.push({ label: 'claim curve fees', ixs: claimCurveIxs(creator) });
  const plat = await rpc('getAccountInfo', [platform, { encoding: 'base64', commitment: 'confirmed' }]);
  if (!plat || !plat.value) throw new Error(`LaunchLab platform ${platform} not found`);
  const poolId = cpmmPoolId(platformCpConfig(Buffer.from(plat.value.data[0], 'base64')), mint);
  const info = await rpc('getAccountInfo', [poolId.toBase58(), { encoding: 'base64', commitment: 'confirmed' }]);
  if (info && info.value && info.value.owner === CPMM.toBase58()) {
    const p = parsePool(Buffer.from(info.value.data[0], 'base64'));
    out.pool = { id: poolId.toBase58(), mine: p.creator.equals(creator), on: p.enableCreatorFee, feesA: p.feesA, feesB: p.feesB };
    if (out.pool.mine && p.enableCreatorFee && (p.feesA > 0n || p.feesB > 0n)) out.txs.push({ label: 'claim pool fees', ixs: claimPoolIxs(creator, poolId, p) });
  }
  return out;
}
