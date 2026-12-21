// Freighter walk on testnet: drives headless Chrome through the Freighter code path of the
// wallet page, with a stand-in for the extension. Start the app first (npm start), then:
//
//   npm run freighter
//
// What this is: @stellar/freighter-api (the version in package.json, 6.0.2) talks to the
// extension by window.postMessage. The stand-in below answers those messages the way that
// version of the library reads them (message types, field names, error shape, all taken
// from the library's own source), and signs with throwaway testnet keys held in this
// process, never in the page. So the run tests our side of the API contract.
//
// What this is not: the real extension. Three things the library's source does not settle,
// and the stand-in assumes:
//   1. signMessage signs SEP-53, ed25519 over SHA-256("Stellar Signed Message:\n" + text),
//      and returns the 64 byte signature as base64. The library only types the result as
//      "string | null" (and a Buffer for old extensions) and does not say what is signed.
//   2. A locked wallet that is not unlocked answers requestAccess with the declined error
//      (code -4), or with an empty address.
//   3. Asked to sign for another network than the one it is on, the wallet refuses.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { deriveSk, sep53Payload, skSigningMessage } from 'stellar-confidential-token-sdk';

const BASE = process.env.VELLUM_URL || 'http://127.0.0.1:8950';
const net = JSON.parse(readFileSync(new URL('../deployments.json', import.meta.url))).testnet;
const API_VERSION = JSON.parse(readFileSync(new URL('../node_modules/@stellar/freighter-api/package.json', import.meta.url))).version;
const profile = mkdtempSync(join(tmpdir(), 'vellum-freighter-'));
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--window-size=1280,900'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let seq = 0;
let buf = '';
const waiting = new Map();
const logs = [];
const wallets = new Map(); // page session to its stand-in wallet
chrome.stdio[4].on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\0')) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id && waiting.has(m.id)) { const [res, rej] = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
    else if (m.method === 'Runtime.bindingCalled' && m.params.name === 'standinBackground') background(m.sessionId, JSON.parse(m.params.payload));
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 400));
    else if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  }
});
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; waiting.set(id, [res, rej]); chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0'); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => JSON.stringify(s);

// ---------- the stand-in for the extension ----------

const NETWORKS = {
  TESTNET: { network: 'TESTNET', networkName: 'Test Net', networkUrl: 'https://horizon-testnet.stellar.org', networkPassphrase: 'Test SDF Network ; September 2015', sorobanRpcUrl: 'https://soroban-testnet.stellar.org' },
  PUBLIC: { network: 'PUBLIC', networkName: 'Main Net', networkUrl: 'https://horizon.stellar.org', networkPassphrase: 'Public Global Stellar Network ; September 2015', sorobanRpcUrl: undefined },
};
const DECLINED = { code: -4, message: 'The user rejected this request.' }; // FreighterApiDeclinedError in the library
const sep53 = (text) => createHash('sha256').update(Buffer.concat([Buffer.from('Stellar Signed Message:\n', 'utf8'), Buffer.from(text, 'utf8')])).digest();

/** The part of the extension that injects into the page: it only passes messages on and back. */
const CONTENT_SCRIPT = `
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') return;
    window.standinBackground(JSON.stringify(e.data));
  });
  window.standinReply = (answer) => window.postMessage({ source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', ...answer }, window.location.origin);
`;

function newWallet(keypair) {
  return {
    keypair, network: 'TESTNET', locked: false, allowed: false,
    refuse: null,        // 'message' or 'tx': the user rejects the next request of that kind
    shape: 'base64',     // 'buffer': answer signMessage the way extensions before API 4 did
    signAs: null,        // another keypair signs messages (the user switched account in the wallet)
    claim: null,         // the signer address the wallet reports, when it is not the signing key's
    asked: { access: 0, message: 0, tx: 0 },
    last: {},            // the last request of each kind, as the library sent it
  };
}

