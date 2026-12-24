// Run the keeper once by hand (DRY unless DRY=0): node scripts/keeper.mjs
import { runKeeper } from '../api/_keeper.js';
const out = await runKeeper({ sendForMs: 600_000 });
console.log(JSON.stringify({ ...out, lines: undefined }, null, 1));
