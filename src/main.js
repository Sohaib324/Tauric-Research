// RIT mobile app controller: wires settings, vault, engine and the UI.
import { Connection, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { LocalNotifications } from '@capacitor/local-notifications';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { App as CapApp } from '@capacitor/app';
import { Capacitor, registerPlugin } from '@capacitor/core';

const RitService = registerPlugin('RitService');
import { config, loadSettings, saveSettings, validateConfig, publicConfig, DEFAULTS } from './config.js';
import * as market from './market.js';
import { WalletWatcher } from './wallets.js';
import { PaperExecutor, LiveExecutor } from './executor.js';
import { SimMarket } from './sim.js';
import { Engine } from './engine.js';
import * as vault from './vault.js';
import { render, renderConfig, toastUI, $, LOGO } from './ui.js';

loadSettings();

const app = {
  engine: null, watcher: null, running: false,
  kp: null,            // unlocked keypair (memory only)
  vaultInfo: null,
  conn: null,
  notifId: 1,
};
window.RIT = app; // debug handle

const connection = () => {
  if (app.conn && app.conn.rpcEndpoint === config.rpcUrl && app.connWs === config.wsUrl) return app.conn;
  app.connWs = config.wsUrl;
  return (app.conn = new Connection(config.rpcUrl, { commitment: 'confirmed', wsEndpoint: config.wsUrl || undefined }));
};

// ------------------------------------------------------------------ bot lifecycle
async function startBot() {
  const errs = validateConfig(!!app.kp);
  if (errs.length) { toastUI({ msg: errs.join(' · '), kind: 'error' }); return; }
  if (config.mode === 'live') {
    const ok = prompt(`LIVE MODE: real swaps with ${app.vaultInfo?.address?.slice(0, 6)}… Memecoins can go to zero. Type LIVE to start.`);
    if (ok !== 'LIVE') return;
  }
  await stopBot();

  let provider, watcher, executor;
  if (config.mode === 'sim') {
    const sim = new SimMarket();
    provider = sim; watcher = sim;
    executor = new PaperExecutor(config.startingSol, async m => (await sim.getTokenInfo(m))?.priceSol || 0);
  } else {
    const conn = connection();
    provider = market;
    watcher = new WalletWatcher(conn, config.smartWallets);
    executor = config.mode === 'live'
      ? new LiveExecutor(conn, app.kp)
      : new PaperExecutor(config.startingSol, async m => (await market.getTokenInfo(m))?.priceSol || 0);
  }
  const engine = new Engine({ provider, watcher, executor, mode: config.mode });
  engine.on('update', s => { s.config = publicConfig(); render(s); });
  engine.on('toast', t => { toastUI(t); notify(t); });
  app.engine = engine; app.watcher = watcher; app.running = true;
  updateRunButton();
  if (config.keepAwake) KeepAwake.keepAwake().catch(() => {});
  await startBackground();
  await engine.start();
  await watcher.start();
}

async function stopBot() {
  if (!app.engine) return;
  app.engine.stop();
  app.watcher?.stop?.();
  app.engine = null; app.watcher = null; app.running = false;
  KeepAwake.allowSleep().catch(() => {});
  clearInterval(app.bgTimer);
  if (Capacitor.isNativePlatform()) RitService.stop().catch(() => {});
  updateRunButton();
}

// ------------------------------------------------------------------ background service
async function startBackground() {
  if (!Capacitor.isNativePlatform() || !config.runInBackground) return;
  try {
    const st = await RitService.status();
    if (!st.batteryUnrestricted && !localStorage.getItem('rit.askedBattery')) {
      localStorage.setItem('rit.askedBattery', '1');
      if (confirm('Allow RIT to run without battery restrictions? Otherwise Android may stop the bot in the background.')) await RitService.requestBatteryExemption();
    }
    await RitService.start({ title: `RIT · ${config.mode.toUpperCase()} bot running`, text: 'Watching smart wallets' });
    clearInterval(app.bgTimer);
    app.bgTimer = setInterval(() => {
      const s = app.engine?.snapshot();
      if (!s) return;
      const sign = s.pnlUsd >= 0 ? '+' : '-';
      RitService.update({ title: `RIT · ${s.mode.toUpperCase()} · ${sign}$${Math.abs(s.pnlUsd).toFixed(2)}`, text: `${s.positions.length} open · ${s.stats.closed} closed · win ${s.stats.winRate.toFixed(0)}%` }).catch(() => {});
    }, 20_000);
  } catch (e) { toastUI({ msg: 'Background service failed: ' + e.message, kind: 'error' }); }
}

function updateRunButton() {
  const b = $('runBtn');
  b.textContent = app.running ? '■ STOP BOT' : '▶ START BOT';
  b.className = 'runbtn ' + (app.running ? 'stop' : 'go');
  $('modeBadge').textContent = config.mode === 'live' ? 'LIVE MONEY' : `${config.mode.toUpperCase()} MODE`;
  $('modeBadge').className = 'pill mode ' + config.mode;
  $('livePill').style.display = app.running ? '' : 'none';
  renderConfig(publicConfig());
}

async function notify(t) {
  if (!config.notifications || !Capacitor.isNativePlatform()) return;
  if (!/Bought|profit|stopped|failed|SELL|Sell/i.test(t.msg)) return;
  try {
    await LocalNotifications.schedule({ notifications: [{ id: app.notifId++, title: 'RIT', body: t.msg }] });
  } catch { /* ignore */ }
}

// ------------------------------------------------------------------ wallet tab
async function refreshWallet() {
  app.vaultInfo = await vault.getVaultInfo();
  const v = app.vaultInfo;
  const show = id => ['wNone', 'wLocked', 'wOpen'].forEach(x => { $(x).style.display = x === id ? '' : 'none'; });
  if (!v) return show('wNone');
  if (!app.kp) { $('wLockedAddr').textContent = v.address; return show('wLocked'); }
  show('wOpen');
  $('wAddr').textContent = v.address;
  $('wOwner').value = v.owner || '';
  $('wBal').textContent = '…';
  try {
    const bal = await connection().getBalance(app.kp.publicKey, 'confirmed');
    $('wBal').textContent = (bal / LAMPORTS_PER_SOL).toFixed(4) + ' SOL';
  } catch (e) { $('wBal').innerHTML = '<span class="small red">balance unavailable · check internet / RPC</span>'; }
}

async function askPin(label, confirmIt = false) {
  const p = prompt(label);
  if (p == null) return null;
  if (!/^\d{6,}$/.test(p)) { toastUI({ msg: 'PIN must be at least 6 digits', kind: 'error' }); return null; }
  if (confirmIt && prompt('Enter the PIN again') !== p) { toastUI({ msg: 'PINs do not match', kind: 'error' }); return null; }
  return p;
}

const actions = {
  async create() {
    const pin = await askPin('Choose a PIN (6+ digits) to lock the bot wallet', true);
    if (!pin) return;
    const { Keypair } = await import('@solana/web3.js');
    const kp = Keypair.generate();
    await vault.saveVault(kp, pin);
    app.kp = kp;
    toastUI({ msg: 'Bot wallet created. Back up the key (Wallet → Backup).', kind: 'win' });
    await refreshWallet();
  },
  async import() {
    const secret = prompt('Paste the private key (Phantom → Settings → Manage accounts → Show private key).\nUse a wallet that only holds trading funds.');
    if (!secret) return;
    let kp;
    try { kp = vault.parseSecret(secret); } catch (e) { return toastUI({ msg: e.message, kind: 'error' }); }
    const pin = await askPin('Choose a PIN (6+ digits) to lock this wallet', true);
    if (!pin) return;
    await vault.saveVault(kp, pin, { imported: true });
    app.kp = kp;
    toastUI({ msg: `Wallet connected ${kp.publicKey.toBase58().slice(0, 4)}…`, kind: 'win' });
    await refreshWallet();
  },
  async unlock() {
    const pin = prompt('Enter PIN');
    if (!pin) return;
    try { app.kp = await vault.unlockVault(pin); toastUI({ msg: 'Wallet unlocked', kind: 'win' }); }
    catch (e) { toastUI({ msg: e.message, kind: 'error' }); }
    await refreshWallet();
  },
  async lock() {
    if (app.running && config.mode === 'live') await stopBot();
    app.kp = null; await refreshWallet();
  },
  async copyAddr() { await copy(app.vaultInfo.address); toastUI({ msg: 'Address copied' }); },
  async deposit() {
    const amt = Number($('wDepAmt').value || 0);
    location.href = vault.depositLink(app.vaultInfo.address, amt);
  },
  async saveOwner() {
    try { await vault.setOwner($('wOwner').value.trim()); toastUI({ msg: 'Withdraw address saved', kind: 'win' }); }
    catch (e) { toastUI({ msg: 'Invalid address: ' + e.message, kind: 'error' }); }
    await refreshWallet();
  },
  async pasteOwner() { try { $('wOwner').value = (await navigator.clipboard.readText()).trim(); } catch { toastUI({ msg: 'Paste manually', kind: 'error' }); } },
  async withdraw() {
    const to = app.vaultInfo.owner;
    if (!to) return toastUI({ msg: 'Save your Phantom address first', kind: 'error' });
    if (app.engine?.positions.some(p => p.status === 'open') && config.mode === 'live') return toastUI({ msg: 'Close open positions first (Kill switch)', kind: 'error' });
    const amt = prompt(`Withdraw how much SOL to ${to.slice(0, 4)}…${to.slice(-4)}? (number or "max")`, 'max');
    if (!amt) return;
    if (!confirm(`Send ${amt} SOL to ${to}? This cannot be undone.`)) return;
    try {
      const r = await vault.withdraw(connection(), app.kp, to, amt.trim().toLowerCase() === 'max' ? 'max' : Number(amt));
      toastUI({ msg: `Withdrew ${r.sol.toFixed(4)} SOL · ${r.sig.slice(0, 8)}…`, kind: 'win' });
    } catch (e) { toastUI({ msg: e.message, kind: 'error' }); }
    await refreshWallet();
  },
  async backup() {
    const pin = prompt('Enter PIN to reveal the private key');
    if (!pin) return;
    try {
      const kp = await vault.unlockVault(pin);
      $('wSecret').textContent = vault.exportSecret(kp);
      $('wSecretBox').style.display = '';
      setTimeout(() => { $('wSecret').textContent = ''; $('wSecretBox').style.display = 'none'; }, 60_000);
    } catch (e) { toastUI({ msg: e.message, kind: 'error' }); }
  },
  async copySecret() { await copy($('wSecret').textContent); toastUI({ msg: 'Key copied. Store it offline and clear your clipboard.' }); },
  async remove() {
    if (!confirm('Delete the bot wallet from this phone? Make sure you have the backup key or the wallet is empty.')) return;
    if (prompt('Type DELETE to confirm') !== 'DELETE') return;
    await stopBot(); await vault.deleteVault(); app.kp = null; await refreshWallet();
  },
  async run() { app.running ? await stopBot() : await startBot(); },
  async saveSettings() { await saveSettingsFromForm(); },
  async resetSettings() { if (confirm('Reset all settings to defaults?')) { saveSettings({ ...DEFAULTS }); fillSettingsForm(); toastUI({ msg: 'Defaults restored' }); } },
};

async function copy(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
  }
}