/** The part of the extension that holds the key. Field names are the ones freighter-api reads. */
function answer(w, msg) {
  const address = w.keypair.publicKey();
  w.last[msg.type] = msg;
  switch (msg.type) {
    case 'REQUEST_CONNECTION_STATUS': return { isConnected: true };
    case 'REQUEST_ALLOWED_STATUS': return { isAllowed: w.allowed };
    case 'REQUEST_ACCESS':
      w.asked.access++;
      if (w.locked === 'silent') return { publicKey: '' };
      if (w.locked) return { apiError: DECLINED };
      w.allowed = true;
      return { publicKey: address };
    case 'REQUEST_PUBLIC_KEY': return { publicKey: w.allowed && !w.locked ? address : '' };
    case 'REQUEST_NETWORK_DETAILS': return { networkDetails: NETWORKS[w.network] };
    case 'SUBMIT_TRANSACTION': {
      w.asked.tx++;
      if (w.refuse === 'tx') { w.refuse = null; return { apiError: DECLINED }; }
      if (msg.accountToSign && msg.accountToSign !== address) return { apiError: { code: -3, message: 'The wallet does not hold that account.' } };
      const passphrase = NETWORKS[w.network].networkPassphrase;
      if (msg.networkPassphrase && msg.networkPassphrase !== passphrase) return { apiError: { code: -3, message: 'The wallet is on another network than the one asked for.' } };
      const tx = TransactionBuilder.fromXDR(msg.transactionXdr, passphrase);
      tx.sign(w.keypair);
      return { signedTransaction: tx.toXDR(), signerAddress: address };
    }
    case 'SUBMIT_BLOB': {
      w.asked.message++;
      if (w.refuse === 'message') { w.refuse = null; return { apiError: DECLINED }; }
      const signer = w.signAs || w.keypair;
      const signature = signer.sign(sep53(msg.blob));
      const signedBlob = w.shape === 'buffer' ? { type: 'Buffer', data: [...signature] } : signature.toString('base64');
      return { signedBlob, signerAddress: w.claim || signer.publicKey() };
    }
    default: return { apiError: { code: -1, message: `The stand-in does not answer ${msg.type}.` } };
  }
}

function background(sessionId, msg) {
  const w = wallets.get(sessionId);
  if (!w) return;
  let reply;
  try { reply = answer(w, msg); } catch (e) { reply = { apiError: { code: -1, message: String(e.message) } }; }
  // "messagedId" is the library's own spelling of the field it matches the answer on.
  send('Runtime.evaluate', { expression: `window.standinReply(${JSON.stringify({ ...reply, messagedId: msg.messageId })})` }, sessionId).catch(() => {});
}

// ---------- pages ----------

async function page(path, wallet = null) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  if (wallet) {
    wallets.set(sessionId, wallet);
    await send('Runtime.addBinding', { name: 'standinBackground' }, sessionId);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: CONTENT_SCRIPT }, sessionId);
  }
  const p = {
    go: async (u) => { await send('Page.navigate', { url: BASE + u }, sessionId); await sleep(1500); await p.until('page start', `document.body?.dataset.ready === '1'`, 60); },
    run: async (expr) => {
      const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    until: async (what, expr, seconds = 120) => {
      for (let i = 0; i < seconds; i++) { const v = await p.run('return ' + expr).catch(() => null); if (v) return v; await sleep(1000); }
      throw new Error('timed out: ' + what);
    },
    // Click the button with this exact text, then wait for the action to end. Returns how it ended and what the page said.
    click: async (text, within = 'document') => {
      await p.run(`const b=[...(${within}).querySelectorAll('button')].find(b=>b.textContent.trim()===${q(text)}); if(!b) throw new Error('no button: '+${q(text)}); document.querySelector('#status').className='status'; b.click();`);
      const cls = await p.until(`"${text}" to finish`, `(()=>{const s=document.querySelector('#status'); return !document.body.classList.contains('working') && (s.classList.contains('good')||s.classList.contains('bad')) ? s.className : ''})()`);
      return { ok: !cls.includes('bad'), said: await p.run(`return document.querySelector('#status').textContent`) };
    },
    press: async (text, within) => {
      const done = await p.click(text, within);
      if (!done.ok) throw new Error(`"${text}" failed: ${done.said}`);
      return done.said;
    },
    // The same click, for an action that must fail: the page's own words when it did, null when it went through.
    refused: async (text, within) => { const done = await p.click(text, within); return done.ok ? null : done.said; },
    fill: (selector, value) => p.run(`const el=document.querySelector(${q(selector)}); if(!el) throw new Error('no field: '+${q(selector)}); el.value=${q(value)}; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));`),
    text: (selector) => p.run(`return document.querySelector(${q(selector)})?.textContent ?? ''`),
    // The account key the page derived, as it keeps it for the tab.
    key: (address) => p.run(`return sessionStorage.getItem(${q(`vellum:sk:${net.token}:${address}`)})`),
    newTab: async () => { await p.run('sessionStorage.clear()'); await p.go('/wallet'); },
  };
  await p.go(path);
  return p;
}

let failed = 0;
let passed = 0;
const check = (what, ok) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (ok) passed++; else failed++; };

async function funded() {
  const keypair = Keypair.random();
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(2500 * attempt);
    if (await fetch(`${net.friendbot}?addr=${keypair.publicKey()}`).then((res) => res.ok, () => false)) return keypair;
  }
  throw new Error('the testnet faucet did not fund the test key');
}

