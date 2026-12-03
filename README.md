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

## What's in v1.1
- **Real-time signals** through a websocket stream (1–2 s instead of up to 10 s), with polling kept as a backup.
- **Background mode**: a foreground service keeps the bot running with the screen off (you see a "RIT bot running" notification).
- **Honeypot test**: before every buy RIT quotes the sell too. It rejects tokens you cannot sell, tokens with a high round-trip loss or price impact, Token-2022 transfer taxes, and dangerous extensions.
- **Jito execution**: trades go to Jito as bundle-only with a tip, so they are MEV protected and land faster. RPC is used as a fallback.
- **Wallet scores**: every copied wallet's trades, win rate and PnL. Losing wallets are switched off automatically, or you can switch them by hand.
- **Partial take-profit**: sells 50% at +100% by default, and the rest rides with the trailing stop.
- **Confidence sizing**: the entry grows +50% for each extra smart wallet that buys, up to the max size.
- **Cooldown** after N losses in a row, and an **auto blacklist** of rugged tokens and their developers.
- **Connect Phantom** with one tap, **fingerprint unlock**, **Telegram alerts**, and a **wallet checker** that analyses a wallet's past trades before you copy it.
- **Signed release builds with an in-app update banner** (needs the signing key, see below).

## Signing key (one-time setup)
Add two repository secrets in GitHub (Settings → Secrets and variables → Actions):
`RIT_KEYSTORE_B64` and `RIT_KEYSTORE_PASSWORD` (the values are in the `rit-keys` folder).
After that, every build is signed with the same key, so new versions install over the old one.
Keep `rit-release.jks` and the password safe and private.

## Important
- The bot trades **only while the app is open**. Keep the screen on (the setting is on by default) and the phone charging.
  Android may pause apps in the background.
- Use a private RPC (Helius or QuickNode); the public RPC rate-limits.
- Memecoins can go to zero in seconds. A stop-loss is not guaranteed to fill. Only trade what you can lose.

## Build it yourself
- Cloud: push to GitHub; `.github/workflows/android.yml` builds `RIT.apk`.
- Local (needs Android Studio + JDK 21): run `BUILD-APK.bat`.
- Web test: `npm run build`, then serve the `www/` folder.
