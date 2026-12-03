// Real market data: DexScreener (prices, liquidity, volume), RugCheck (holder / LP / authority risk)
import { config, SOL_MINT } from './config.js';
import { fetchJson, rateLimiter } from './util.js';

const dexLimit = rateLimiter(250, 60_000);   // DexScreener allows ~300/min on token endpoints
const rugLimit = rateLimiter(30, 60_000);

function bestPair(pairs, mint) {
  const sol = (pairs || []).filter(p => p.chainId === 'solana' && p.baseToken?.address === mint);
  const list = sol.length ? sol : (pairs || []).filter(p => p.chainId === 'solana');
  return list.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0] || null;
}

function pairToInfo(mint, p, solUsd) {
  if (!p) return null;
  const priceUsd = Number(p.priceUsd || 0);
  const quoteIsSol = p.quoteToken?.address === SOL_MINT;
  const priceSol = quoteIsSol ? Number(p.priceNative || 0) : (solUsd > 0 ? priceUsd / solUsd : 0);
  const tx = p.txns?.h24 || {};
  return {
    mint,
    symbol: p.baseToken?.symbol || '???',
    name: p.baseToken?.name || '',
    imageUrl: p.info?.imageUrl || '',
    priceUsd,
    priceSol,
    liquidityUsd: Number(p.liquidity?.usd || 0),
    mcap: Number(p.marketCap || p.fdv || 0),
    vol24: Number(p.volume?.h24 || 0),
    txns24: (tx.buys || 0) + (tx.sells || 0),
    change1h: Number(p.priceChange?.h1 || 0),
    change24h: Number(p.priceChange?.h24 || 0),
    pairAddress: p.pairAddress,
    dexId: p.dexId,
    url: p.url,
    updatedAt: Date.now(),
  };
}

let solUsdCache = { v: 0, t: 0 };
export async function getSolUsd() {
  if (Date.now() - solUsdCache.t < 30_000 && solUsdCache.v) return solUsdCache.v;
  try {
    await dexLimit();
    const j = await fetchJson(`${config.dexApi}/latest/dex/tokens/${SOL_MINT}`);
    const usdc = (j?.pairs || []).filter(p => p.chainId === 'solana' && p.baseToken?.address === SOL_MINT && /USD/.test(p.quoteToken?.symbol || ''))
      .sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
    const v = Number(usdc?.priceUsd || 0);
    if (v > 0) solUsdCache = { v, t: Date.now() };
  } catch { /* keep old value */ }
  return solUsdCache.v;
}

export async function getTokenInfo(mint) {
  const solUsd = await getSolUsd();
  await dexLimit();
  const j = await fetchJson(`${config.dexApi}/latest/dex/tokens/${mint}`);
  return pairToInfo(mint, bestPair(j?.pairs, mint), solUsd);
}

/** Batch prices for up to 30 mints per request. */
export async function getTokenInfos(mints) {
  const out = {};
  const solUsd = await getSolUsd();
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    await dexLimit();
    try {
      const j = await fetchJson(`${config.dexApi}/latest/dex/tokens/${chunk.join(',')}`);
      for (const m of chunk) {
        const info = pairToInfo(m, bestPair(j?.pairs, m), solUsd);
        if (info) out[m] = info;
      }
    } catch { /* caller keeps last price */ }
  }
  return out;
}

export async function getRugReport(mint) {
  await rugLimit();
  return fetchJson(`${config.rugApi}/tokens/${mint}/report`, {}, { timeoutMs: 15000, retries: 1 });
}

/**
 * Runs every rug-guard check. Unknown data FAILS the check (fail-closed).
 * @returns {{passed:boolean, checks:Array<{key,label,ok,value}>, score:number|null}}
 */
export function evaluateSafety(info, rug, { smartStillHolds = true } = {}) {
  const c = config;
  const checks = [];
  const add = (key, label, ok, value) => checks.push({ key, label, ok: !!ok, value });

  // ---- holders
  let top10 = null, devPct = null, lpLocked = null, mintRevoked = null, freezeRevoked = null, score = null;
  if (rug) {
    const supply = Number(rug.token?.supply || 0);
    const marketAccts = new Set();
    for (const m of rug.markets || []) {
      for (const k of ['pubkey', 'liquidityA', 'liquidityB', 'liquidityAAccount', 'liquidityBAccount']) if (m[k]) marketAccts.add(m[k]);
    }
    const holders = (rug.topHolders || []).filter(h => !marketAccts.has(h.owner) && !marketAccts.has(h.address));
    if (holders.length) top10 = holders.slice(0, 10).reduce((s, h) => s + Number(h.pct || 0), 0);

    if (rug.creator) {
      const h = (rug.topHolders || []).find(x => x.owner === rug.creator);
      if (h) devPct = Number(h.pct || 0);
      else if (rug.creatorBalance != null && supply > 0) devPct = (Number(rug.creatorBalance) / supply) * 100;
      else devPct = 0; // creator not among top holders => below the smallest top holder
    }
    const locks = (rug.markets || []).map(m => Number(m.lp?.lpLockedPct ?? NaN)).filter(Number.isFinite);
    if (Number.isFinite(Number(rug.lpLockedPct))) locks.push(Number(rug.lpLockedPct));
    if (locks.length) lpLocked = Math.max(...locks);
    mintRevoked = rug.mintAuthority == null;
    freezeRevoked = rug.freezeAuthority == null;
    score = Number(rug.score_normalised ?? NaN);
    if (!Number.isFinite(score)) score = null;
  }

  add('dev', `dev wallet < ${c.maxDevPct}%`, devPct != null && devPct < c.maxDevPct, devPct == null ? 'unknown' : `${devPct.toFixed(2)}%`);
  add('top10', `top 10 < ${c.maxTop10Pct}%`, top10 != null && top10 < c.maxTop10Pct, top10 == null ? 'unknown' : `${top10.toFixed(1)}%`);
  add('lp', 'LP locked', !c.requireLpLocked || (lpLocked != null && lpLocked >= 90), lpLocked == null ? 'unknown' : `${lpLocked.toFixed(0)}%`);
  if (c.requireMintRevoked) add('mint', 'mint authority revoked', mintRevoked === true, mintRevoked == null ? 'unknown' : String(mintRevoked));
  if (c.requireFreezeRevoked) add('freeze', 'freeze authority revoked', freezeRevoked === true, freezeRevoked == null ? 'unknown' : String(freezeRevoked));
  add('liq', `liquidity > $${(c.minLiquidityUsd / 1000).toFixed(0)}K`, info && info.liquidityUsd >= c.minLiquidityUsd, info ? `$${Math.round(info.liquidityUsd).toLocaleString()}` : 'unknown');
  add('pump', `not +${c.max1hChangePct}% in 1h`, info && info.change1h < c.max1hChangePct, info ? `${info.change1h.toFixed(0)}%` : 'unknown');
  add('score', 'rugcheck score ok', score != null && score <= c.maxRugScore, score == null ? 'unknown' : String(score));
  add('holds', 'smart wallet still holds', smartStillHolds, smartStillHolds ? 'yes' : 'sold');

  return { passed: checks.every(x => x.ok), checks, score };
}
