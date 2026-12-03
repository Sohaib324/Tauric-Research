// Phantom deeplink "connect": opens Phantom, the user approves, Phantom returns to rit://phantom-connect
// with its public key encrypted for us (NaCl box). Docs: docs.phantom.com/phantom-deeplinks
import nacl from 'tweetnacl';
import bs58 from 'bs58';

const KP_KEY = 'rit.phantom.dappKey';
export const REDIRECT = 'rit://phantom-connect';

function dappKeypair() {
  const saved = sessionStorage.getItem(KP_KEY) || localStorage.getItem(KP_KEY);
  if (saved) return nacl.box.keyPair.fromSecretKey(bs58.decode(saved));
  const kp = nacl.box.keyPair();
  localStorage.setItem(KP_KEY, bs58.encode(kp.secretKey));
  return kp;
}

export function connectUrl() {
  const kp = dappKeypair();
  const q = new URLSearchParams({
    app_url: 'https://github.com/Sohaib324/Tauric-Research',
    dapp_encryption_public_key: bs58.encode(kp.publicKey),
    redirect_link: REDIRECT,
    cluster: 'mainnet-beta',
  });
  return `https://phantom.app/ul/v1/connect?${q}`;
}

/** Parses Phantom's redirect. Returns { publicKey, session } or throws with Phantom's error. */
export function handleRedirect(url) {
  const u = new URL(url.replace(/^rit:\/\//, 'https://rit.local/'));
  const p = u.searchParams;
  if (p.get('errorCode')) throw new Error(`Phantom: ${p.get('errorMessage') || p.get('errorCode')}`);
  const phantomPub = p.get('phantom_encryption_public_key');
  const nonce = p.get('nonce');
  const data = p.get('data');
  if (!phantomPub || !nonce || !data) throw new Error('Phantom returned no data');
  const kp = dappKeypair();
  const shared = nacl.box.before(bs58.decode(phantomPub), kp.secretKey);
  const opened = nacl.box.open.after(bs58.decode(data), bs58.decode(nonce), shared);
  if (!opened) throw new Error('could not decrypt Phantom response');
  const json = JSON.parse(new TextDecoder().decode(opened));
  localStorage.removeItem(KP_KEY);
  return { publicKey: json.public_key, session: json.session };
}
