# BUNKER backend

Plain Vercel functions. Sources are ESM in `src/` (Node 20); `npm run build` bundles each handler
with esbuild into one self-contained CommonJS file in `api/` (no install or build on Vercel).
`npm test` runs every test offline (`node --test`, fakes for RPC and Jupiter).

Every number comes from the chain (USD prices from Jupiter price v3). A number that could not be
read is `null` and the reason is in `errors`. There is no sample data anywhere.

All answers are JSON with `Access-Control-Allow-Origin: *`. `OPTIONS` answers 204 (CORS preflight);
any other unsupported method answers 405 `{ ok: false, error: "method_not_allowed", message }`.

---

## Environment variables (Vercel -> Project -> Settings -> Environment Variables)

| name | needed by | value |
|---|---|---|
| `HELIUS_API_KEY` | rpc, stats, crank | Helius key. Used as `https://mainnet.helius-rpc.com/?api-key=<key>`. Wins over `RPC_URL`. |
| `RPC_URL` | rpc, stats, crank | Fallback full RPC URL when there is no Helius key. With neither set, `/api/rpc` answers 503 and stats/crank use the public node (which refuses `getProgramAccounts`). |
| `MASTER_SEED` | fee, crank, stats | A **new random** 32-byte hex string (64 hex chars). The fee wallet is `ed25519 seed = sha256(MASTER_SEED bytes ‖ "bunker:fees")`. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Never commit it; changing it changes the fee wallet. |
| `CRON_SECRET` | crank | Random string; `POST /api/crank` needs `Authorization: Bearer <CRON_SECRET>`. Same value as the GitHub Actions secret. Generate: `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`. |
| `BUNKER_MINT` | crank, stats, fee | The $BUNKER mint address once launched. Until it is set the crank sells token fees to SOL but skips buy and burn, and `bunker_burned` is `null`. |
| `SITE_URL` | GitHub Action only | Set as a repo **variable** (not in Vercel): the live site, no trailing slash. |

GitHub repo -> Settings -> Secrets and variables -> Actions: secret `CRON_SECRET`, variable
`SITE_URL`. Until both exist the hourly job prints a line and passes.

The fee wallet needs a little SOL to pay network fees (the crank does nothing below 0.0002 SOL);
SOL deposit fees cover that once the first ones arrive.

---

## POST /api/rpc

JSON-RPC 2.0 proxy to Helius for the browser wallet app. Body: one call object or a batch array.

- Allowed methods: `getLatestBlockhash, getAccountInfo, getMultipleAccounts, getBalance,
  getTokenAccountsByOwner, getParsedTokenAccountsByOwner, getTokenAccountBalance,
  getSignatureStatuses, sendTransaction, simulateTransaction, getMinimumBalanceForRentExemption,
  getFeeForMessage, getSlot, isBlockhashValid, getProgramAccounts`.
- `getProgramAccounts` only with `params[0] === "winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa"`.
- `getMultipleAccounts` at most 100 keys. `params` must be an array when present; `jsonrpc` must be `"2.0"`.
- Batch: 1 to 20 calls. Body at most 64 KiB.
- Rate limit: 300 calls per IP per minute (each call in a batch counts), in memory per instance.

| case | status | body |
|---|---|---|
| single call, allowed | 200 (429 if Helius rate-limits) | Helius's answer as is: `{ jsonrpc: "2.0", id, result }` or `{ jsonrpc, id, error }` |
| single call, method not allowed | 403 | `{ jsonrpc: "2.0", id, error: { code: -32601, message: "method not allowed: <m>" } }` |
| single call, bad params / other program / not 2.0 | 400 | `{ jsonrpc: "2.0", id, error: { code: -32602 or -32600, message } }` |
| batch | 200 | array in call order; allowed calls carry Helius's answers (forwarded as one batch), refused calls carry their own error object as above |
| batch of 0 or > 20 | 400 | `{ jsonrpc: "2.0", id: null, error: { code: -32600, message } }` |
| not JSON | 400 | `{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }` |
| body > 64 KiB | 413 | `{ jsonrpc: "2.0", id: null, error: { code: -32600, message: "request too large" } }` |
| rate limited | 429 + `Retry-After: <s>` | `{ jsonrpc: "2.0", id: null, error: { code: -32005, message: "rate limited: slow down" } }` |
| no HELIUS_API_KEY / RPC_URL | 503 | `{ jsonrpc: "2.0", id: null, error: { code: -32000, message: "RPC is not configured (HELIUS_API_KEY or RPC_URL)" } }` |
| upstream unreachable / timeout | 502 | error object (`code: -32000`, `"upstream unreachable"` / `"upstream timeout"`), one per call for a batch |

