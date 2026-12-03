// Copy-trading engine: smart-wallet signals -> rug guard -> sizing/risk -> entry -> exit management.
import { EventEmitter } from './emitter.js';
import { config } from './config.js';
import { evaluateSafety } from './market.js';
import { shortAddr, todayKey, fmtPct, sleep } from './util.js';
import { scores, blacklist } from './store.js';

const MAX_LOGS = 250;

export class Engine extends EventEmitter {
  /**
   * @param {object} o
   * @param {object} o.provider   market provider: getTokenInfo, getTokenInfos, getRugReport, getSolUsd
   * @param {object} o.watcher    EventEmitter emitting 'trade' and 'log'; has holds(wallet,mint)
   * @param {object} o.executor   PaperExecutor | LiveExecutor
   * @param {string} o.mode
   */
  constructor({ provider, watcher, executor, mode }) {
    super();
    this.provider = provider;
    this.watcher = watcher;
    this.exec = executor;
    this.mode = mode;
    this.stateKey = `rit.state.${mode}`;

    this.solUsd = 0;
    this.solBalance = 0;
    this.startEquity = null;
    this.startedAt = Date.now();
    this.athEquity = 0;
    this.equityHistory = [];
    this.positions = [];
    this.closed = [];
    this.logs = [];
    this.signals = new Map();       // mint -> {wallets:Set, first, last, symbol}
    this.evaluated = new Map();     // mint -> ts of last safety evaluation
    this.tokenCache = new Map();    // mint -> info
    this.checksCache = new Map();   // mint -> last safety checks
    this.target = null;             // radar focus {mint, symbol, wallets, status, pnlUsd, imageUrl}
    this.intel = null;              // {info, checks}
    this.paused = false;
    this.killed = false;
    this.daily = { date: todayKey(), realizedSol: 0 };
    this.lossStreak = 0;
    this.cooldownUntil = 0;
    this.busy = new Set();
    this.lastToast = null;
    this.timers = [];
  }

  // ---------------------------------------------------------------- lifecycle
  async start() {
    this.restore();
    for (let attempt = 1; ; attempt++) {
      try {
        this.solUsd = (await this.provider.getSolUsd()) || this.solUsd;
        this.solBalance = await this.exec.getSolBalance();
        break;
      } catch (e) {
        this.log('ERROR', `startup: ${e.message} · retry ${attempt} in 10s (check internet / RPC_URL)`);
        await sleep(10_000);
      }
    }
    if (this.startEquity == null) {
      this.startEquity = this.solBalance;
      this.startedAt = Date.now();
    }
    this.watcher.on('trade', ev => this.onSmartTrade(ev).catch(e => this.log('ERROR', e.message)));
    this.watcher.on('log', ({ role, msg }) => this.log(role, msg));

    this.log('SYSTEM', `engine online · mode=${this.mode.toUpperCase()} · wallet ${shortAddr(this.exec.address)} · ${this.solBalance.toFixed(3)} SOL`);
    this.toast(this.mode === 'live' ? 'Wallet connected · LIVE' : `Wallet connected · ${this.mode.toUpperCase()}`);

    const fast = this.mode === 'sim' ? 1000 : 3000;
    this.timers.push(setInterval(() => this.manage().catch(e => this.log('ERROR', `manage: ${e.message}`)), fast));
    this.timers.push(setInterval(() => this.sample(), this.mode === 'sim' ? 3000 : 10_000));
    this.timers.push(setInterval(() => this.persist(), 15_000));
    this.timers.push(setInterval(() => this.refreshBalance(), 30_000));
    this.timers.push(setInterval(() => this.emitUpdate(), 1000));
    this.sample();
  }

  stop() { this.timers.forEach(clearInterval); this.persist(); }

  // ---------------------------------------------------------------- logging
  log(role, msg) {
    const e = { t: Date.now(), role, msg };
    this.logs.push(e);
    if (this.logs.length > MAX_LOGS) this.logs.shift();
    this.emit('log', e);
    console.log(`[RIT] ${role} ${msg}`);
  }
  toast(msg, kind = 'info') {
    this.lastToast = { t: Date.now(), msg, kind };
    this.emit('toast', this.lastToast);
  }

