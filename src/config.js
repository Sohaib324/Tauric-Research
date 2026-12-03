// RIT mobile settings: editable in the app, stored on the phone.
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export const DEFAULTS = {
  mode: 'sim',                       // sim | paper | live
  rpcUrl: 'https://api.mainnet-beta.solana.com',
  jupiterApi: 'https://lite-api.jup.ag/swap/v1',
  dexApi: 'https://api.dexscreener.com',
  rugApi: 'https://api.rugcheck.xyz/v1',

  smartWallets: [],
  minSmartWallets: 1,
  confluenceWindowSec: 600,
  walletPollSec: 10,
  useWebsocket: true,
  wsUrl: '',                         // optional; derived from rpcUrl when empty

  startingSol: 2,
  tradeSizeSol: 0.05,
  maxOpenPositions: 2,
  dailyLossLimitSol: 0.25,
  minSolReserve: 0.03,
  slippageBps: 300,
  priorityFee: 'auto',

  stopLossPct: 25,
  trailActivatePct: 40,
  trailPct: 15,
  takeProfitPct: 0,
  maxHoldMin: 90,
  exitWhenSmartSells: true,

  minLiquidityUsd: 15000,
  maxDevPct: 5,
  maxTop10Pct: 35,
  requireLpLocked: true,
  max1hChangePct: 100,
  requireMintRevoked: true,
  requireFreezeRevoked: true,
  maxRugScore: 30,

  keepAwake: true,
  runInBackground: true,
  notifications: true,
};

const KEY = 'rit.settings.v1';
export const config = { ...DEFAULTS };

export function loadSettings() {
  try { Object.assign(config, DEFAULTS, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { Object.assign(config, DEFAULTS); }
  return config;
}

export function saveSettings(patch) {
  Object.assign(config, patch);
  const toSave = {};
  for (const k of Object.keys(DEFAULTS)) toSave[k] = config[k];
  localStorage.setItem(KEY, JSON.stringify(toSave));
  return config;
}

export function validateConfig(hasWallet) {
  const e = [];
  if (!['sim', 'paper', 'live'].includes(config.mode)) e.push('mode must be sim, paper or live');
  if (config.mode !== 'sim' && config.smartWallets.length === 0) e.push('Add at least one smart wallet to copy (Settings)');
  if (config.mode === 'live' && !hasWallet) e.push('Live mode needs an unlocked wallet (Wallet tab)');
  if (!(config.tradeSizeSol > 0)) e.push('Trade size must be > 0');
  if (!(config.stopLossPct > 0 && config.stopLossPct < 100)) e.push('Stop-loss must be between 0 and 100');
  return e;
}

export function publicConfig() {
  const { rpcUrl, ...rest } = config;
  let rpcHost = 'invalid';
  try { rpcHost = new URL(rpcUrl).host; } catch { /* */ }
  return { ...rest, rpcHost };
}
