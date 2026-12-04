// The stats math against the chain fake: bunkers, SOL above rent, tokens and their USD value,
// fees and burns from the fee wallet's history, the 60-second cache, and partial failures.

import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { SOL_MINT, WALLET_ACCOUNT_LEN } from '../src/constants.js';
import { makeKeys } from '../src/keys.js';
import { cachedStats, clearStatsCache, computeStats } from '../src/stats.js';
import { clearHistoryCache, parseFeeTx } from '../src/history.js';
import { FakeChain, FakeJupiter, SEED, addr, fakeClock } from './fakes.mjs';

const RENT = BigInt((128 + WALLET_ACCOUNT_LEN) * 3480 * 2); // 1_343_280
const BONK = addr('bonk');
const ODD = addr('odd');
const BUNKER = addr('bunker-mint');

function setup({ seed = SEED, mint = BUNKER } = {}) {
  clearHistoryCache();
  clearStatsCache();
  const clock = fakeClock();
  const chain = new FakeChain({ clock });
  const jup = new FakeJupiter(chain);
  const env = {};
  if (seed) env.MASTER_SEED = seed;
  if (mint) env.BUNKER_MINT = mint;
  const cfg = loadConfig({ env });
  const keys = makeKeys(cfg.seed);
  if (keys) chain.watch = keys.fees().publicKey.toBase58();
  chain.addMint(BONK, { decimals: 5 });
  chain.addMint(ODD, { decimals: 6 });
  chain.addMint(BUNKER, { decimals: 6 });
  jup.usd.set(BONK, 0.00002);
  return { clock, chain, jup, keys, cfg, deps: { cfg, keys, chain, jup, clock } };
}

test('bunkers, SOL sealed above rent, tokens sealed with their USD value', async () => {
  const s = setup();
  const [a, b, c] = [addr('pda-a'), addr('pda-b'), addr('pda-c')];
  s.chain.winter = [
    { pubkey: a, lamports: RENT + 2_500_000_000n }, // 2.5 SOL sealed
    { pubkey: b, lamports: RENT }, // empty bunker
    { pubkey: c, lamports: RENT + 500_000_000n }, // 0.5 SOL sealed
  ];
  s.chain.giveTokens(BONK, a, 1_000_000_000_00n); // 1,000,000 BONK = $20
  s.chain.giveTokens(BONK, c, 500_000_000_00n); // 500,000 BONK = $10
  s.chain.giveTokens(ODD, c, 7_000_000n); // no price
  s.chain.giveTokens(ODD, b, 0n); // empty account: not a holding
  const st = await computeStats(s.deps);
  assert.equal(st.ok, true);
  assert.equal(st.errors, undefined);
  assert.equal(st.bunkers, 3);
  assert.equal(st.sol_sealed, 3);
  assert.equal(st.sol_sealed_lamports, '3000000000');
  assert.equal(st.sol_usd, 200);
  assert.equal(st.sol_sealed_usd, 600);
  assert.equal(st.tokens_sealed, 3);
  assert.equal(st.token_mints, 2);
  assert.equal(st.tokens_priced, 2);
  assert.equal(st.tokens_sealed_usd, 30);
  assert.equal(st.tokens_scan_complete, true);
  assert.equal(st.updated_at, Math.floor(s.clock.start / 1000));
});

test('nothing on chain yet: zeros, never sample numbers', async () => {
  const s = setup();
  const st = await computeStats(s.deps);
  assert.deepEqual(
    [st.bunkers, st.sol_sealed, st.tokens_sealed, st.tokens_sealed_usd, st.fees_collected_sol, st.fee_payments, st.bunker_burned, st.bunker_burned_raw, st.history_complete],
    [0, 0, 0, 0, 0, 0, 0, '0', true],
  );
});

test('fees from deposits, sale proceeds counted, rent from closes left out, burns of BUNKER only', async () => {
  const s = setup();
  const fee = s.keys.fees().publicKey.toBase58();
  s.chain.recordDeposit(addr('u1'), 2_000_000n);
  s.chain.recordDeposit(addr('u2'), 3_000_000n);
  const k = (pubkey, signer) => ({ pubkey, signer });
  const push = (tx) => s.chain.history.unshift({ sig: addr(`sig${s.chain.history.length}`), tx });
  // a sale: +0.1 SOL after a 5000 fee
  push({ meta: { err: null, fee: 5000, preBalances: [1_000_000], postBalances: [100_995_000] }, transaction: { message: { accountKeys: [k(fee, true)], instructions: [{ programId: 'JUP', data: 'x' }] } } });
  // a close: rent back, not a fee
  push({ meta: { err: null, fee: 5000, preBalances: [1_000_000], postBalances: [3_034_280] }, transaction: { message: { accountKeys: [k(fee, true)], instructions: [{ programId: 'ComputeBudget111111111111111111111111111111', data: 'x' }, { parsed: { type: 'closeAccount', info: {} } }] } } });
  // a burn of BUNKER (inner) and a burn of something else
  push({ meta: { err: null, fee: 5000, preBalances: [1_000_000], postBalances: [995_000], innerInstructions: [{ instructions: [{ parsed: { type: 'burnChecked', info: { mint: BUNKER, authority: fee, tokenAmount: { amount: '2500000' } } } }] }] }, transaction: { message: { accountKeys: [k(fee, true)], instructions: [{ parsed: { type: 'burn', info: { mint: ODD, authority: fee, amount: '99' } } }] } } });
  // a failed transaction: ignored
  s.chain.history.unshift({ sig: addr('failed'), tx: { meta: { err: { InstructionError: [0, 'x'] }, preBalances: [0], postBalances: [9_999_999] }, transaction: { message: { accountKeys: [k(fee, false)], instructions: [] } } } });
  const st = await computeStats(s.deps);
  assert.equal(st.fees_collected_sol, 0.105);
  assert.equal(st.fee_payments, 2);
  assert.equal(st.bunker_burned_raw, '2500000');
  assert.equal(st.bunker_burned, 2.5);
  assert.equal(st.history_complete, true);
  assert.equal(st.fee_wallet, fee);
});