// ------------------------------------------------------------------ settings tab
const NUM_FIELDS = ['minSmartWallets', 'confluenceWindowSec', 'walletPollSec', 'startingSol', 'tradeSizeSol', 'maxOpenPositions', 'dailyLossLimitSol', 'minSolReserve', 'slippageBps', 'stopLossPct', 'trailActivatePct', 'trailPct', 'takeProfitPct', 'maxHoldMin', 'minLiquidityUsd', 'maxDevPct', 'maxTop10Pct', 'max1hChangePct', 'maxRugScore'];
const BOOL_FIELDS = ['exitWhenSmartSells', 'requireLpLocked', 'requireMintRevoked', 'requireFreezeRevoked', 'keepAwake', 'notifications'];
const STR_FIELDS = ['rpcUrl', 'priorityFee'];

function fillSettingsForm() {
  document.querySelectorAll('[name=mode]').forEach(r => { r.checked = r.value === config.mode; });
  $('s_smartWallets').value = config.smartWallets.join('\n');
  for (const k of [...NUM_FIELDS, ...STR_FIELDS]) $('s_' + k).value = config[k];
  for (const k of BOOL_FIELDS) $('s_' + k).checked = !!config[k];
}

async function saveSettingsFromForm() {
  const patch = { mode: document.querySelector('[name=mode]:checked')?.value || 'sim' };
  patch.smartWallets = $('s_smartWallets').value.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
  const bad = patch.smartWallets.filter(w => !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(w));
  if (bad.length) return toastUI({ msg: `Invalid wallet: ${bad[0].slice(0, 12)}…`, kind: 'error' });
  for (const k of NUM_FIELDS) { const v = Number($('s_' + k).value); if (!Number.isFinite(v)) return toastUI({ msg: `Invalid number: ${k}`, kind: 'error' }); patch[k] = v; }
  for (const k of STR_FIELDS) patch[k] = $('s_' + k).value.trim() || DEFAULTS[k];
  for (const k of BOOL_FIELDS) patch[k] = $('s_' + k).checked;
  try { new URL(patch.rpcUrl); } catch { return toastUI({ msg: 'Invalid RPC URL', kind: 'error' }); }
  const wasRunning = app.running;
  if (wasRunning) await stopBot();
  saveSettings(patch);
  updateRunButton();
  toastUI({ msg: 'Settings saved', kind: 'win' });
  if (wasRunning && config.mode !== 'live') await startBot();
}

