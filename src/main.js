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
import { render, renderConfig, renderWallets, renderAnalysis, toastUI, $, LOGO, esc } from './ui.js';
import { NativeBiometric } from '@capgo/capacitor-native-biometric';
import * as phantom from './phantom.js';
import { alert as tgAlert, sendTelegram } from './telegram.js';
import { analyzeWallet } from './analyzer.js';
import { scores, blacklist } from './store.js';
import { checkForUpdate } from './updater.js';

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
  engine.on('toast', t => { toastUI(t); notify(t); tgAlert(t.msg); });
  engine.on('log', l => { if (l.role === 'ERROR' && /SELL FAILED|buy failed/i.test(l.msg)) tgAlert('⚠ ' + l.msg); });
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
  $('wOwnerTag').textContent = v.owner ? `connected: ${v.owner.slice(0, 4)}…${v.owner.slice(-4)}` : 'not connected';
  $('bioBtn').textContent = localStorage.getItem(BIO_FLAG) === '1' ? '☝ Fingerprint unlock: ON (tap to turn off)' : '☝ Turn on fingerprint unlock';
  $('bioBtn').style.display = Capacitor.isNativePlatform() ? '' : 'none';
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
    await offerBiometric(pin);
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
    await offerBiometric(pin);
    toastUI({ msg: `Wallet connected ${kp.publicKey.toBase58().slice(0, 4)}…`, kind: 'win' });
    await refreshWallet();
  },
  async unlock() {
    if (localStorage.getItem(BIO_FLAG) === '1') {
      try {
        await NativeBiometric.verifyIdentity({ reason: 'Unlock the RIT bot wallet', title: 'Unlock RIT', subtitle: 'Fingerprint or face', negativeButtonText: 'Use PIN' });
        const c = await NativeBiometric.getCredentials({ server: BIO_SERVER });
        app.kp = await vault.unlockVault(c.password);
        toastUI({ msg: 'Wallet unlocked', kind: 'win' });
        return refreshWallet();
      } catch { /* fall back to PIN */ }
    }
    const pin = prompt('Enter PIN');
    if (!pin) return;
    try {
      app.kp = await vault.unlockVault(pin);
      toastUI({ msg: 'Wallet unlocked', kind: 'win' });
      await offerBiometric(pin);
    } catch (e) { toastUI({ msg: e.message, kind: 'error' }); }
    await refreshWallet();
  },
  async bioToggle() {
    if (localStorage.getItem(BIO_FLAG) === '1') {
      await NativeBiometric.deleteCredentials({ server: BIO_SERVER }).catch(() => {});
      localStorage.removeItem(BIO_FLAG);
      toastUI({ msg: 'Fingerprint unlock off' });
    } else {
      const pin = prompt('Enter PIN to turn on fingerprint unlock');
      if (!pin) return;
      try { await vault.unlockVault(pin); } catch (e) { return toastUI({ msg: e.message, kind: 'error' }); }
      await offerBiometric(pin, true);
    }
    await refreshWallet();
  },
  async phantomConnect() {
    if (!Capacitor.isNativePlatform()) return toastUI({ msg: 'Phantom connect works in the Android app', kind: 'error' });
    location.href = phantom.connectUrl();
  },
  async testTelegram() {
    const token = $('s_telegramToken').value.trim(), chat = $('s_telegramChatId').value.trim();
    const prev = { telegramToken: config.telegramToken, telegramChatId: config.telegramChatId };
    Object.assign(config, { telegramToken: token, telegramChatId: chat });
    try { await sendTelegram('test message ✅ alerts are working', { force: true }); toastUI({ msg: 'Telegram test sent', kind: 'win' }); }
    catch (e) { toastUI({ msg: 'Telegram: ' + e.message, kind: 'error' }); }
    finally { Object.assign(config, prev); }
  },
  async analyze() {
    const addr = $('aAddr').value.trim();
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) return toastUI({ msg: 'Enter a valid wallet address', kind: 'error' });
    if (config.mode === 'sim' && !navigator.onLine) return toastUI({ msg: 'Needs internet', kind: 'error' });
    $('aOut').innerHTML = '<div class="note">reading wallet history…</div>';
    try {
      const r = await analyzeWallet(connection(), addr, { limit: Number($('aLimit').value) || 200, onProgress: m => { $('aOut').innerHTML = `<div class="note">${esc(m)}…</div>`; } });
      renderAnalysis(r, config.smartWallets.includes(addr));
    } catch (e) { $('aOut').innerHTML = `<div class="note red">failed: ${esc(e.message)}</div>`; }
  },
  async addAnalyzed() {
    const addr = $('aAddr').value.trim();
    if (!config.smartWallets.includes(addr)) { saveSettings({ smartWallets: [...config.smartWallets, addr] }); fillSettingsForm(); }
    toastUI({ msg: 'Wallet added to copy list', kind: 'win' });
  },
  async clearBlacklist() { if (confirm('Clear the token and developer blacklist?')) { blacklist.clear(); renderWalletsPanel(); toastUI({ msg: 'Blacklist cleared' }); } },
  async update() { if (app.update?.url) location.href = app.update.url; },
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
    await stopBot(); await vault.deleteVault(); app.kp = null;
    await NativeBiometric.deleteCredentials({ server: BIO_SERVER }).catch(() => {});
    localStorage.removeItem(BIO_FLAG);
    await refreshWallet();
  },
  async run() { app.running ? await stopBot() : await startBot(); },
  async saveSettings() { await saveSettingsFromForm(); },
  async resetSettings() { if (confirm('Reset all settings to defaults?')) { saveSettings({ ...DEFAULTS }); fillSettingsForm(); toastUI({ msg: 'Defaults restored' }); } },
};

