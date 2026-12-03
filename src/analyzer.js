// Wallet check: replays a wallet's recent swaps and measures how its trades actually ended.
import { PublicKey } from '@solana/web3.js';
import { extractSwaps } from './wallets.js';
import { sleep } from './util.js';

/**
 * @returns {Promise<{address, txs, tokens, closed, open, wins, winRate, pnlSol, avgHoldMin, medianRetPct, best, worst, perDay, fastFlips, verdict, notes, rows}>}
 */
export async function analyzeWallet(conn, address, { limit = 200, onProgress = () => {} } = {}) {
  const pub = new PublicKey(address);
  const sigs = [];
  let before;
  while (sigs.length < limit) {
    const page = await conn.getSignaturesForAddress(pub, { limit: Math.min(100, limit - sigs.length), before });
    if (!page.length) break;
    sigs.push(...page.filter(s => !s.err));
    before = page[page.length - 1].signature;
    if (page.length < 100) break;
  }
  onProgress(`found ${sigs.length} transactions`);

  const per = new Map(); // mint -> {in, out, firstBuy, lastSell, buys, sells, soldAll}
  for (let i = 0; i < sigs.length; i += 10) {
    const chunk = sigs.slice(i, i + 10);
    let txs;
    try { txs = await conn.getParsedTransactions(chunk.map(s => s.signature), { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }); }
    catch { txs = []; for (const s of chunk) { try { txs.push(await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 })); } catch { txs.push(null); } await sleep(120); } }
    txs.forEach((tx, k) => {
      if (!tx || tx.meta?.err) return;
      const t = (tx.blockTime || chunk[k].blockTime || 0) * 1000;
      for (const ev of extractSwaps(tx, address)) {
        const m = per.get(ev.mint) || { mint: ev.mint, in: 0, out: 0, firstBuy: 0, lastSell: 0, buys: 0, sells: 0, soldAll: false };
        if (ev.side === 'buy') { m.in += Math.max(0, -ev.solDelta); m.buys++; m.firstBuy = m.firstBuy ? Math.min(m.firstBuy, t) : t; }
        else { m.out += Math.max(0, ev.solDelta); m.sells++; m.lastSell = Math.max(m.lastSell, t); if (ev.soldAll) m.soldAll = true; }
        per.set(ev.mint, m);
      }
    });
    onProgress(`read ${Math.min(i + 10, sigs.length)}/${sigs.length}`);
    await sleep(150);
  }

  const rows = [...per.values()].filter(m => m.buys > 0 && m.in > 0.001);
  const closed = rows.filter(m => m.soldAll && m.sells > 0);
  const rets = closed.map(m => (m.out / m.in - 1) * 100).sort((a, b) => a - b);
  const wins = closed.filter(m => m.out > m.in).length;
  const holds = closed.filter(m => m.lastSell > m.firstBuy).map(m => (m.lastSell - m.firstBuy) / 60000);
  const pnlSol = closed.reduce((s, m) => s + (m.out - m.in), 0);
  const times = sigs.map(s => (s.blockTime || 0) * 1000).filter(Boolean);
  const spanDays = times.length > 1 ? Math.max(1 / 24, (Math.max(...times) - Math.min(...times)) / 86400000) : 1;
  const fastFlips = holds.filter(h => h < 1).length;
  const avgHoldMin = holds.length ? holds.reduce((a, b) => a + b, 0) / holds.length : 0;
  const winRate = closed.length ? (wins / closed.length) * 100 : 0;

  const notes = [];
  if (closed.length < 5) notes.push('too few closed trades to judge');
  if (holds.length && fastFlips / holds.length > 0.4) notes.push('many trades closed in under 1 minute: too fast to copy');
  if (avgHoldMin && avgHoldMin < 3) notes.push('very short holds: copy delay will eat most of the profit');
  if (rows.length - closed.length > closed.length) notes.push('holds many unsold tokens (bags)');
  let verdict = 'avoid';
  if (closed.length >= 5 && winRate >= 50 && pnlSol > 0 && avgHoldMin >= 3) verdict = 'good to copy';
  else if (closed.length >= 5 && pnlSol > 0) verdict = 'maybe: profitable but risky to copy';

  return {
    address, txs: sigs.length, tokens: rows.length, closed: closed.length, open: rows.length - closed.length,
    wins, winRate, pnlSol, avgHoldMin, medianRetPct: rets.length ? rets[Math.floor(rets.length / 2)] : 0,
    best: rets.length ? rets[rets.length - 1] : 0, worst: rets.length ? rets[0] : 0,
    perDay: rows.length / spanDays, fastFlips, verdict, notes,
    rows: closed.sort((a, b) => (b.out - b.in) - (a.out - a.in)).slice(0, 12).map(m => ({ mint: m.mint, inSol: m.in, outSol: m.out, retPct: (m.out / m.in - 1) * 100, holdMin: m.lastSell > m.firstBuy ? (m.lastSell - m.firstBuy) / 60000 : 0 })),
  };
}