The upstream URL (and key) never appears in an answer.

---

## GET /api/fee

What the deposit flow needs. Cache: `public, s-maxage=300`.

```json
{
  "ok": true,
  "fee_wallet": "<base58>",
  "fee_bps": 50,
  "free_threshold_ui": 1000000,
  "bunker_mint": "<base58> | null",
  "winter_program": "winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa"
}
```

`fee_bps: 50` = 0.5% of each deposit (SOL and tokens) goes to `fee_wallet`. `free_threshold_ui`
is the $BUNKER balance (UI units) the front-end treats as fee-free; the backend does not enforce it.
Without `MASTER_SEED`: 503 `{ ok: false, error: "not_configured", message }`. The deposit flow
must not send without a `fee_wallet`.

---

## GET /api/stats

Live numbers, computed at most once per 60 s per instance (15 s when a part failed) and served
with `Cache-Control: public, s-maxage=60, stale-while-revalidate=120` (`s-maxage=15` with errors).

```json
{
  "ok": true,
  "bunkers": 0,                       // Winterwallet program accounts of exactly 65 bytes
  "sol_sealed": 0,                    // SOL: sum over bunkers of (lamports - rent-exempt minimum for 65 bytes)
  "sol_sealed_lamports": "0",         // same, exact, as a string
  "sol_sealed_usd": 0,                // sol_sealed * sol_usd, 2 decimals; null without a SOL price
  "tokens_sealed": 0,                 // token accounts (Token + Token-2022) with amount > 0 owned by bunkers
  "token_mints": 0,                   // distinct mints among them
  "tokens_sealed_usd": 0,             // sum of amount * Jupiter usdPrice over priced holdings, 2 decimals
  "tokens_priced": 0,                 // holdings that had a price (the rest are counted but not valued)
  "tokens_scan_complete": true,       // false when > 2000 bunkers (the 2000 with the most SOL are scanned)
  "fee_wallet": "<base58>",
  "fee_wallet_sol": 0,                // the fee wallet's SOL balance right now
  "fees_collected_sol": 0,            // see below
  "fee_payments": 0,                  // transactions that paid the fee wallet without it signing (deposits)
  "bunker_mint": "<base58> | null",
  "bunker_burned": 0,                 // $BUNKER burned by the fee wallet, UI units; null until BUNKER_MINT is set
  "bunker_burned_raw": "0",           // same, raw units, string; null until BUNKER_MINT is set
  "history_complete": true,           // false while older fee-wallet transactions are still being read
  "sol_usd": 0,                       // Jupiter price v3 for SOL; null if unavailable
  "updated_at": 1800000000,           // unix seconds of this computation
  "errors": { "<part>": "<reason>" }  // only present when a part failed; parts: bunkers, tokens, prices, fees, fee_wallet, bunker_mint
}
```

`fees_collected_sol` and `bunker_burned` come from the fee wallet's finalized transaction history
(`getSignaturesForAddress` + `getTransaction` jsonParsed, each transaction parsed once per instance,
at most 600 new ones per refresh, up to 20,000 signatures):
- a transaction the fee wallet did not sign: SOL it gained = a SOL deposit fee;
- a crank transaction (signed by it): SOL it gained, network fee added back = proceeds of selling token fees;
- a transaction made only of `closeAccount`: rent coming back, not counted;
- `burn` / `burnChecked` of `BUNKER_MINT` with the fee wallet as authority (outer or inner) = burned.

So `fees_collected_sol` is the SOL value fees brought in: SOL fees plus what token fees sold for.
Token fees that have not been sold yet (worth $1 or less, or no route) are not in it.

Status: 200 when at least the bunker count or the fee history could be read; 502 with the same
shape and `ok: false` (all unreadable numbers `null`) when neither could; 500 `{ ok: false, error }`
on an unexpected failure. Without `MASTER_SEED` the fee fields are `null` and `errors.fees` says so.

---

## GET /api/crank

