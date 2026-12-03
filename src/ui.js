// RIT dashboard rendering.
export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n, sign = false) => { const a = Math.abs(n || 0); const s = a >= 1e6 ? (a / 1e6).toFixed(2) + 'M' : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); return ((n || 0) < 0 ? '-' : sign ? '+' : '') + '$' + s; };
const k = n => n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : (n || 0).toFixed(0);
const hhmm = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export const LOGO = `<svg viewBox="0 0 100 100" width="100%" height="100%"><defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff3db4"/><stop offset="1" stop-color="#56f0ff"/></linearGradient></defs><rect x="6" y="6" width="88" height="88" rx="22" fill="#1b0a22" stroke="url(#rg)" stroke-width="5"/><text x="50" y="63" text-anchor="middle" font-family="monospace" font-weight="900" font-size="34" fill="url(#rg)">RIT</text></svg>`;

const anim = {};
function tween(id, to, fmt) {
  const a = anim[id] || (anim[id] = { v: to, to });
  a.to = to;
  if (a.raf) return;
  const step = () => { a.v += (a.to - a.v) * 0.18; if (Math.abs(a.to - a.v) < 0.005) a.v = a.to; $(id).textContent = fmt(a.v); a.raf = a.v === a.to ? null : requestAnimationFrame(step); };
  a.raf = requestAnimationFrame(step);
}