  // ---------------------------------------------------------------- signals
  async onSmartTrade(ev) {
    const info = await this.tokenInfo(ev.mint);
    const sym = info?.symbol ? `$${info.symbol}` : shortAddr(ev.mint);

    if (ev.side === 'sell') {
      const sig = this.signals.get(ev.mint);
      if (sig) sig.wallets.delete(ev.wallet);
      this.log('TRACK', `${shortAddr(ev.wallet)} sold ${sym}${ev.soldAll ? ' (all)' : ''}`);
      const pos = this.positions.find(p => p.mint === ev.mint && p.status === 'open');
      if (pos && config.exitWhenSmartSells && pos.copiedFrom.includes(ev.wallet)) {
        await this.exit(pos, 'smart wallet exited');
      }
      return;
    }

    // BUY
    if (scores.isDisabled(ev.wallet)) {
      this.log('FILTER', `${sym} ignored: ${shortAddr(ev.wallet)} is switched off (${scores.get(ev.wallet).reason})`);
      return;
    }
    const now = Date.now();
    let s = this.signals.get(ev.mint);
    if (!s || now - s.last > config.confluenceWindowSec * 1000) {
      s = { wallets: new Set(), first: now, last: now, symbol: info?.symbol };
      this.signals.set(ev.mint, s);
    }
    s.wallets.add(ev.wallet);
    s.last = now;
    const lag = ev.delayMs != null ? ` · ${(ev.delayMs / 1000).toFixed(1)}s ${ev.via || ''}` : '';
    this.log('SCOUT', `${sym} ${shortAddr(ev.wallet)} buying · ${Math.abs(ev.solDelta || 0).toFixed(2)} SOL${lag}`);

    this.target = { mint: ev.mint, symbol: info?.symbol || '???', imageUrl: info?.imageUrl || '', wallets: s.wallets.size, status: 'ACQUIRING', pnlUsd: 0 };
    if (info) this.intel = { info, checks: this.checksCache.get(ev.mint) || [], smartWallets: s.wallets.size };

    if (s.wallets.size < config.minSmartWallets) {
      this.log('ANALYST', `${sym} ${s.wallets.size}/${config.minSmartWallets} smart wallets · waiting for confluence`);
      return;
    }
    await this.considerEntry(ev.mint, s);
  }

  async considerEntry(mint, s) {
    if (this.positions.some(p => p.mint === mint && p.status !== 'closed')) return;
    if (this.busy.has(mint)) return;
    const last = this.evaluated.get(mint) || 0;
    if (Date.now() - last < 60_000) return;
    this.evaluated.set(mint, Date.now());
    this.busy.add(mint);
    try {
      const info = await this.tokenInfo(mint, true);
      if (!info) { this.log('FILTER', `${shortAddr(mint)} no market data · SKIP`); return; }
      const sym = `$${info.symbol}`;

      const bm = blacklist.mint(mint);
      if (bm) { this.log('FILTER', `${sym} blacklisted (${bm.reason}) · SKIP`); if (this.target?.mint === mint) this.target.status = 'REJECTED'; return; }

      const size = this.sizeFor(s);
      const [rug, hp, mintInfo, still] = await Promise.all([
        this.provider.getRugReport(mint).catch(e => { this.log('ANALYST', `${sym} rugcheck unavailable (${e.message.slice(0, 60)})`); return null; }),
        config.honeypotCheck && this.provider.honeypotCheck ? this.provider.honeypotCheck(mint, size).catch(e => ({ sellRoute: false, error: e.message })) : null,
        this.provider.getMintInfo ? this.provider.getMintInfo(mint).catch(() => null) : null,
        Promise.all([...s.wallets].map(w => this.watcher.holds(w, mint))).then(r => r.some(Boolean)).catch(() => true),
      ]);
      const bd = blacklist.dev(rug?.creator);
      if (bd) { this.log('FILTER', `${sym} developer ${shortAddr(rug.creator)} blacklisted (${bd.reason}) · SKIP`); if (this.target?.mint === mint) this.target.status = 'REJECTED'; return; }
      if (hp && !hp.sellRoute) this.log('FILTER', `${sym} HONEYPOT: no sell route (${hp.error || 'unknown'})`);

      const safety = evaluateSafety(info, rug, { smartStillHolds: still, hp, mintInfo });
      this.checksCache.set(mint, safety.checks);
      if (this.checksCache.size > 300) this.checksCache.delete(this.checksCache.keys().next().value);
      this.intel = { info, checks: safety.checks, smartWallets: s.wallets.size };
      if (!safety.passed) {
        const failed = safety.checks.filter(c => !c.ok).map(c => `${c.label} (${c.value})`).join(', ');
        this.log('FILTER', `${sym} failed rug guard: ${failed} · SKIP`);
        if (this.target?.mint === mint) this.target.status = 'REJECTED';
        return;
      }
      this.log('ANALYST', `${sym} ${safety.checks.length}/${safety.checks.length} safety checks passed`);

      const gate = await this.riskGate(size);
      if (gate) { this.log('FILTER', `${sym} blocked: ${gate}`); return; }

      await this.enter(info, s, size, rug?.creator || null);
    } finally {
      this.busy.delete(mint);
    }
  }