test('parseFeeTx: missing transaction is null; a transaction without the wallet adds nothing', () => {
  assert.equal(parseFeeTx(null, 'x'), null);
  const p = parseFeeTx({ meta: { err: null, preBalances: [0], postBalances: [5] }, transaction: { message: { accountKeys: ['other'], instructions: [] } } }, 'x');
  assert.deepEqual(p, { kind: 'other', sol_in: 0n, burns: [] });
});

test('history: each transaction is fetched once; new ones are added on the next refresh', async () => {
  const s = setup();
  for (let i = 0; i < 5; i += 1) s.chain.recordDeposit(addr(`d${i}`), 1_000_000n);
  const st1 = await computeStats(s.deps);
  assert.equal(st1.fee_payments, 5);
  assert.equal(s.chain.count('txFetched'), 5);
  s.chain.recordDeposit(addr('d5'), 1_000_000n);
  const st2 = await computeStats(s.deps);
  assert.equal(st2.fee_payments, 6);
  assert.equal(st2.fees_collected_sol, 0.006);
  assert.equal(s.chain.count('txFetched'), 6, 'only the new one was fetched');
});

test('one part failing: its numbers are null, named in errors, the rest still answers', async () => {
  const s = setup();
  s.chain.winter = [{ pubkey: addr('p'), lamports: RENT + 1_000_000_000n }];
  s.chain.failing.add('getSignaturesForAddress');
  const st = await computeStats(s.deps);
  assert.equal(st.ok, true);
  assert.equal(st.bunkers, 1);
  assert.equal(st.fees_collected_sol, null);
  assert.equal(st.bunker_burned, null);
  assert.match(st.errors.fees, /node is down/);

  const s2 = setup();
  s2.chain.failing.add('getProgramAccounts');
  s2.chain.failing.add('getSignaturesForAddress');
  const st2 = await computeStats(s2.deps);
  assert.equal(st2.ok, false);
  assert.equal(st2.bunkers, null);
  assert.equal(st2.tokens_sealed, null);
  assert.ok(st2.errors.bunkers);
});

test('no MASTER_SEED: chain numbers still come, fee numbers are null; no BUNKER_MINT: burned is null', async () => {
  const s = setup({ seed: null, mint: null });
  const st = await computeStats(s.deps);
  assert.equal(st.bunkers, 0);
  assert.equal(st.fee_wallet, null);
  assert.equal(st.fees_collected_sol, null);
  assert.equal(st.errors.fees, 'MASTER_SEED is not set');
  const s2 = setup({ mint: null });
  const st2 = await computeStats(s2.deps);
  assert.equal(st2.bunker_mint, null);
  assert.equal(st2.bunker_burned, null);
  assert.equal(st2.fees_collected_sol, 0);
});

test('price source down: USD values are null, counts stay', async () => {
  const s = setup();
  s.chain.winter = [{ pubkey: addr('p'), lamports: RENT + 1_000_000_000n }];
  s.chain.giveTokens(BONK, addr('p'), 1n);
  s.jup.prices = async () => {
    throw new Error('jupiter down');
  };
  const st = await computeStats(s.deps);
  assert.equal(st.tokens_sealed, 1);
  assert.equal(st.sol_sealed, 1);
  assert.equal(st.sol_sealed_usd, null);
  assert.equal(st.tokens_sealed_usd, null);
  assert.ok(st.errors.prices);
});

test('cached for 60 seconds, shared by concurrent requests', async () => {
  const s = setup();
  const [a, b] = await Promise.all([cachedStats(s.deps), cachedStats(s.deps)]);
  assert.equal(a, b);
  assert.equal(s.chain.count('getProgramAccounts'), 1);
  s.clock.tick(30_000);
  await cachedStats(s.deps);
  assert.equal(s.chain.count('getProgramAccounts'), 1);
  s.clock.tick(31_000);
  await cachedStats(s.deps);
  assert.equal(s.chain.count('getProgramAccounts'), 2);
});

test('many bunkers: token accounts are read in batches of 25 owners', async () => {
  const s = setup();
  s.chain.winter = Array.from({ length: 60 }, (_, i) => ({ pubkey: addr(`m${i}`), lamports: RENT + BigInt(i) }));
  const st = await computeStats(s.deps);
  assert.equal(st.bunkers, 60);
  assert.equal(st.sol_sealed_lamports, String((59 * 60) / 2));
  assert.equal(s.chain.count('batches'), 3);
  assert.ok(SOL_MINT);
});
