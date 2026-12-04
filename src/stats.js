// The live numbers on the site. Every number comes from the chain (prices from Jupiter); a part
// that cannot be read is null and named in `errors`. Never a made-up or sample value.

import {
  MAX_BUNKERS_SCANNED,
  OWNERS_PER_BATCH,
  SOL_MINT,
  STATS_CACHE_MS,
  WALLET_ACCOUNT_LEN,
  WINTER_PROGRAM,
} from './constants.js';
import { feeHistory } from './history.js';
import { brief, round, solNumber, uiAmount } from './util.js';

/** Bunkers and the SOL sealed in them: every 65-byte account of the Winterwallet program. */
export async function readBunkers(chain) {
  const [accounts, rent] = await Promise.all([chain.programAccounts(WINTER_PROGRAM, WALLET_ACCOUNT_LEN), chain.rentExempt(WALLET_ACCOUNT_LEN)]);
  let sealed = 0n;
  for (const a of accounts) if (a.lamports > rent) sealed += a.lamports - rent;
  return { accounts, rent, sealed };
}

/** Token accounts owned by the bunkers (largest SOL balances first when there are too many). */
export async function readTokens(chain, accounts, max = MAX_BUNKERS_SCANNED) {
  const owners = [...accounts].sort((a, b) => (b.lamports > a.lamports ? 1 : b.lamports < a.lamports ? -1 : 0)).slice(0, max).map((a) => a.pubkey);
  const byOwner = await chain.tokenAccountsOf(owners, OWNERS_PER_BATCH);
  const holdings = [];
  for (const list of byOwner.values()) for (const t of list) if (t.amount > 0n) holdings.push(t);
  return { holdings, scanned: owners.length, complete: owners.length === accounts.length };
}

export async function computeStats({ cfg, keys, chain, jup, clock }) {
  const errors = {};
  const out = {
    ok: true,
    bunkers: null,
    sol_sealed: null,
    sol_sealed_lamports: null,
    sol_sealed_usd: null,
    tokens_sealed: null,
    token_mints: null,
    tokens_sealed_usd: null,
    tokens_priced: null,
    tokens_scan_complete: null,
    fee_wallet: null,
    fee_wallet_sol: null,
    fees_collected_sol: null,
    fee_payments: null,
    bunker_mint: cfg.bunkerMint,
    bunker_burned: null,
    bunker_burned_raw: null,
    history_complete: null,
    sol_usd: null,
    updated_at: Math.floor(clock.now() / 1000),
  };
  const part = async (name, fn) => {
    try {
      return await fn();
    } catch (err) {
      errors[name] = brief(err, [cfg.rpcUrl, cfg.seed, cfg.cronSecret]);
      return undefined;
    }
  };

  const bunkers = await part('bunkers', () => readBunkers(chain));
  if (bunkers) {
    out.bunkers = bunkers.accounts.length;
    out.sol_sealed = solNumber(bunkers.sealed);
    out.sol_sealed_lamports = bunkers.sealed.toString();
  }

  const tokens = bunkers ? await part('tokens', () => readTokens(chain, bunkers.accounts)) : undefined;
  if (tokens) {
    out.tokens_sealed = tokens.holdings.length;
    out.token_mints = new Set(tokens.holdings.map((t) => t.mint)).size;
    out.tokens_scan_complete = tokens.complete;
  }

  const mints = [SOL_MINT, ...(tokens ? tokens.holdings.map((t) => t.mint) : [])];
  const prices = await part('prices', () => jup.prices(mints));
  if (prices) {
    const solUsd = prices.get(SOL_MINT);
    if (solUsd) {
      out.sol_usd = solUsd;
      if (bunkers) out.sol_sealed_usd = round(solNumber(bunkers.sealed) * solUsd);
    }
    if (tokens) {
      let usd = 0;
      let priced = 0;
      for (const t of tokens.holdings) {
        const p = prices.get(t.mint);
        if (p === undefined) continue;
        usd += uiAmount(t.amount, t.decimals) * p;
        priced += 1;
      }
      out.tokens_sealed_usd = round(usd);
      out.tokens_priced = priced;
    }
  }

  const wallet = keys ? keys.fees().publicKey.toBase58() : null;
  if (!wallet) errors.fees = 'MASTER_SEED is not set';
  else {
    out.fee_wallet = wallet;
    const bal = await part('fee_wallet', () => chain.getBalance(wallet));
    if (bal !== undefined) out.fee_wallet_sol = solNumber(bal);
    const h = await part('fees', () => feeHistory(chain, wallet, cfg.bunkerMint));
    if (h) {
      out.fees_collected_sol = solNumber(h.fees_lamports);
      out.fee_payments = h.fee_payments;
      out.history_complete = h.complete;
      if (cfg.bunkerMint) {
        out.bunker_burned_raw = h.burned.toString();
        const info = h.burned > 0n ? await part('bunker_mint', () => chain.mintInfo(cfg.bunkerMint)) : { decimals: 6 };
        if (info) out.bunker_burned = uiAmount(h.burned, info.decimals);
      }
    }
  }

  if (Object.keys(errors).length) out.errors = errors;
  if (out.bunkers === null && out.fees_collected_sol === null) out.ok = false;
  return out;
}

// ---- 60-second cache (one Vercel instance), shared by concurrent requests ----------------------
let cached = null; // { at, value }
let inFlight = null;

export async function cachedStats(deps, now = deps.clock.now()) {
  if (cached && now - cached.at < (cached.value.errors ? 15_000 : STATS_CACHE_MS)) return cached.value;
  if (!inFlight) {
    inFlight = computeStats(deps)
      .then((value) => {
        cached = { at: deps.clock.now(), value };
        return value;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

export const clearStatsCache = () => {
  cached = null;
  inFlight = null;
};
