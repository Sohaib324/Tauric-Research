// Persistent learning data: per-wallet scores and the token / developer blacklist.
import { config } from './config.js';

const SCORE_KEY = 'rit.walletScores.v1';
const BL_KEY = 'rit.blacklist.v1';

const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || '') || d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full */ } };

// ------------------------------------------------------------------ wallet scores
export const scores = {
  data: load(SCORE_KEY, {}),

  get(w) { return this.data[w] || (this.data[w] = { trades: 0, wins: 0, pnlSol: 0, lastAt: 0, disabled: false, reason: '', manual: false }); },

  isDisabled(w) { return !!this.data[w]?.disabled; },

  /** Records one closed copy-trade for every wallet it was copied from. Returns wallets that got auto-disabled. */
  record(wallets, pnlSol) {
    const off = [];
    const share = wallets.length ? pnlSol / wallets.length : 0;
    for (const w of wallets) {
      const s = this.get(w);
      s.trades += 1;
      if (pnlSol > 0) s.wins += 1;
      s.pnlSol += share;
      s.lastAt = Date.now();
      if (config.autoDisableWallets && !s.disabled && !s.manual && s.trades >= config.scoreMinTrades) {
        const wr = (s.wins / s.trades) * 100;
        if (wr < config.scoreMinWinRate) { s.disabled = true; s.reason = `win rate ${wr.toFixed(0)}% < ${config.scoreMinWinRate}%`; }
        else if (s.pnlSol <= -config.scoreMaxLossSol) { s.disabled = true; s.reason = `lost ${(-s.pnlSol).toFixed(3)} SOL`; }
        if (s.disabled) off.push({ wallet: w, reason: s.reason });
      }
    }
    save(SCORE_KEY, this.data);
    return off;
  },

  /** Manual on/off from the UI. A manual choice is never overridden by auto-disable. */
  set(w, enabled) {
    const s = this.get(w);
    s.disabled = !enabled; s.manual = true; s.reason = enabled ? '' : 'turned off by you';
    save(SCORE_KEY, this.data);
  },

  reset(w) { delete this.data[w]; save(SCORE_KEY, this.data); },

  list(wallets) {
    return wallets.map(w => {
      const s = this.data[w] || { trades: 0, wins: 0, pnlSol: 0, disabled: false, reason: '' };
      return { wallet: w, trades: s.trades, winRate: s.trades ? (s.wins / s.trades) * 100 : 0, pnlSol: s.pnlSol, disabled: !!s.disabled, reason: s.reason || '' };
    });
  },
};

// ------------------------------------------------------------------ blacklist
export const blacklist = {
  data: load(BL_KEY, { mints: {}, devs: {} }),

  mint(m) { return this.data.mints[m]; },
  dev(d) { return d ? this.data.devs[d] : undefined; },

  addMint(m, reason) { this.data.mints[m] = { reason, at: Date.now() }; this.trim(); save(BL_KEY, this.data); },
  addDev(d, reason) { if (!d) return; this.data.devs[d] = { reason, at: Date.now() }; this.trim(); save(BL_KEY, this.data); },

  trim() {
    for (const k of ['mints', 'devs']) {
      const e = Object.entries(this.data[k]);
      if (e.length > 2000) this.data[k] = Object.fromEntries(e.sort((a, b) => b[1].at - a[1].at).slice(0, 1500));
    }
  },
  clear() { this.data = { mints: {}, devs: {} }; save(BL_KEY, this.data); },
  counts() { return { mints: Object.keys(this.data.mints).length, devs: Object.keys(this.data.devs).length }; },
};