  /** Bigger entry when more smart wallets agree. */
  sizeFor(s) {
    const extra = Math.max(0, s.wallets.size - config.minSmartWallets);
    const size = config.tradeSizeSol * (1 + (config.sizeStepPct / 100) * extra);
    return Math.round(Math.min(Math.max(config.tradeSizeSol, config.maxTradeSizeSol || config.tradeSizeSol), size) * 1e4) / 1e4;
  }

  async riskGate(size = config.tradeSizeSol) {
    if (this.killed) return 'kill switch on';
    if (this.paused) return 'bot paused';
    if (Date.now() < this.cooldownUntil) return `cooldown after ${config.lossStreakPause} losses (${Math.ceil((this.cooldownUntil - Date.now()) / 60000)}m left)`;
    this.rollDay();
    if (-this.daily.realizedSol >= config.dailyLossLimitSol) return `daily loss limit ${config.dailyLossLimitSol} SOL reached`;
    const open = this.positions.filter(p => p.status === 'open').length;
    if (open >= config.maxOpenPositions) return `max open positions (${config.maxOpenPositions})`;
    const bal = await this.exec.getSolBalance();
    this.solBalance = bal;
    if (bal - size < config.minSolReserve) return `not enough SOL (${bal.toFixed(3)}) above reserve ${config.minSolReserve}`;
    return null;
  }

  // ---------------------------------------------------------------- execution
  async enter(info, s, size, creator) {
    const sym = `$${info.symbol}`;
    if (this.target?.mint === info.mint) this.target.status = 'ENTERING';
    this.log('SNIPER', `BUY ${size} SOL → ${sym} @ mc $${fmtK(info.mcap)} · ${s.wallets.size} wallet${s.wallets.size > 1 ? 's' : ''}`);
    const r = await this.exec.buy(info.mint, size);
    if (!r.ok) {
      this.log('ERROR', `${sym} buy failed: ${r.error}${r.sig ? ` (${r.sig})` : ''}`);
      if (this.target?.mint === info.mint) this.target.status = 'FAILED';
      return;
    }
    const pos = {
      id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      mint: info.mint, symbol: info.symbol, imageUrl: info.imageUrl,
      openedAt: Date.now(), entrySig: r.sig,
      solIn: r.solSpent, tokenAmountUi: r.tokenAmountUi,
      entryPriceSol: r.fillPriceSol || info.priceSol,
      lastPriceSol: info.priceSol, peakPriceSol: info.priceSol,
      trailArmed: false, status: 'open', copiedFrom: [...s.wallets],
      realizedSol: 0, tp1Done: false, creator,
    };
    this.positions.push(pos);
    this.provider.pin?.(info.mint);
    this.solBalance = await this.exec.getSolBalance();
    this.log('TRACK', `${sym} position open · ${fmtNum(pos.tokenAmountUi)} tokens · ${r.sig.startsWith('paper') ? 'paper fill' : `tx ${shortAddr(r.sig)}`}`);
    this.toast(`Bought ${sym} · ${size} SOL`);
    if (this.target?.mint === info.mint) this.target.status = 'LOCKED';
    this.persist();
  }

