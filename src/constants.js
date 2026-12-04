// Every number BUNKER runs on, in one place. Lamports and token units are BigInt.

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';

// ---- Winterwallet (Blueshift) ----------------------------------------------------------------
export const WINTER_PROGRAM = 'winter5vMwvf51xrSVPTxbAAD6qiSTmPeRTSizMCQCa';
export const WINTER_SEED = 'winterwallet'; // PDA seeds: b"winterwallet" + 32-byte wallet id
export const WALLET_ACCOUNT_LEN = 65; // id[32] + root[32] + bump[1]; the program has no discriminator

// ---- fees ------------------------------------------------------------------------------------
export const FEES_LABEL = 'bunker:fees'; // fee wallet = ed25519 from sha256(MASTER_SEED || label)
export const FEE_BPS = 50; // 0.5% of every deposit (SOL and tokens)
export const FREE_THRESHOLD_UI = 1_000_000; // $BUNKER held for fee-free deposits (front-end rule)

// ---- the crank -------------------------------------------------------------------------------
export const CRANK_CRON = '17 * * * *';
export const CRANK_BUDGET_MS = 50_000; // vercel.json gives the crank 60 s
export const FEE_RESERVE_LAMPORTS = 10_000_000n; // 0.01 SOL always stays in the fee wallet
export const MIN_BUY_LAMPORTS = 1_000_000n; // buy $BUNKER only with at least 0.001 SOL above the reserve
export const MIN_PAY_LAMPORTS = 200_000n; // the fee wallet needs this much to pay for any transaction
export const MIN_SELL_USD = 1; // a token fee is sold to SOL once it is worth more than $1
export const MAX_SELLS_PER_RUN = 6;
export const CLOSES_PER_TX = 8;
export const TX_WAIT_MS = 20_000;
export const SLIPPAGE_BPS = 300;
export const MAX_SWAP_PRIORITY_LAMPORTS = 100_000;
export const PRIORITY_MICROLAMPORTS = 20_000;

// ---- stats -----------------------------------------------------------------------------------
export const STATS_CACHE_MS = 60_000;
export const MAX_BUNKERS_SCANNED = 2_000; // token accounts are read for at most this many bunkers per refresh
export const OWNERS_PER_BATCH = 25; // 25 owners x 2 token programs = 50 calls in one JSON-RPC batch
export const HISTORY_PAGE = 1_000;
export const HISTORY_MAX_NEW_TX = 600; // transactions of the fee wallet parsed per refresh (the rest next time)
export const TX_PER_BATCH = 50;
export const PRICE_IDS_PER_CALL = 50;

// ---- the RPC proxy ---------------------------------------------------------------------------
export const RPC_MAX_BATCH = 20;
export const RPC_MAX_BODY = 64 * 1024;
export const RPC_RATE_WINDOW_MS = 60_000;
export const RPC_RATE_MAX = 300; // JSON-RPC calls per IP per minute (a batch counts each call)
export const RPC_MAX_KEYS = 100; // getMultipleAccounts

export const PUBLIC_RPC = 'https://solana-rpc.publicnode.com';
export const JUP_BASE = 'https://lite-api.jup.ag';
