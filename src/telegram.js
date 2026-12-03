// Telegram alerts through the user's own bot (create one with @BotFather, get your chat id from @userinfobot).
import { config } from './config.js';

let last = 0;
const queue = [];

export function telegramEnabled() { return !!(config.telegramToken && config.telegramChatId); }

export async function sendTelegram(text, { force = false } = {}) {
  if (!force && !telegramEnabled()) return false;
  const token = config.telegramToken.trim();
  const chat = config.telegramChatId.trim();
  if (!token || !chat) throw new Error('set the Telegram bot token and chat id');
  const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text: `RIT · ${text}`, disable_web_page_preview: true }),
  });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description || `HTTP ${res.status}`);
  return true;
}

/** Fire-and-forget with a 1 message/second pace (Telegram limit). */
export function alert(text) {
  if (!telegramEnabled()) return;
  queue.push(text);
  pump();
}
async function pump() {
  if (pump.busy) return;
  pump.busy = true;
  while (queue.length) {
    const wait = 1100 - (Date.now() - last);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    last = Date.now();
    try { await sendTelegram(queue.shift()); } catch { /* ignore, keep trading */ }
  }
  pump.busy = false;
}