  async exit(pos, reason) {
    if (pos.status !== 'open' || this.busy.has(`x${pos.id}`)) return;
    this.busy.add(`x${pos.id}`);
    pos.status = 'closing';
    try {
      const pct = this.posPct(pos);
      this.log('EXIT', `$${pos.symbol} ${reason} · ${fmtPct(pct)} · selling`);
      const r = await this.exec.sell(pos);
      if (!r.ok) {
        pos.status = 'open';
        this.log('ERROR', `$${pos.symbol} SELL FAILED: ${r.error} · will retry`);
        this.toast(`Sell failed for $${pos.symbol}`, 'error');
        return;
      }
      pos.status = 'closed';
      pos.closedAt = Date.now();
      pos.exitSig = r.sig;
      pos.solOut = (pos.realizedSol || 0) + r.solReceived;
      pos.pnlSol = pos.solOut - pos.solIn;
      pos.pnlPct = (pos.pnlSol / pos.solIn) * 100;
      pos.pnlUsd = pos.pnlSol * this.solUsd;
      pos.reason = reason;
      this.positions = this.positions.filter(p => p !== pos);
      this.closed.push(pos);
      this.rollDay();
      this.daily.realizedSol += pos.pnlSol;
      this.solBalance = await this.exec.getSolBalance();
      this.learn(pos);
      const word = pos.pnlSol >= 0 ? 'took profit at' : 'stopped out at';
      this.log('EXIT', `$${pos.symbol} ${word} ${fmtPct(pos.pnlPct)} · ${pos.pnlSol >= 0 ? '+' : ''}${pos.pnlSol.toFixed(4)} SOL ($${pos.pnlUsd.toFixed(2)})`);
      this.toast(`$${pos.symbol} ${word} ${fmtPct(pos.pnlPct)}`, pos.pnlSol >= 0 ? 'win' : 'loss');
      if (this.target?.mint === pos.mint) { this.target.status = 'SESSION DONE'; this.target.pnlUsd = pos.pnlUsd; }
      this.persist();
    } finally {
      this.busy.delete(`x${pos.id}`);
    }
  }

  /** After every closed trade: wallet scores, loss-streak cooldown, blacklist. */
  learn(pos) {
    for (const off of scores.record(pos.copiedFrom || [], pos.pnlSol)) {
      this.log('FILTER', `wallet ${shortAddr(off.wallet)} switched off: ${off.reason}`);
      this.toast(`Wallet ${shortAddr(off.wallet)} switched off (${off.reason})`, 'error');
    }
    if (pos.pnlSol < 0) {
      this.lossStreak += 1;
      if (config.lossStreakPause > 0 && this.lossStreak >= config.lossStreakPause) {
        this.cooldownUntil = Date.now() + config.cooldownMin * 60_000;
        this.log('SYSTEM', `${this.lossStreak} losses in a row · cooldown ${config.cooldownMin} min`);
        this.toast(`${this.lossStreak} losses in a row · pausing ${config.cooldownMin} min`, 'error');
        this.lossStreak = 0;
      }
    } else this.lossStreak = 0;
    if (config.autoBlacklist && pos.pnlPct <= -Math.min(config.stopLossPct, 20)) {
      blacklist.addMint(pos.mint, `${pos.symbol} ${pos.pnlPct.toFixed(0)}%`);
      if (pos.pnlPct <= -50 && pos.creator) {
        blacklist.addDev(pos.creator, `rugged $${pos.symbol} ${pos.pnlPct.toFixed(0)}%`);
        this.log('FILTER', `dev ${shortAddr(pos.creator)} blacklisted after $${pos.symbol} ${pos.pnlPct.toFixed(0)}%`);
      }
    }
  }

