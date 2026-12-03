// Bot wallet vault: create / import a Solana keypair, encrypt it with a PIN (PBKDF2 + AES-GCM),
// store it on the phone, unlock it for trading, withdraw to the owner's wallet.
import { Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import bs58 from 'bs58';
import { Preferences } from '@capacitor/preferences';

const KEY = 'rit.vault.v1';
const OWNER_KEY = 'rit.owner.v1';
const ITER = 210_000;
const enc = new TextEncoder();

const b64 = u8 => btoa(String.fromCharCode(...u8));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function deriveKey(pin, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function getVaultInfo() {
  const { value } = await Preferences.get({ key: KEY });
  if (!value) return null;
  const v = JSON.parse(value);
  return { address: v.pub, owner: (await getOwner()) || v.owner || '', createdAt: v.createdAt, imported: !!v.imported };
}

export function parseSecret(input) {
  const s = String(input || '').trim();
  if (!s) throw new Error('empty key');
  let bytes;
  if (s.startsWith('[')) bytes = Uint8Array.from(JSON.parse(s));
  else bytes = bs58.decode(s);
  if (bytes.length !== 64) throw new Error(`invalid private key length (${bytes.length} bytes, expected 64)`);
  return Keypair.fromSecretKey(bytes);
}

export async function saveVault(kp, pin, { imported = false } = {}) {
  if (!/^\d{6,}$/.test(pin)) throw new Error('PIN must be at least 6 digits');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pin, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, kp.secretKey));
  const prev = await getVaultInfo();
  const v = { v: 1, pub: kp.publicKey.toBase58(), salt: b64(salt), iv: b64(iv), ct: b64(ct), createdAt: Date.now(), imported, owner: prev?.owner || '' };
  await Preferences.set({ key: KEY, value: JSON.stringify(v) });
  return v.pub;
}

export async function unlockVault(pin) {
  const { value } = await Preferences.get({ key: KEY });
  if (!value) throw new Error('no wallet on this phone');
  const v = JSON.parse(value);
  const key = await deriveKey(pin, unb64(v.salt));
  let raw;
  try { raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) }, key, unb64(v.ct))); }
  catch { throw new Error('wrong PIN'); }
  const kp = Keypair.fromSecretKey(raw);
  if (kp.publicKey.toBase58() !== v.pub) throw new Error('vault corrupted');
  return kp;
}

/** The owner's main wallet (Phantom). Withdrawals can only go here. */
export async function setOwner(address) {
  new PublicKey(address); // validates
  await Preferences.set({ key: OWNER_KEY, value: address });
}
export async function getOwner() {
  const { value } = await Preferences.get({ key: OWNER_KEY });
  return value || '';
}

export async function deleteVault() { await Preferences.remove({ key: KEY }); }

export const exportSecret = kp => bs58.encode(kp.secretKey);

/** Solana Pay link: Phantom / Solflare open it and ask the user to approve the deposit. */
export function depositLink(address, amountSol) {
  const q = new URLSearchParams({ label: 'RIT Bot', message: 'Fund RIT trading bot' });
  if (amountSol > 0) q.set('amount', String(amountSol));
  return `solana:${address}?${q}`;
}

/** Sends SOL from the bot wallet back to `to`. amountSol = 'max' sends everything minus the fee. */
export async function withdraw(conn, kp, to, amountSol) {
  const dest = new PublicKey(to);
  const bal = await conn.getBalance(kp.publicKey, 'confirmed');
  const fee = 5000;
  const lamports = amountSol === 'max' ? bal - fee : Math.floor(Number(amountSol) * LAMPORTS_PER_SOL);
  if (!(lamports > 0)) throw new Error('nothing to withdraw');
  if (lamports + fee > bal) throw new Error(`not enough SOL (balance ${(bal / LAMPORTS_PER_SOL).toFixed(4)})`);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: kp.publicKey, blockhash, lastValidBlockHeight })
    .add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: dest, lamports }));
  tx.sign(kp);
  const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 3 });
  const c = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  if (c.value.err) throw new Error(`withdraw failed: ${JSON.stringify(c.value.err)}`);
  return { sig, sol: lamports / LAMPORTS_PER_SOL };
}
