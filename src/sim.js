// Fully simulated Solana memecoin market + smart wallets. Same interface as the real providers.
import { EventEmitter } from './emitter.js';


const NAMES = ['JIMMY', 'PERRO', 'BASKET', 'JAOJIU', 'DCTY', 'AMEND', 'RINGS', 'DUH', 'HOGE', 'NALA', 'MAX', 'BONKER', 'WIFHAT', 'GROKI', 'PEPU', 'MOODENG', 'CHILL', 'TURBO', 'ZOOT', 'FWOG'];
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const fakeAddr = () => Array.from(crypto.getRandomValues(new Uint8Array(44)), b => B58[b % 58]).join('');
const rnd = (a, b) => a + Math.random() * (b - a);
const gauss = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

export class SimMarket extends EventEmitter {
  constructor() {
    super();
    this.solUsd = 182;
    this.tokens = new Map();
    this.wallets = Array.from({ length: 9 }, fakeAddr);
    this.holdings = new Map(); // wallet|mint -> bool
    this.nameIdx = 0;
    this.timer = null;
    this.pinned = new Set();
  }

  pin(mint) { this.pinned.add(mint); }

  start() {
    for (let i = 0; i < 4; i++) this.spawnToken();
    this.timer = setInterval(() => this.tick(), 1000);
    this.emit('log', { role: 'SCOUT', msg: `sim market online · ${this.wallets.length} smart wallets` });
  }
  stop() { clearInterval(this.timer); }

  spawnToken() {
    const sym = NAMES[this.nameIdx++ % NAMES.length];
    const mint = fakeAddr();
    const regimeRoll = Math.random();
    const regime = regimeRoll < 0.5 ? 'pump' : regimeRoll < 0.78 ? 'chop' : 'rug';
    const mcap = rnd(150e3, 3e6);
    const supply = 1e9;
    const priceUsd = mcap / supply;
    const t = {
      mint, symbol: sym, name: sym.toLowerCase(), imageUrl: '',
      priceUsd, supply, regime, born: Date.now(),
      liquidityUsd: rnd(8e3, 120e3), vol24: rnd(40e3, 2e6), txns24: Math.floor(rnd(800, 40000)),
      change1h: rnd(-20, 140),
      devPct: Math.random() < 0.85 ? rnd(0, 4.5) : rnd(6, 20),
      top10: Math.random() < 0.8 ? rnd(12, 33) : rnd(36, 70),
      lpLocked: Math.random() < 0.85 ? 100 : rnd(0, 60),
      mintAuth: Math.random() < 0.08 ? fakeAddr() : null,
      freezeAuth: Math.random() < 0.05 ? fakeAddr() : null,
      score: Math.floor(rnd(1, 45)),
      honeypot: Math.random() < 0.07,
      taxBps: Math.random() < 0.06 ? Math.floor(rnd(100, 1000)) : 0,
      buyers: new Set(),
    };
    this.tokens.set(mint, t);
    return t;
  }

  tick() {
    this.solUsd *= 1 + gauss() * 0.0004;
    const now = Date.now();
    for (const t of this.tokens.values()) {
      const age = (now - t.born) / 1000;
      let drift = 0, vol = 0.012;
      if (t.regime === 'pump') { drift = age < 240 ? 0.0028 : -0.0012; vol = 0.016; }
      if (t.regime === 'chop') { drift = 0.0001; vol = 0.012; }
      if (t.regime === 'rug') { drift = age < 60 ? 0.002 : age < 75 ? -0.035 : -0.002; vol = 0.02; }
      t.priceUsd *= Math.exp(drift + gauss() * vol);
      t.vol24 += rnd(100, 4000);
      t.txns24 += Math.floor(rnd(0, 12));
      if (t.regime === 'rug' && age > 60 && age < 75) t.liquidityUsd *= 0.85;
    }
    // smart-wallet activity
    if (Math.random() < 0.12) this.smartBuy();
    if (Math.random() < 0.05) this.smartSell();
    // recycle old tokens
    for (const [m, t] of this.tokens) if (now - t.born > 15 * 60_000 && !this.anyHolder(m) && !this.pinned.has(m)) this.tokens.delete(m);
    if (this.tokens.size < 4) this.spawnToken();
  }