  /** Sells part of a position (e.g. half at 2x) and keeps the rest running. */
  async partialExit(pos, fraction, reason) {
    if (pos.status !== 'open' || this.busy.has(`x${pos.id}`)) return;
    this.busy.add(`x${pos.id}`);
    pos.status = 'closing';
    try {
      this.log('EXIT', `$${pos.symbol} ${reason} · selling ${(fraction * 100).toFixed(0)}%`);
      const r = await this.exec.sell(pos, fraction);
      pos.status = 'open';
      if (!r.ok) { this.log('ERROR', `$${pos.symbol} partial sell failed: ${r.error}`); return; }
      pos.realizedSol = (pos.realizedSol || 0) + r.solReceived;
      pos.tokenAmountUi = r.remainingUi != null ? r.remainingUi : pos.tokenAmountUi * (1 - fraction);
      pos.tp1Done = true;
      this.solBalance = await this.exec.getSolBalance();
      const back = (pos.realizedSol / pos.solIn) * 100;
      this.log('EXIT', `$${pos.symbol} took ${r.solReceived.toFixed(4)} SOL off the table · ${back.toFixed(0)}% of cost back`);
      this.toast(`$${pos.symbol} partial profit · ${r.solReceived.toFixed(3)} SOL`, 'win');
      this.persist();
    } finally {
      this.busy.delete(`x${pos.id}`);
    }
  }

  posPnlSol(pos) { return pos.tokenAmountUi * (pos.lastPriceSol || pos.entryPriceSol) + (pos.realizedSol || 0) - pos.solIn; }

  posPct(pos) { return pos.entryPriceSol > 0 ? (pos.lastPriceSol / pos.entryPriceSol - 1) * 100 : 0; }

  async manage() {
    const open = this.positions.filter(p => p.status === 'open');
    if (!open.length) return;
    const infos = await this.provider.getTokenInfos(open.map(p => p.mint));
    for (const pos of open) {
      const info = infos[pos.mint];
      if (info) { this.tokenCache.set(pos.mint, info); pos.lastPriceSol = info.priceSol; }
      if (!(pos.lastPriceSol > 0)) continue;
      pos.peakPriceSol = Math.max(pos.peakPriceSol, pos.lastPriceSol);
      const pct = this.posPct(pos);
      const fromPeak = (pos.lastPriceSol / pos.peakPriceSol - 1) * 100;
      const peakPct = (pos.peakPriceSol / pos.entryPriceSol - 1) * 100;
      if (this.target?.mint === pos.mint) this.target.pnlUsd = this.posPnlSol(pos) * this.solUsd;

      if (config.tp1Pct > 0 && !pos.tp1Done && pct >= config.tp1Pct && config.tp1SellPct > 0 && config.tp1SellPct < 100) {
        await this.partialExit(pos, config.tp1SellPct / 100, `+${config.tp1Pct}% hit`);
        continue;
      }

      if (!pos.trailArmed && peakPct >= config.trailActivatePct) {
        pos.trailArmed = true;
        this.log('TRACK', `$${pos.symbol} ${fmtPct(pct)} · trailing stop armed (${config.trailPct}% from peak)`);
      }
      let reason = null;
      if (pct <= -config.stopLossPct) reason = `stop-loss ${-config.stopLossPct}%`;
      else if (config.takeProfitPct > 0 && pct >= config.takeProfitPct) reason = `take-profit +${config.takeProfitPct}%`;
      else if (pos.trailArmed && fromPeak <= -config.trailPct) reason = `trailing stop (peak ${fmtPct(peakPct)})`;
      else if (config.maxHoldMin > 0 && Date.now() - pos.openedAt > config.maxHoldMin * 60_000) reason = `time stop ${config.maxHoldMin}m`;
      if (reason) await this.exit(pos, reason);
    }
  }