```json
{ "ok": true, "fee_wallet": "<base58>", "bunker_mint": "<base58> | null", "reserve_sol": 0.01 }
```

No secrets. Without `MASTER_SEED`: 503 `{ ok: false, error: "not_configured", message }`.

## POST /api/crank

Header `Authorization: Bearer <CRON_SECRET>` (wrong, missing, or no secret configured: 401
`{ ok: false, error: "unauthorized" }`). Without `MASTER_SEED`: 503 `not_configured`.
Runs on a 50 s budget (function max 60 s). No database: every step starts from current chain
balances, so it is idempotent and safe to rerun.

1. **Sell**: every token account of the fee wallet with a balance (not wSOL, not $BUNKER) worth
   more than $1 (Jupiter price v3, else the SOL value of the quote) -> SOL via Jupiter lite-api
   `swap/v1` quote + swap (300 bps slippage, at most 6 per run). Waits up to 20 s for confirmation.
2. **Buy** (only with `BUNKER_MINT`, and only when no sale is still unconfirmed): SOL above the
   0.01 SOL reserve (at least 0.001 SOL) -> $BUNKER via Jupiter.
3. **Burn** (only with `BUNKER_MINT`): every $BUNKER the fee wallet holds (this buy, $BUNKER
   paid as fees, or an earlier run's leftover) is burned with SPL `burn`.
4. **Close**: empty token accounts (and wSOL accounts, which unwraps them) are closed, rent back to
   the fee wallet. The $BUNKER account stays open. Token-2022 accounts with withheld fees are left.

Jupiter swap transactions are only signed when the fee wallet is their single signer and payer.
One run per instance at a time (a concurrent one answers `{ ok: true, busy: true, note }`).

Answer (200; 500 when the run broke, with `ok: false` and `error`):

```json
{
  "ok": true,
  "at": 1800000000,
  "fee_wallet": "<base58>",
  "bunker_mint": "<base58> | null",
  "balance_sol": 0.5,
  "sold":    [{ "mint": "...", "amount": "<raw>", "ui": 10, "est_usd": 20, "quoted_sol": 0.1, "sig": "...", "status": "confirmed|failed|pending" }],
  "skipped": [{ "mint": "...", "ui": 1, "usd": 0.5, "reason": "worth $1 or less | no Jupiter route to SOL | no USD price for this token or for SOL | quote is worth $1 or less | next run (time or per-run limit)" }],
  "buy":     { "lamports": "<raw>", "sol": 0.49, "quoted_bunker": 123.4, "sig": "...", "status": "confirmed|failed|pending" }
             | { "lamports": "0", "sol": 0, "sig": null, "status": null, "note": "nothing above the 0.01 SOL reserve | no Jupiter route to $BUNKER yet" }
             | null,
  "burn":    [{ "account": "...", "amount": "<raw>", "ui": 123.4, "sig": "...", "status": "confirmed|failed|pending" }],
  "closed":  [{ "accounts": ["..."], "rent_sol": 0.004, "sig": "...", "status": "confirmed|failed|pending" }],
  "signatures": ["..."],
  "notes": ["BUNKER_MINT is not set: buy and burn skipped, ..."],
  "took_ms": 1234
}
```

`buy` is `null` when `BUNKER_MINT` is not set (a note says so) or when the step failed (the reason
is in `notes`). `notes` is left out when empty. Error texts never carry the seed, the secret or an
RPC URL.

---

## Cron

`.github/workflows/crank.yml`: every hour at minute 17 (`17 * * * *`) plus manual dispatch,
`concurrency: crank`: `curl -X POST -H "Authorization: Bearer $CRON_SECRET" "$SITE_URL/api/crank"`.

## Files

- `src/handlers/{rpc,stats,fee,crank}.js` -> `api/{rpc,stats,fee,crank}.js` (bundles, committed)
- `src/rpcproxy.js` allowlist, batch handling, rate limiter
- `src/stats.js`, `src/history.js` stats math and fee-wallet history
- `src/crank.js` the crank; `src/tx.js` burn/close/swap signing; `src/jupiter.js` quote/swap/price v3
- `src/chain.js` JSON-RPC client with batches; `src/keys.js` fee wallet from `MASTER_SEED`; `src/config.js` env
- `vercel.json`, `.vercelignore` (ships the static site + `api/` only), `.gitignore` (`.env*`)
