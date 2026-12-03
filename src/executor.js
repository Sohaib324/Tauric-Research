// Order execution. PaperExecutor = fake fills at market price. LiveExecutor = real Jupiter swaps.
import { PublicKey, VersionedTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { config, SOL_MINT } from './config.js';
import { fetchJson, sleep } from './util.js';

const PAPER_FEE_SOL = 0.000105;   // base + priority fee estimate per swap
const PAPER_IMPACT = 0.01;        // 1% assumed slippage / price impact each way

export class PaperExecutor {
  constructor(startingSol, getPriceSol) {
    this.kind = 'paper';
    this.sol = startingSol;
    this.getPriceSol = getPriceSol;   // async (mint) => priceSol
  }
  get address() { return 'PAPER-WALLET'; }
  async getSolBalance() { return this.sol; }
  restore(sol) { if (Number.isFinite(sol)) this.sol = sol; }

  async buy(mint, solAmount) {
    const price = await this.getPriceSol(mint);
    if (!(price > 0)) return { ok: false, error: 'no price' };
    if (this.sol < solAmount + PAPER_FEE_SOL) return { ok: false, error: 'insufficient SOL' };
    const fill = price * (1 + PAPER_IMPACT);
    const tokens = solAmount / fill;
    this.sol -= solAmount + PAPER_FEE_SOL;
    return { ok: true, sig: `paper-${Date.now().toString(36)}`, tokenAmountUi: tokens, solSpent: solAmount + PAPER_FEE_SOL, fillPriceSol: fill };
  }

  async sell(pos, fraction = 1) {
    const price = await this.getPriceSol(pos.mint);
    if (!(price > 0)) return { ok: false, error: 'no price' };
    const f = Math.min(1, Math.max(0, fraction));
    const tokens = pos.tokenAmountUi * f;
    const fill = price * (1 - PAPER_IMPACT);
    const sol = Math.max(0, tokens * fill - PAPER_FEE_SOL);
    this.sol += sol;
    return { ok: true, sig: `paper-${Date.now().toString(36)}`, solReceived: sol, fillPriceSol: fill, remainingUi: pos.tokenAmountUi - tokens };
  }
}


export class LiveExecutor {
  constructor(connection, keypair) {
    this.kind = 'live';
    this.conn = connection;
    this.kp = keypair;
    this.pub = this.kp.publicKey;
  }
  get address() { return this.pub.toBase58(); }

  async getSolBalance() {
    return (await this.conn.getBalance(this.pub, 'confirmed')) / LAMPORTS_PER_SOL;
  }

  priorityFee() {
    const p = String(config.priorityFee).toLowerCase();
    if (p === 'auto' || p === '') return { priorityLevelWithMaxLamports: { maxLamports: 2_000_000, priorityLevel: 'high' } };
    return Number(p);
  }

  async quote(inputMint, outputMint, amountRaw, slippageBps) {
    const q = new URLSearchParams({ inputMint, outputMint, amount: String(amountRaw), slippageBps: String(slippageBps), restrictIntermediateTokens: 'true' });
    const r = await fetchJson(`${config.jupiterApi}/quote?${q}`, {}, { timeoutMs: 10000, retries: 2 });
    if (!r || r.error || !r.outAmount) throw new Error(`quote failed: ${r?.error || 'no route'}`);
    return r;
  }

  async swap(quoteResponse) {
    const jito = config.execMode === 'jito';
    const body = {
      quoteResponse,
      userPublicKey: this.address,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: jito ? { jitoTipLamports: Math.max(1000, Math.floor(config.jitoTipLamports)) } : this.priorityFee(),
    };
    const r = await fetchJson(`${config.jupiterApi}/swap`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, { timeoutMs: 15000, retries: 1 });
    if (!r?.swapTransaction) throw new Error(`swap build failed: ${JSON.stringify(r).slice(0, 200)}`);
    const tx = VersionedTransaction.deserialize(Buffer.from(r.swapTransaction, 'base64'));
    tx.sign([this.kp]);
    const raw = tx.serialize();
    let sig = null;
    if (jito) {
      try { sig = await this.sendJito(raw); }
      catch (e) { this.lastJitoError = e.message; }
    }
    if (!sig) sig = await this.conn.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 3 });
    const conf = await this.conn.confirmTransaction({ signature: sig, blockhash: tx.message.recentBlockhash, lastValidBlockHeight: r.lastValidBlockHeight }, 'confirmed');
    if (conf.value.err) throw Object.assign(new Error(`tx failed on-chain: ${JSON.stringify(conf.value.err)}`), { sig });
    return sig;
  }

  /**
   * Sends through Jito's block engine as a bundle only (not visible in the public mempool,
   * so it cannot be sandwiched). The Jito tip is already inside the transaction from Jupiter.
   */
  async sendJito(raw) {
    const url = config.jitoUrl + (config.jitoUrl.includes('?') ? '&' : '?') + 'bundleOnly=true';
    const r = await fetchJson(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: [Buffer.from(raw).toString('base64'), { encoding: 'base64' }] }),
    }, { timeoutMs: 8000, retries: 1 });
    if (!r?.result) throw new Error(`jito: ${JSON.stringify(r?.error || r).slice(0, 120)}`);
    return r.result;
  }

  /** Actual token & SOL change for our wallet in a confirmed tx. */
  async readDeltas(sig, mint) {
    for (let i = 0; i < 6; i++) {
      const tx = await this.conn.getParsedTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
      if (tx?.meta) {
        const me = this.address;
        const sum = arr => (arr || []).filter(b => b.owner === me && b.mint === mint).reduce((s, b) => s + Number(b.uiTokenAmount.uiAmount || 0), 0);
        const keys = tx.transaction.message.accountKeys.map(k => k.pubkey.toBase58());
        const i0 = keys.indexOf(me);
        const sol = i0 >= 0 ? (tx.meta.postBalances[i0] - tx.meta.preBalances[i0]) / LAMPORTS_PER_SOL : 0;
        return { token: sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances), sol };
      }
      await sleep(1500);
    }
    return null;
  }

  async tokenBalanceRaw(mint) {
    const r = await this.conn.getParsedTokenAccountsByOwner(this.pub, { mint: new PublicKey(mint) });
    let raw = 0n, ui = 0, decimals = 0;
    for (const a of r.value) {
      const t = a.account.data.parsed.info.tokenAmount;
      raw += BigInt(t.amount); ui += Number(t.uiAmount || 0); decimals = t.decimals;
    }
    return { raw, ui, decimals };
  }

  async buy(mint, solAmount) {
    try {
      const lamports = Math.floor(solAmount * LAMPORTS_PER_SOL);
      const q = await this.quote(SOL_MINT, mint, lamports, config.slippageBps);
      const sig = await this.swap(q);
      const d = await this.readDeltas(sig, mint);
      const tokens = d && d.token > 0 ? d.token : null;
      const bal = tokens == null ? await this.tokenBalanceRaw(mint) : null;
      const tokenAmountUi = tokens ?? bal.ui;
      const solSpent = d ? -d.sol : solAmount;
      return { ok: true, sig, tokenAmountUi, solSpent, fillPriceSol: tokenAmountUi > 0 ? solSpent / tokenAmountUi : 0 };
    } catch (e) {
      return { ok: false, error: e.message, sig: e.sig };
    }
  }

  /** Sells the full balance. Retries with wider slippage — exits must go through. */
  async sell(pos, fraction = 1) {
    let lastErr;
    const f = Math.min(1, Math.max(0, fraction));
    for (const slip of [config.slippageBps, config.slippageBps * 2, Math.min(config.slippageBps * 4, 4900)]) {
      try {
        const bal = await this.tokenBalanceRaw(pos.mint);
        if (bal.raw === 0n) return { ok: true, sig: 'none', solReceived: 0, note: 'no balance', remainingUi: 0 };
        const amount = f >= 0.999 ? bal.raw : (bal.raw * BigInt(Math.round(f * 1e6))) / 1000000n;
        if (amount === 0n) return { ok: false, error: 'amount too small' };
        const q = await this.quote(pos.mint, SOL_MINT, amount.toString(), slip);
        const sig = await this.swap(q);
        const d = await this.readDeltas(sig, pos.mint);
        const solReceived = d ? d.sol : Number(q.outAmount) / LAMPORTS_PER_SOL;
        const soldUi = bal.decimals != null ? Number(amount) / 10 ** bal.decimals : bal.ui * f;
        const remainingUi = f >= 0.999 ? 0 : Math.max(0, bal.ui - soldUi);
        return { ok: true, sig, solReceived, fillPriceSol: soldUi > 0 ? solReceived / soldUi : 0, remainingUi };
      } catch (e) {
        lastErr = e;
        await sleep(1500);
      }
    }
    return { ok: false, error: lastErr?.message || 'sell failed' };
  }
}