  // ---------------------------------------------------------------- data helpers
  async tokenInfo(mint, fresh = false) {
    const c = this.tokenCache.get(mint);
    if (c && !fresh && Date.now() - c.updatedAt < 20_000) return c;
    try {
      const i = await this.provider.getTokenInfo(mint);
      if (i) this.tokenCache.set(mint, i);
      return i || c || null;
    } catch { return c || null; }
  }

  async refreshBalance() {
    try {
      this.solUsd = (await this.provider.getSolUsd()) || this.solUsd;
      this.solBalance = await this.exec.getSolBalance();
    } catch { /* ignore */ }
  }

  rollDay() {
    const k = todayKey();
    if (this.daily.date !== k) this.daily = { date: k, realizedSol: 0 };
  }

  equitySol() {
    return this.solBalance + this.positions.reduce((s, p) => s + (p.tokenAmountUi * (p.lastPriceSol || p.entryPriceSol)), 0);
  }

  sample() {
    const eq = this.equitySol();
    this.equityHistory.push({ t: Date.now(), sol: eq });
    if (this.equityHistory.length > 1500) this.equityHistory.splice(0, this.equityHistory.length - 1500);
    if (eq > this.athEquity) this.athEquity = eq;
    if (this.mode === 'sim' && Math.random() < 0.08) this.provider.getSolUsd().then(v => { this.solUsd = v; });
  }

  // ---------------------------------------------------------------- controls
  async control(action, arg) {
    switch (action) {
      case 'pause': this.paused = true; this.log('SYSTEM', 'paused: no new entries'); break;
      case 'resume': this.paused = false; this.killed = false; this.cooldownUntil = 0; this.lossStreak = 0; this.log('SYSTEM', 'resumed'); break;
      case 'kill':
        this.killed = true; this.paused = true;
        this.log('SYSTEM', 'KILL SWITCH · closing all positions');
        for (const p of this.positions.filter(x => x.status === 'open')) await this.exit(p, 'kill switch');
        break;
      case 'close': {
        const p = this.positions.find(x => x.id === arg && x.status === 'open');
        if (p) await this.exit(p, 'manual close');
        break;
      }
      case 'reset':
        if (this.mode === 'live') throw new Error('reset is only for sim/paper');
        if (this.positions.length) throw new Error('close positions first');
        this.exec.restore(config.startingSol);
        this.solBalance = config.startingSol;
        this.startEquity = config.startingSol; this.startedAt = Date.now(); this.athEquity = 0;
        this.equityHistory = []; this.closed = []; this.daily = { date: todayKey(), realizedSol: 0 };
        this.sample();
        this.log('SYSTEM', `paper account reset to ${config.startingSol} SOL`);
        break;
      default: throw new Error(`unknown action ${action}`);
    }
    this.persist();
    this.emitUpdate();
  }

  // ---------------------------------------------------------------- persistence
  persist() {
    try {
      const s = {
        v: 1, mode: this.mode, startEquity: this.startEquity, startedAt: this.startedAt, athEquity: this.athEquity,
        equityHistory: this.equityHistory, positions: this.positions, closed: this.closed.slice(-300), daily: this.daily,
        paperSol: this.exec.kind === 'paper' ? this.solBalance : undefined, wallet: this.exec.address,
      };
      localStorage.setItem(this.stateKey, JSON.stringify(s));
    } catch (e) { console.error('persist failed', e.message); }
  }