  anyHolder(mint) {
    for (const [k, v] of this.holdings) if (v && k.endsWith(`|${mint}`)) return true;
    return false;
  }

  smartBuy() {
    const fresh = [...this.tokens.values()].filter(t => (Date.now() - t.born) < 120_000);
    const t = fresh.length && Math.random() < 0.7 ? fresh[Math.floor(Math.random() * fresh.length)] : this.spawnToken();
    const n = Math.random() < 0.55 ? 1 : Math.random() < 0.7 ? 2 : 3;
    for (let i = 0; i < n; i++) {
      const w = this.wallets[Math.floor(Math.random() * this.wallets.length)];
      this.holdings.set(`${w}|${t.mint}`, true);
      t.buyers.add(w);
      const sol = rnd(0.5, 8);
      this.emit('trade', { side: 'buy', wallet: w, mint: t.mint, uiAmount: (sol * this.solUsd) / t.priceUsd, solDelta: -sol, sig: `sim-${fakeAddr().slice(0, 16)}`, time: Date.now() });
    }
  }

  smartSell() {
    const held = [...this.holdings].filter(([, v]) => v);
    if (!held.length) return;
    const [k] = held[Math.floor(Math.random() * held.length)];
    const [w, mint] = k.split('|');
    const t = this.tokens.get(mint);
    if (!t || Date.now() - t.born < 90_000) return;
    this.holdings.set(k, false);
    this.emit('trade', { side: 'sell', wallet: w, mint, uiAmount: 1, solDelta: rnd(0.3, 10), soldAll: true, sig: `sim-${fakeAddr().slice(0, 16)}`, time: Date.now() });
  }

  // ---- provider interface ----
  async getSolUsd() { return this.solUsd; }
  info(t) {
    return {
      mint: t.mint, symbol: t.symbol, name: t.name, imageUrl: '',
      priceUsd: t.priceUsd, priceSol: t.priceUsd / this.solUsd,
      liquidityUsd: t.liquidityUsd, mcap: t.priceUsd * t.supply, vol24: t.vol24, txns24: t.txns24,
      change1h: t.change1h, change24h: t.change1h, dexId: 'raydium', updatedAt: Date.now(),
    };
  }
  async getTokenInfo(mint) { const t = this.tokens.get(mint); return t ? this.info(t) : null; }
  async getTokenInfos(mints) { const o = {}; for (const m of mints) { const t = this.tokens.get(m); if (t) o[m] = this.info(t); } return o; }
  async getRugReport(mint) {
    const t = this.tokens.get(mint);
    if (!t) return null;
    const holders = [{ owner: 'DEV', pct: t.devPct }];
    let left = t.top10 - t.devPct;
    for (let i = 0; i < 9; i++) { const p = Math.max(0.1, left / (9 - i) * rnd(0.6, 1.4)); holders.push({ owner: `H${i}`, pct: Math.min(p, Math.max(left, 0.1)) }); left -= p; }
    return {
      creator: 'DEV', topHolders: holders.sort((a, b) => b.pct - a.pct), token: { supply: t.supply },
      markets: [{ lp: { lpLockedPct: t.lpLocked } }], mintAuthority: t.mintAuth, freezeAuthority: t.freezeAuth, score_normalised: t.score,
    };
  }
  async honeypotCheck(mint, sizeSol) {
    const t = this.tokens.get(mint);
    if (!t) return { buyRoute: false, sellRoute: false, error: 'unknown token' };
    if (t.honeypot) return { buyRoute: true, sellRoute: false, error: 'sell: no route', priceImpactPct: rnd(0.2, 3) };
    const impact = (sizeSol * this.solUsd) / Math.max(t.liquidityUsd, 1) * 100;
    return { buyRoute: true, sellRoute: true, priceImpactPct: impact, roundTripLossPct: impact * 2 + 0.6 + t.taxBps / 50, route: 'Raydium' };
  }
  async getMintInfo(mint) {
    const t = this.tokens.get(mint);
    return { decimals: 6, program: t?.taxBps ? 'token2022' : 'spl', transferFeeBps: t?.taxBps || 0, permanentDelegate: false, nonTransferable: false, transferHook: false, defaultFrozen: false };
  }
  async holds(wallet, mint) { return !!this.holdings.get(`${wallet}|${mint}`); }
}
