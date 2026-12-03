# RIT · Solana copy-trading app (Android)

RIT runs the copy-trading bot **on your phone**. It follows smart wallets, runs a rug guard on every token they buy,
buys through Jupiter, and exits with a stop-loss, trailing stop, time stop or when the smart wallet sells.

## Install
1. Download `RIT.apk` (from the chat, or from GitHub → Actions → latest run → `RIT-apk`).
2. On the phone, open it and allow "Install unknown apps" for your file manager or browser.
3. Open **RIT**.

## First use
1. **Wallet** tab → **Create new bot wallet**, then choose a PIN (6+ digits). The key is encrypted with the PIN and stays on the phone.
   - Or **Import my wallet** (private key from Phantom). Use a wallet that holds only trading money.
2. **Backup private key** and write it down offline.
3. **Deposit**: enter an amount, tap **Open Phantom & deposit**, then approve in Phantom.
4. **Withdraw**: paste your Phantom address, tap **Save**, then **Withdraw SOL**.
5. **Settings** → add the smart wallets to copy, set the trade size and risk, then **Save**.
6. **Dashboard** → **START BOT**.

Modes: **SIM** (all simulated) → **PAPER** (real signals, fake fills) → **LIVE** (real swaps; you type `LIVE` to confirm).

## Important
- The bot trades **only while the app is open**. Keep the screen on (the setting is on by default) and the phone charging.
  Android may pause apps in the background.
- Use a private RPC (Helius or QuickNode); the public RPC rate-limits.
- Memecoins can go to zero in seconds. A stop-loss is not guaranteed to fill. Only trade what you can lose.

## Build it yourself
- Cloud: push to GitHub; `.github/workflows/android.yml` builds `RIT.apk`.
- Local (needs Android Studio + JDK 21): run `BUILD-APK.bat`.
- Web test: `npm run build`, then serve the `www/` folder.