const BIO_FLAG = 'rit.bio';
const BIO_SERVER = 'com.rit.trader.vault';

/** Stores the PIN in the Android Keystore behind a fingerprint / face check. */
async function offerBiometric(pin, force = false) {
  if (!Capacitor.isNativePlatform() || localStorage.getItem(BIO_FLAG) === '1') return;
  try {
    const a = await NativeBiometric.isAvailable({ useFallback: false });
    if (!a.isAvailable) { if (force) toastUI({ msg: 'No fingerprint / face unlock set up on this phone', kind: 'error' }); return; }
    if (!force && !confirm('Use fingerprint / face to unlock RIT next time?')) return;
    await NativeBiometric.verifyIdentity({ reason: 'Confirm to enable fingerprint unlock', title: 'Enable fingerprint unlock' });
    await NativeBiometric.setCredentials({ username: 'pin', password: pin, server: BIO_SERVER });
    localStorage.setItem(BIO_FLAG, '1');
    toastUI({ msg: 'Fingerprint unlock on', kind: 'win' });
  } catch (e) { if (force) toastUI({ msg: 'Biometric: ' + (e.message || e), kind: 'error' }); }
}

async function onPhantomReturn(url) {
  try {
    const r = phantom.handleRedirect(url);
    await vault.setOwner(r.publicKey);
    toastUI({ msg: `Phantom connected ${r.publicKey.slice(0, 4)}…${r.publicKey.slice(-4)}`, kind: 'win' });
    showTab('wallet');
  } catch (e) { toastUI({ msg: e.message, kind: 'error' }); }
}

function renderWalletsPanel() {
  const list = scores.list(config.smartWallets);
  renderWallets(list, blacklist.counts());
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); } catch {
    const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
  }
}

// ------------------------------------------------------------------ settings tab
const NUM_FIELDS = ['sizeStepPct', 'maxTradeSizeSol', 'tp1Pct', 'tp1SellPct', 'lossStreakPause', 'cooldownMin', 'scoreMinTrades', 'scoreMinWinRate', 'scoreMaxLossSol', 'jitoTipLamports', 'maxRoundTripLossPct', 'maxPriceImpactPct', 'maxTransferFeeBps', 'minSmartWallets', 'confluenceWindowSec', 'walletPollSec', 'startingSol', 'tradeSizeSol', 'maxOpenPositions', 'dailyLossLimitSol', 'minSolReserve', 'slippageBps', 'stopLossPct', 'trailActivatePct', 'trailPct', 'takeProfitPct', 'maxHoldMin', 'minLiquidityUsd', 'maxDevPct', 'maxTop10Pct', 'max1hChangePct', 'maxRugScore'];
const BOOL_FIELDS = ['useWebsocket', 'runInBackground', 'autoBlacklist', 'autoDisableWallets', 'honeypotCheck', 'exitWhenSmartSells', 'requireLpLocked', 'requireMintRevoked', 'requireFreezeRevoked', 'keepAwake', 'notifications'];
const STR_FIELDS = ['rpcUrl', 'priorityFee', 'wsUrl', 'telegramToken', 'telegramChatId', 'execMode'];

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
  if (patch.wsUrl && !/^wss?:\/\//.test(patch.wsUrl)) return toastUI({ msg: 'Websocket URL must start with wss://', kind: 'error' });
  if (!['jito', 'rpc'].includes(patch.execMode)) patch.execMode = 'jito';
  if (patch.tp1SellPct >= 100) return toastUI({ msg: 'Partial sell % must be below 100', kind: 'error' });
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
  if (name === 'settings') { fillSettingsForm(); renderWalletsPanel(); }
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
  const tog = e.target.closest('[data-wtoggle]');
  if (tog) { const w = tog.dataset.wtoggle; scores.set(w, scores.isDisabled(w)); renderWalletsPanel(); return; }
  const an = e.target.closest('[data-analyze]');
  if (an) { $('aAddr').value = an.dataset.analyze; actions.analyze(); $('aAddr').scrollIntoView({ behavior: 'smooth' }); return; }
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
    CapApp.addListener('appUrlOpen', ({ url }) => { if (url?.startsWith('rit://phantom-connect')) onPhantomReturn(url); });
    CapApp.getLaunchUrl().then(r => { if (r?.url?.startsWith('rit://phantom-connect')) onPhantomReturn(r.url); }).catch(() => {});
    CapApp.addListener('backButton', () => { if (!document.getElementById('tab-dash').style.display) return CapApp.minimizeApp(); showTab('dash'); });
  }
  setTimeout(() => $('splash').classList.add('hide'), 1800);
  if (Capacitor.isNativePlatform()) CapApp.getInfo().then(i => { $('verNote').textContent = `RIT v${i.version} (build ${i.build}) · background mode keeps trading with the screen off.`; }).catch(() => {});
  checkForUpdate().then(u => {
    if (!u) return;
    app.update = u;
    $('updBar').style.display = '';
    $('updTxt').textContent = `RIT ${u.versionName} available${u.notes ? ' · ' + u.notes : ''}`;
  }).catch(() => {});
  showTab('dash');
}
boot();
