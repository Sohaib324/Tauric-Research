// Watches smart wallets on-chain and emits their token buys / sells.
import { EventEmitter } from './emitter.js';
import { PublicKey } from '@solana/web3.js';
import { config, SOL_MINT, USDC_MINT } from './config.js';
import { sleep, rateLimiter } from './util.js';

const USDT_MINT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYb';
const IGNORE = new Set([SOL_MINT, USDC_MINT, USDT_MINT]);

export class WalletWatcher extends EventEmitter {
  constructor(connection, wallets) {
    super();
    this.conn = connection;
    this.wallets = wallets;
    this.lastSig = new Map();       // wallet -> newest processed signature
    this.seen = new Set();          // processed signatures
    this.running = false;
    this.rpcLimit = rateLimiter(8, 1000); // stay under public-RPC limits
  }

  async start() {
    this.running = true;
    // Prime: remember the current newest signature so history is not replayed.
    for (const w of this.wallets) {
      try {
        await this.rpcLimit();
        const sigs = await this.conn.getSignaturesForAddress(new PublicKey(w), { limit: 1 });
        if (sigs[0]) this.lastSig.set(w, sigs[0].signature);
        this.emit('log', { role: 'SCOUT', msg: `watching ${w.slice(0, 4)}…${w.slice(-4)}` });
      } catch (e) {
        this.emit('log', { role: 'ERROR', msg: `cannot watch ${w}: ${e.message}` });
      }
    }
    this.loop();
  }

  stop() { this.running = false; }

  async loop() {
    while (this.running) {
      for (const w of this.wallets) {
        if (!this.running) break;
        try { await this.poll(w); } catch (e) { this.emit('log', { role: 'ERROR', msg: `poll ${w.slice(0, 4)}: ${e.message}` }); }
      }
      await sleep(config.walletPollSec * 1000);
    }
  }

  async poll(wallet) {
    await this.rpcLimit();
    const opts = { limit: 20 };
    const until = this.lastSig.get(wallet);
    if (until) opts.until = until;
    const sigs = await this.conn.getSignaturesForAddress(new PublicKey(wallet), opts);
    if (!sigs.length) return;
    this.lastSig.set(wallet, sigs[0].signature);
    for (const s of sigs.reverse()) {             // oldest first
      if (s.err || this.seen.has(s.signature)) continue;
      this.seen.add(s.signature);
      if (this.seen.size > 5000) this.seen.clear();
      await this.rpcLimit();
      const tx = await this.conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
      if (!tx || tx.meta?.err) continue;
      for (const ev of extractSwaps(tx, wallet)) {
        this.emit('trade', { ...ev, wallet, sig: s.signature, time: (s.blockTime || Date.now() / 1000) * 1000 });
      }
    }
  }

  /** True if `wallet` currently holds a non-zero balance of `mint`. */
  async holds(wallet, mint) {
    await this.rpcLimit();
    const r = await this.conn.getParsedTokenAccountsByOwner(new PublicKey(wallet), { mint: new PublicKey(mint) });
    return r.value.some(a => Number(a.account.data.parsed?.info?.tokenAmount?.uiAmount || 0) > 0);
  }
}

/** Returns [{side:'buy'|'sell', mint, uiAmount, decimals, solDelta}] for `owner` in a parsed tx. */
export function extractSwaps(tx, owner) {
  const pre = new Map(), post = new Map(), dec = new Map();
  for (const b of tx.meta?.preTokenBalances || []) if (b.owner === owner) { pre.set(b.mint, (pre.get(b.mint) || 0) + Number(b.uiTokenAmount.uiAmount || 0)); dec.set(b.mint, b.uiTokenAmount.decimals); }
  for (const b of tx.meta?.postTokenBalances || []) if (b.owner === owner) { post.set(b.mint, (post.get(b.mint) || 0) + Number(b.uiTokenAmount.uiAmount || 0)); dec.set(b.mint, b.uiTokenAmount.decimals); }

  const keys = tx.transaction.message.accountKeys.map(k => (k.pubkey?.toBase58 ? k.pubkey.toBase58() : String(k.pubkey || k)));
  const idx = keys.indexOf(owner);
  let solDelta = idx >= 0 ? ((tx.meta.postBalances[idx] || 0) - (tx.meta.preBalances[idx] || 0)) / 1e9 : 0;
  // wrapped SOL counts as SOL
  solDelta += (post.get(SOL_MINT) || 0) - (pre.get(SOL_MINT) || 0);

  const out = [];
  for (const mint of new Set([...pre.keys(), ...post.keys()])) {
    if (IGNORE.has(mint)) continue;
    const d = (post.get(mint) || 0) - (pre.get(mint) || 0);
    if (Math.abs(d) <= 0) continue;
    out.push({ side: d > 0 ? 'buy' : 'sell', mint, uiAmount: Math.abs(d), decimals: dec.get(mint), solDelta, soldAll: d < 0 && (post.get(mint) || 0) === 0 });
  }
  return out;
}