const noWallet = (p) => p.run(`return document.querySelector('#wallet').textContent.includes('No wallet connected')`);
const spendable = (p) => p.text('.balances .figure .big');
const sealed = (p) => p.run(`return !!document.querySelector('.balances .seal')?.classList.contains('good')`);

async function openUnder(p, viewerId) {
  await p.until('viewer list', `document.querySelector('.viewers .viewer, .viewers p:not(.dim)')`);
  await p.fill('input[type=number]', String(viewerId));
  await p.press('Find');
  return p.press(`Open my account under viewer ${viewerId}`);
}

try {
  console.log('1. A viewer enrolls (demo wallet), and the test keys are funded by the faucet');
  const desk = await page('/viewer');
  await desk.press('New demo wallet');
  await desk.fill('form.stack input:not([type=password])', 'Northside Accounting');
  await desk.fill('form.stack input[type=password]', 'correct horse battery');
  const viewerId = Number((await desk.press('Make a viewing key and enroll it')).match(/viewer (\d+)/)[1]);
  const alice = newWallet(await funded());
  const bob = newWallet(await funded());
  const A = alice.keypair.publicKey();
  const B = bob.keypair.publicKey();
  console.log(`  viewer ${viewerId}, Alice ${A.slice(0, 6)}, Bob ${B.slice(0, 6)}`);

  console.log('2. No extension in the browser');
  const bare = await page('/wallet');
  const none = await bare.refused('Connect Freighter');
  check(`the page says so: "${none}"`, /not found/i.test(none || '') && await noWallet(bare));

  console.log('3. Wallet locked');
  const a = await page('/wallet', alice);
  alice.locked = true;
  const locked = await a.refused('Connect Freighter');
  check(`a wallet that stays locked: "${locked}"`, /rejected/i.test(locked || '') && await noWallet(a));
  alice.locked = 'silent';
  const silent = await a.refused('Connect Freighter');
  check(`a wallet that gives no address and no error: "${silent}"`, !!silent && await noWallet(a));
  check('no signature was asked for', alice.asked.message === 0 && alice.asked.tx === 0);
  alice.locked = false;

  console.log('4. Wallet on another network');
  alice.network = 'PUBLIC';
  const wrong = await a.refused('Connect Freighter');
  check(`connecting is refused: "${wrong}"`, /network/i.test(wrong || '') && /testnet/i.test(wrong || '') && await noWallet(a));
  check('no signature was asked for', alice.asked.message === 0 && alice.asked.tx === 0);
  alice.network = 'TESTNET';

  console.log('5. Connect, and the user rejects the first signature');
  alice.refuse = 'message';
  const rejected = await a.refused('Connect Freighter');
  check(`the page says: "${rejected}"`, /rejected/i.test(rejected || ''));
  check('no key was made, and the page offers to try again', (await a.key(A)) === null && await a.run(`return [...document.querySelectorAll('#stage button')].some(b=>b.textContent==='Try again')`));
  await a.run(`[...document.querySelectorAll('#stage button')].find(b=>b.textContent==='Try again').click()`);
  await a.until('the account page', `document.querySelector('.viewers') && !document.body.classList.contains('working')`);
  check('trying again asks for exactly two signatures', alice.asked.message === 3);
  const asked = alice.last.SUBMIT_BLOB;
  const message = new TextDecoder().decode(skSigningMessage(net.token, A));
  check('the text to sign is the key derivation message for this token and this address', asked.blob === message && message.includes(net.token) && message.includes(A));
  check(`the request names the address, testnet and API version ${API_VERSION}`, asked.accountToSign === A && asked.networkPassphrase === net.passphrase && asked.apiVersion === API_VERSION);
  const key = await a.key(A);
  const fromWallet = deriveSk(new Uint8Array(alice.keypair.sign(sep53(message))), net.token, A).sk.toString();
  const fromRawKey = deriveSk(new Uint8Array(alice.keypair.sign(sep53Payload(skSigningMessage(net.token, A)))), net.token, A).sk.toString();
  check('the account key is the one the SEP-53 signature gives, the same a raw key gives', !!key && key === fromWallet && key === fromRawKey);

  console.log('6. Alice opens her account under the viewer, with Freighter signing');
  console.log('  ' + await openUnder(a, viewerId));
  check('the account is open and the wallet signed one transaction', (await spendable(a)) === '0' && alice.asked.tx === 1);
  const sent = alice.last.SUBMIT_TRANSACTION;
  check('the request to sign names the address and testnet', sent.accountToSign === A && sent.networkPassphrase === net.passphrase);

  console.log('7. Deposit: rejected once, wrong network once, then signed');
  await a.fill('.three form:nth-child(1) input', '100');
  alice.refuse = 'tx';
  const noDeposit = await a.refused('Deposit');
  check(`a rejected deposit: "${noDeposit}"`, /rejected/i.test(noDeposit || '') && (await a.run(`return document.querySelectorAll('.balances .figure .big')[1].textContent`)) === '0');
  alice.network = 'PUBLIC';
  const before = alice.asked.tx;
  const offNet = await a.refused('Deposit');
  check(`the wallet switched to another network: "${offNet}"`, /network/i.test(offNet || '') && /testnet/i.test(offNet || '') && alice.asked.tx === before);
  alice.network = 'TESTNET';
  await a.press('Deposit');
  check('the deposit of 100 XLM is waiting for a merge', (await a.run(`return document.querySelectorAll('.balances .figure .big')[1].textContent`)) === '100');
  await a.press('Merge');
  check('after the merge Alice sees 100 XLM spendable, checked against the chain', (await spendable(a)) === '100' && await sealed(a));

  console.log('8. Bob connects a second Freighter account and opens his');
  const b = await page('/wallet', bob);
  await b.press('Connect Freighter');
  await openUnder(b, viewerId);
  check('Bob has an account, made with two signatures and one transaction', (await spendable(b)) === '0' && bob.asked.message === 2 && bob.asked.tx === 1);

  console.log('9. Alice pays Bob 37.5 XLM privately');
  await a.fill('.three form:nth-child(2) input[name=to]', B);
  await a.fill('.three form:nth-child(2) input[name=amount]', '37.5');
  console.log('  ' + await a.press('Send'));
  check('Alice has 62.5 XLM left, checked against the chain', (await spendable(a)) === '62.5' && await sealed(a));
  await b.press('Refresh', `document.querySelector('.balances')`);
  check('Bob sees 37.5 XLM incoming, read with his own key', (await b.run(`return document.querySelectorAll('.balances .figure .big')[1].textContent`)) === '37.5');

  console.log('10. Reload, and the key comes back');
  await a.go('/wallet');
  check('after a reload nothing is connected until Freighter is asked', await noWallet(a));
  let asks = alice.asked.message;
  await a.press('Connect Freighter');
  check('same tab: no new signature, 62.5 XLM, checked against the chain', alice.asked.message === asks && (await spendable(a)) === '62.5' && await sealed(a));
  await a.newTab();
  asks = alice.asked.message;
  await a.press('Connect Freighter');
  check('new tab: exactly two signatures, and the same key as before', alice.asked.message === asks + 2 && (await a.key(A)) === key);
  check('with it the account reads 62.5 XLM, checked against the chain', (await spendable(a)) === '62.5' && await sealed(a));
  await a.newTab();
  alice.shape = 'buffer';
  await a.press('Connect Freighter');
  check('a signature in the old Buffer form gives the same key', (await a.key(A)) === key);
  alice.shape = 'base64';

  console.log('11. The wallet signs with another account');
  await a.newTab();
  alice.signAs = bob.keypair;
  const other = await a.refused('Connect Freighter');
  check(`reported by the wallet: "${other}"`, /another account/i.test(other || '') && (await a.key(A)) === null);
  await a.newTab();
  alice.claim = A;
  const forged = await a.refused('Connect Freighter');
  check(`not reported, caught by checking the signature: "${forged}"`, /does not belong/i.test(forged || '') && (await a.key(A)) === null);
  alice.signAs = null; alice.claim = null;

  console.log('12. An account the network has never seen (not funded)');
  const carol = newWallet(Keypair.random());
  const c = await page('/wallet', carol);
  const unfunded = await c.refused('Connect Freighter');
  check(`the page says: "${unfunded}"`, /not funded|no funds|does not exist/i.test(unfunded || '') && (unfunded || '').length < 200);
  check('and asks for no signature', carol.asked.message === 0 && carol.asked.tx === 0 && await noWallet(c));
} catch (e) { failed++; console.log('FAIL', e.message); }
// The refusals tested above are logged by the page on purpose; anything else is a real fault.
const faults = logs.filter((l) => !/rejected this request|not found in this browser|another network|another account|does not belong|no address|not funded/i.test(l));
if (faults.length) { failed++; console.log(faults.slice(0, 12).join('\n')); }
console.log(failed ? `${failed} check(s) FAILED, ${passed} passed` : `PASS, ${passed} checks.`);
chrome.kill();
await sleep(300);
rmSync(profile, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