function drawChart(hist) {
  const c = $('chart'), r = c.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  if (!r.width) return;
  c.width = r.width * dpr; c.height = r.height * dpr;
  const g = c.getContext('2d'); g.scale(dpr, dpr);
  const W = r.width, H = r.height;
  const sx = W * 0.5, sy = H * 0.62, sr = H * 0.42;
  const sg = g.createLinearGradient(0, sy - sr, 0, sy + sr);
  sg.addColorStop(0, '#ff7ad1'); sg.addColorStop(1, '#ff1493');
  g.save(); g.beginPath(); g.arc(sx, sy, sr, Math.PI, 0); g.closePath(); g.fillStyle = sg; g.globalAlpha = .55; g.fill(); g.restore();
  g.fillStyle = '#1e0623';
  for (let i = 0; i < 6; i++) { const y = sy - sr * 0.08 - i * sr * 0.15; g.fillRect(sx - sr, y, sr * 2, 2 + i * 0.4); }
  g.strokeStyle = '#ff3db455'; g.lineWidth = 1;
  for (let i = 0; i < 6; i++) { const y = sy + (H - sy) * (i / 5) ** 1.6; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  for (let i = -8; i <= 8; i++) { g.beginPath(); g.moveTo(sx + i * 12, sy); g.lineTo(sx + i * 70, H); g.stroke(); }
  if (!hist || hist.length < 2) return;
  const vals = hist.map(p => p.usd);
  let lo = Math.min(0, ...vals), hi = Math.max(0.01, ...vals); const pad = (hi - lo) * 0.15 || 1; lo -= pad; hi += pad;
  const X = i => 6 + (W - 12) * i / (hist.length - 1), Y = v => H - 8 - (H - 16) * (v - lo) / (hi - lo);
  g.setLineDash([3, 4]); g.strokeStyle = '#ffffff33'; g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(W, Y(0)); g.stroke(); g.setLineDash([]);
  const up = vals[vals.length - 1] >= 0;
  g.lineWidth = 2; g.strokeStyle = up ? '#ffe6f6' : '#ff4d6d'; g.shadowColor = up ? '#ff3db4' : '#ff4d6d'; g.shadowBlur = 10;
  g.beginPath(); hist.forEach((p, i) => i ? g.lineTo(X(i), Y(p.usd)) : g.moveTo(X(i), Y(p.usd))); g.stroke();
  g.shadowBlur = 0;
  g.fillStyle = '#fff'; g.beginPath(); g.arc(X(hist.length - 1), Y(vals[vals.length - 1]), 3.5, 0, 7); g.fill();
}

export function render(s) {
  if (s.killed) $('conn').textContent = '⛔ KILL SWITCH ON · no new trades';
  else if (s.cooldown) $('conn').textContent = `⏳ COOLDOWN after losses · ${Math.ceil((s.cooldownUntil - Date.now()) / 60000)} min left (Resume to skip)`;
  else if (s.paused) $('conn').textContent = '⏸ PAUSED · no new entries';
  else $('conn').textContent = '';
  tween('equity', s.equityUsd, v => usd(v));
  tween('pnl', s.pnlUsd, v => usd(v, true));
  $('pnl').className = 'pnl glow ' + (s.pnlUsd >= 0 ? 'green' : 'red');
  $('pnlPct').textContent = (s.pnlPct >= 0 ? '▲ +' : '▼ ') + s.pnlPct.toFixed(1) + '%';
  $('pnlPct').className = 'badge ' + (s.pnlPct >= 0 ? 'b-green' : 'b-pink');
  $('ath').style.display = s.isAth ? '' : 'none';
  $('solbal').textContent = '◎ ' + s.equitySol.toFixed(3) + ' SOL';
  $('since').textContent = hhmm(s.startedAt);
  const mult = Math.max(0, s.multiple);
  $('gTxt').textContent = mult.toFixed(2) + 'x';
  $('gArc').setAttribute('stroke-dasharray', `${Math.min(188, 188 * Math.min(mult, 3) / 3)} 252`);
  $('best').textContent = usd(s.stats.best, true);
  $('worst').textContent = usd(s.stats.worst);
  $('wr').textContent = s.stats.winRate.toFixed(0) + '%';
  $('wrBar').style.width = s.stats.winRate + '%';
  $('copies').textContent = s.stats.copies;
  drawChart(s.equityHistory);
  if (s.equityHistory.length) { $('t0').textContent = hhmm(s.equityHistory[0].t); $('t1').textContent = hhmm(s.equityHistory[s.equityHistory.length - 1].t); }
  $('ticker').textContent = s.ticker.length ? s.ticker.map(t => `$${t.symbol} ${t.change >= 0 ? '+' : ''}${(t.change || 0).toFixed(1)}%`).join('   ·   ') : 'waiting for smart-wallet activity…';

  const t = s.target;
  $('tw').textContent = s.smartWallets;
  if (t) {
    $('tok').innerHTML = t.imageUrl ? `<img src="${esc(t.imageUrl)}" alt="">` : esc((t.symbol || '?').slice(0, 4));
    $('tpnl').textContent = usd(t.pnlUsd || 0, true);
    $('tpnl').className = 'tpnl ' + ((t.pnlUsd || 0) >= 0 ? 'green' : 'red');
    const col = { LOCKED: 'green', ENTERING: 'amber', ACQUIRING: 'amber', 'SESSION DONE': 'green', REJECTED: 'red', FAILED: 'red' }[t.status] || 'dim';
    $('tstat').innerHTML = `<span class="${col}">● ${esc(t.status)}</span>`;
    $('blips').innerHTML = Array.from({ length: Math.min(t.wallets || 0, 8) }, (_, i) => { const a = i * 2.4 + 0.6, r = 22 + (i % 3) * 8; return `<circle cx="${50 + Math.cos(a) * r}" cy="${50 + Math.sin(a) * r}" r="2.2" fill="#39ff9f"><animate attributeName="opacity" values="1;.2;1" dur="${1 + i * .3}s" repeatCount="indefinite"/></circle>`; }).join('');
  }
  const it = s.intel;
  if (it && it.info) {
    $('isym').textContent = '$' + it.info.symbol;
    $('imc').textContent = 'MC $' + k(it.info.mcap);
    $('ivol').textContent = '$' + k(it.info.vol24);
    $('itx').textContent = k(it.info.txns24);
    $('ism').textContent = (it.smartWallets || t?.wallets || 0) + ' wallets';
    $('isize').textContent = (s.config?.tradeSizeSol ?? '') + ' SOL';
    $('ichecks').innerHTML = (it.checks && it.checks.length) ? it.checks.map(c => `<li class="${c.ok ? 'ok' : 'bad'}">${esc(c.label)}</li>`).join('') : '<li class="wait">evaluating…</li>';
  }
  $('feed').innerHTML = s.logs.slice(-11).map(l => `<div><span class="t">${new Date(l.t).toLocaleTimeString([], { hour12: false })}</span> <b class="r-${esc(l.role)}">${esc(l.role.padEnd(7))}</b> ${esc(l.msg)}</div>`).join('');
  $('posCount').textContent = s.positions.length;
  $('positions').innerHTML = s.positions.length ? s.positions.map(p => `<div class="pos"><span><b>$${esc(p.symbol)}</b> <span class="dim">${p.solIn.toFixed(3)} SOL${p.tp1Done ? ' · ½ sold' : ''}${p.trailArmed ? ' · trail' : ''}</span></span><span class="${p.pnlPct >= 0 ? 'green' : 'red'}">${p.pnlPct >= 0 ? '+' : ''}${p.pnlPct.toFixed(1)}% ${usd(p.pnlUsd, true)}</span><button class="xbtn" data-close="${esc(p.id)}">SELL</button></div>`).join('') : '<div class="small dim" style="padding:6px 0">no open positions</div>';
  $('tape').textContent = s.closed.length ? s.closed.slice(0, 12).map(c => `$${c.symbol} ${c.pnlPct >= 0 ? '+' : ''}${c.pnlPct.toFixed(1)}% (${usd(c.pnlUsd, true)})`).join('   ·   ') : 'no closed trades yet';
  $('closedList').innerHTML = s.closed.length ? s.closed.map(c => `<div class="pos" style="grid-template-columns:1fr auto"><span><b>$${esc(c.symbol)}</b> <span class="dim">${hhmm(c.closedAt)} · ${esc(c.reason)}</span></span><span class="${c.pnlUsd >= 0 ? 'green' : 'red'}">${c.pnlPct >= 0 ? '+' : ''}${c.pnlPct.toFixed(1)}% ${usd(c.pnlUsd, true)}</span></div>`).join('') : '<span class="dim">none yet</span>';
  $('resetBtn').style.display = s.mode === 'live' ? 'none' : '';
}

export function renderConfig(c) {
  $('warn').innerHTML = c.mode === 'live'
    ? '⚠ LIVE MODE: real swaps with real SOL. Memecoins can go to zero in seconds; a stop-loss is not guaranteed to fill. Keep the app open and the screen on while it trades.'
    : c.mode === 'paper' ? 'PAPER MODE: real market data and real smart-wallet signals, simulated fills. No money moves.' : 'SIM MODE: everything is simulated, including tokens and wallets.';
}

export function toastUI(t) {
  const d = document.createElement('div');
  d.className = 'toast ' + (t.kind || '');
  d.innerHTML = `<div style="width:22px;height:22px;flex:none">${LOGO}</div><div><div class="tiny">RIT</div>${esc(t.msg)}</div>`;
  $('toasts').prepend(d);
  setTimeout(() => d.remove(), 4500);
}

const sa = a => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function renderWallets(list, bl) {
  $('wList').innerHTML = list.length ? list.map(w => `
    <div class="pos" style="grid-template-columns:1fr auto auto">
      <span><b class="${w.disabled ? 'dim' : ''}">${sa(w.wallet)}</b><br><span class="dim">${w.trades} trades · ${w.winRate.toFixed(0)}% win · <span class="${w.pnlSol >= 0 ? 'green' : 'red'}">${w.pnlSol >= 0 ? '+' : ''}${w.pnlSol.toFixed(3)} SOL</span>${w.disabled ? ` · <span class="red">OFF: ${esc(w.reason)}</span>` : ''}</span></span>
      <button class="xbtn" style="border-color:#56f0ff;color:#56f0ff" data-analyze="${esc(w.wallet)}">CHECK</button>
      <button class="xbtn" style="${w.disabled ? 'border-color:#39ff9f;color:#39ff9f' : ''}" data-wtoggle="${esc(w.wallet)}">${w.disabled ? 'ON' : 'OFF'}</button>
    </div>`).join('') : '<div class="note">Add wallets above, then Save.</div>';
  $('blCount').textContent = `${bl.mints} tokens · ${bl.devs} developers`;
}

export function renderAnalysis(r, alreadyAdded) {
  const col = r.verdict === 'good to copy' ? 'green' : r.verdict.startsWith('maybe') ? 'amber' : 'red';
  const f = n => `${n >= 0 ? '+' : ''}${n.toFixed(0)}%`;
  $('aOut').innerHTML = `
    <div class="big ${col}" style="font-size:17px">${esc(r.verdict.toUpperCase())}</div>
    <div class="kv" style="font-size:10px">
      <div>CLOSED TRADES<b>${r.closed} <span class="dim">/ ${r.tokens}</span></b></div>
      <div>WIN RATE<b class="${r.winRate >= 50 ? 'green' : 'red'}">${r.winRate.toFixed(0)}%</b></div>
      <div>PNL (CLOSED)<b class="${r.pnlSol >= 0 ? 'green' : 'red'}">${r.pnlSol >= 0 ? '+' : ''}${r.pnlSol.toFixed(2)} SOL</b></div>
      <div>AVG HOLD<b>${r.avgHoldMin < 60 ? r.avgHoldMin.toFixed(1) + ' min' : (r.avgHoldMin / 60).toFixed(1) + ' h'}</b></div>
      <div>MEDIAN TRADE<b>${f(r.medianRetPct)}</b></div>
      <div>BEST / WORST<b><span class="green">${f(r.best)}</span> / <span class="red">${f(r.worst)}</span></b></div>
      <div>TOKENS / DAY<b>${r.perDay.toFixed(1)}</b></div>
      <div>&lt;1 MIN FLIPS<b>${r.fastFlips}</b></div>
    </div>
    ${r.notes.length ? `<ul class="checks">${r.notes.map(n => `<li class="bad">${esc(n)}</li>`).join('')}</ul>` : ''}
    <div class="note">Based on the wallet's last ${r.txs} transactions. Past results do not guarantee future ones, and copying adds delay.</div>
    ${alreadyAdded ? '' : '<button class="btn green" data-act="addAnalyzed">＋ Add to copy list</button>'}`;
}