  restore() {
    if (this.mode === 'sim') return; // sim tokens do not survive a restart
    try {
      const raw = localStorage.getItem(this.stateKey);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s.wallet && s.wallet !== this.exec.address) { this.log('SYSTEM', 'saved state belongs to another wallet · starting fresh'); return; }
      this.startEquity = s.startEquity; this.startedAt = s.startedAt; this.athEquity = s.athEquity || 0;
      this.equityHistory = s.equityHistory || []; this.closed = s.closed || []; this.daily = s.daily || this.daily;
      this.positions = (s.positions || []).map(p => ({ ...p, status: 'open' }));
      if (this.exec.kind === 'paper' && s.paperSol != null) this.exec.restore(s.paperSol);
      this.log('SYSTEM', `restored ${this.positions.length} open positions, ${this.closed.length} closed trades`);
    } catch (e) { this.log('ERROR', `restore failed: ${e.message}`); }
  }

  // ---------------------------------------------------------------- snapshot for UI
  snapshot() {
    const eq = this.equitySol();
    const pnlSol = eq - (this.startEquity || 0);
    const pnlPct = this.startEquity > 0 ? (pnlSol / this.startEquity) * 100 : 0;
    const wins = this.closed.filter(p => p.pnlSol > 0);
    const best = this.closed.reduce((m, p) => Math.max(m, p.pnlUsd ?? -Infinity), -Infinity);
    const worst = this.closed.reduce((m, p) => Math.min(m, p.pnlUsd ?? Infinity), Infinity);
    const recentTokens = [...this.tokenCache.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12)
      .map(i => ({ symbol: i.symbol, change: i.change1h }));
    return {
      mode: this.mode, wallet: this.exec.address, paused: this.paused || Date.now() < this.cooldownUntil, killed: this.killed, cooldown: Date.now() < this.cooldownUntil,
      solUsd: this.solUsd, solBalance: this.solBalance,
      equitySol: eq, equityUsd: eq * this.solUsd,
      startEquitySol: this.startEquity, startedAt: this.startedAt,
      pnlSol, pnlUsd: pnlSol * this.solUsd, pnlPct,
      multiple: this.startEquity > 0 ? eq / this.startEquity : 1,
      isAth: eq >= this.athEquity - 1e-9 && pnlSol > 0,
      stats: {
        best: Number.isFinite(best) ? best : 0,
        worst: Number.isFinite(worst) ? worst : 0,
        winRate: this.closed.length ? (wins.length / this.closed.length) * 100 : 0,
        copies: this.closed.length + this.positions.length,
        closed: this.closed.length,
        dailySol: this.daily.realizedSol,
      },
      equityHistory: downsample(this.equityHistory, 240).map(p => ({ t: p.t, usd: (p.sol - (this.startEquity || 0)) * this.solUsd })),
      positions: this.positions.map(p => ({
        id: p.id, symbol: p.symbol, mint: p.mint, status: p.status, openedAt: p.openedAt, trailArmed: p.trailArmed,
        solIn: p.solIn, valueSol: p.tokenAmountUi * p.lastPriceSol, pnlPct: this.posPct(p),
        pnlUsd: this.posPnlSol(p) * this.solUsd, tp1Done: !!p.tp1Done,
      })),
      closed: this.closed.slice(-30).reverse().map(p => ({ symbol: p.symbol, pnlPct: p.pnlPct, pnlUsd: p.pnlUsd, reason: p.reason, closedAt: p.closedAt, sig: p.exitSig })),
      target: this.target, intel: this.intel,
      ticker: recentTokens,
      smartWallets: this.mode === 'sim' ? this.provider.wallets.length : config.smartWallets.length,
      walletScores: scores.list(this.mode === 'sim' ? this.provider.wallets : config.smartWallets),
      blacklist: blacklist.counts(),
      cooldownUntil: this.cooldownUntil, lossStreak: this.lossStreak,
      logs: this.logs.slice(-60),
      toast: this.lastToast,
    };
  }

  emitUpdate() { this.emit('update', this.snapshot()); }
}

function downsample(arr, n) {
  if (arr.length <= n) return arr;
  const step = arr.length / n;
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr[Math.floor(i * step)]);
  out.push(arr[arr.length - 1]);
  return out;
}
function fmtK(n) { return n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : n.toFixed(0); }
function fmtNum(n) { return n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : n.toFixed(2); }
export { sleep };