// ------------------------------------------------------------------ navigation / boot
function showTab(name) {
  document.querySelectorAll('.tab').forEach(t => { t.style.display = t.id === 'tab-' + name ? '' : 'none'; });
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  if (name === 'wallet') refreshWallet();
  if (name === 'settings') fillSettingsForm();
  window.scrollTo(0, 0);
}

document.addEventListener('click', async e => {
  const nav = e.target.closest('[data-tab]'); if (nav) return showTab(nav.dataset.tab);
  const act = e.target.closest('[data-act]');
  if (act && actions[act.dataset.act]) { act.disabled = true; try { await actions[act.dataset.act](); } catch (err) { toastUI({ msg: err.message, kind: 'error' }); } finally { act.disabled = false; } return; }
  const ctl = e.target.closest('[data-a]');
  if (ctl && app.engine) {
    if (ctl.dataset.a === 'kill' && !confirm('Sell ALL open positions and stop new entries?')) return;
    if (ctl.dataset.a === 'reset' && !confirm('Reset the paper account?')) return;
    try { await app.engine.control(ctl.dataset.a); } catch (err) { toastUI({ msg: err.message, kind: 'error' }); }
    return;
  }
  const close = e.target.closest('[data-close]');
  if (close && app.engine && confirm('Sell this position now?')) await app.engine.control('close', close.dataset.close);
});

async function boot() {
  $('logoSplash').innerHTML = LOGO; $('logoSmall').innerHTML = LOGO;
  updateRunButton();
  fillSettingsForm();
  await refreshWallet();
  if (Capacitor.isNativePlatform()) {
    LocalNotifications.requestPermissions().catch(() => {});
    CapApp.addListener('backButton', () => { if (!document.getElementById('tab-dash').style.display) return CapApp.minimizeApp(); showTab('dash'); });
  }
  setTimeout(() => $('splash').classList.add('hide'), 1800);
  showTab('dash');
}
boot();
