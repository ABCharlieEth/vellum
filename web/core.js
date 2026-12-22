// Shared parts of the Vellum browser app: the chain client, wallets, provers,
// the holder's journal, the viewer's statement and the passphrase box.
// Nothing here talks to a Vellum server: the browser reads and writes the chain itself.
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { isConnected, requestAccess, getNetwork, signTransaction, signMessage } from '@stellar/freighter-api';
import {
  ChainClient, CircuitProver, MemoryStore, StateEngine, H,
  addressToField, auditTransferRecipientChannel, auditTransferSenderChannel, auditWithdraw,
  buildRegisterWitness, buildTransferWitness, buildWithdrawWitness, commit, deriveKeys, deriveSk,
  fpAdd, fromHex, humanizeContractError, hybridFetchEvents, keypairSigner, pointFromBytes, pointFromJson,
  pointToBytes, pointToJson, proveRecipientDisclosure, proveSenderDisclosure, randomScalar, scalarMul,
  sep53Payload, setUltraHonkBackendLoader, skSigningMessage, submitDeposit, submitMerge, submitRegister,
  submitTransfer, submitWithdraw, toHex32,
} from 'stellar-confidential-token-sdk';

export let net = null;
export let client = null;
const times = new Map(); // ledger number to close time, filled as event pages pass through

export async function boot() {
  net = (await (await fetch(new URL('./deployments.json', import.meta.url))).json()).testnet;
  client = new ChainClient({
    rpcUrl: net.rpc,
    networkPassphrase: net.passphrase,
    contracts: { token: net.token, verifier: net.verifier, auditor: net.registry },
  });
  const getEvents = client.server.getEvents.bind(client.server);
  client.server.getEvents = async (request) => {
    const response = await getEvents(request);
    for (const e of response.events) times.set(e.ledger, e.ledgerClosedAt);
    return response;
  };
  // The prover is loaded as it ships, from the folder next to this bundle.
  setUltraHonkBackendLoader(async () => (await import(new URL('./bb/index.js', import.meta.url).href)).UltraHonkBackend);
  return net;
}

// ---------- small helpers ----------

export const UNIT = 10n ** 7n;
export const VALUE_BOUND = 1n << 127n;

/** Base units to a plain decimal string, "12.5". */
export function fmt(v) {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const frac = (a % UNIT).toString().padStart(7, '0').replace(/0+$/, '');
  const whole = (a / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

/** A typed amount to base units. Throws a readable message on bad input. */
export function parseAmount(text) {
  // A comma only counts as a thousands mark. "12,5" is refused, never read as 125.
  const typed = String(text).trim();
  const s = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(typed) ? typed.replace(/,/g, '') : typed;
  if (!/^\d{1,12}(\.\d{1,7})?$/.test(s)) throw new Error('Enter an amount like 12.5, with a point and at most 7 decimals.');
  const [whole, frac = ''] = s.split('.');
  const v = BigInt(whole) * UNIT + BigInt(frac.padEnd(7, '0'));
  if (v <= 0n) throw new Error('The amount must be more than zero.');
  return v;
}

export const short = (a) => (a && a.length > 12 ? `${a.slice(0, 4)}...${a.slice(-4)}` : a);
export const txLink = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const isAccount = (a) => { try { return Keypair.fromPublicKey(a) && true; } catch { return false; } };

const pack = (o) => JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? `big:${v}` : v));
const unpack = (s) => JSON.parse(s, (_k, v) => (typeof v === 'string' && /^big:-?\d+$/.test(v) ? BigInt(v.slice(4)) : v));
export const store = {
  get: (key, fallback = null) => { const raw = localStorage.getItem(`vellum:${key}`); return raw ? unpack(raw) : fallback; },
  set: (key, value) => localStorage.setItem(`vellum:${key}`, pack(value)),
  del: (key) => localStorage.removeItem(`vellum:${key}`),
  pack, unpack,
};

/** Turn any failure into one sentence a person can act on. */
export function explain(error) {
  const raw = String(error?.message || error);
  if (/Error\(Contract, #3506\)/.test(raw)) return 'The network refused the proof and nothing was moved. The balance most likely changed while the proof was being made, for example in another tab. Refresh and try again.';
  if (/confirmation timed out/.test(raw)) return `The network took the transaction but has not confirmed it yet, so it may still go through. Refresh before you try again. ${raw.match(/\(tx \w+\)/)?.[0] || ''}`.trim();
  const known = humanizeContractError(raw);
  if (known) return known.replace(' \u2014 ', ': ');
  if (/Error\(Contract, #1\)/.test(raw)) return 'That viewer number does not exist.';
  if (/Error\(Contract, #2\)/.test(raw)) return 'The name must be between 1 and 48 characters.';
  if (/Error\(Contract, #10\)|balance is not sufficient|resulting balance/i.test(raw)) return 'The wallet does not hold enough XLM for this.';
  if (/Failed to fetch|NetworkError|ECONN/i.test(raw)) return 'The network did not answer. Check the connection and try again.';
  return raw.length > 300 ? `${raw.slice(0, 300)}...` : raw;
}

// ---------- wallets ----------

/** The wallet in use on this page. `signer` is what the chain client signs with. */
export const session = { kind: null, name: null, address: null, signer: null, secret: null };
const NAMES = ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank', 'Grace', 'Heidi'];

export const demoWallets = () => store.get('wallets', []);

/** Make a testnet key in this browser and fund it from the public faucet. */
export async function newDemoWallet() {
  const keypair = Keypair.random();
  // The public faucet turns away bursts, so ask a few times before giving up.
  let funded = false;
  for (let attempt = 0; attempt < 4 && !funded; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 2500 * attempt));
    funded = await fetch(`${net.friendbot}?addr=${keypair.publicKey()}`).then((res) => res.ok, () => false);
  }
  if (!funded) throw new Error('The testnet faucet is busy and did not fund the wallet. Try again in a moment.');
  const list = demoWallets(); // read after the wait, another tab may have added one
  const wallet = { name: NAMES[list.length] || `Wallet ${list.length + 1}`, address: keypair.publicKey(), secret: keypair.secret() };
  store.set('wallets', [...list, wallet]);
  return useDemo(wallet.address);
}

export function useDemo(address) {
  const wallet = demoWallets().find((w) => w.address === address);
  if (!wallet) throw new Error('That demo wallet is not in this browser.');
  Object.assign(session, { kind: 'demo', name: wallet.name, address: wallet.address, secret: wallet.secret, signer: keypairSigner(wallet.secret, net.passphrase) });
  store.set('active', { kind: 'demo', address });
  return session;
}

const freighterFail = (e) => new Error(typeof e === 'string' ? e : e?.message || 'Freighter refused the request.');

/** Freighter must be on the network this app runs on: a key or a signature made on another one is of no use here. */
async function freighterOnNet() {
  const where = await getNetwork();
  if (where.error) throw freighterFail(where.error);
  if (where.networkPassphrase !== net.passphrase) throw new Error('Freighter is on another network. Switch it to Testnet in the wallet and try again.');
}

export async function useFreighter() {
  const found = await isConnected();
  if (!found.isConnected) throw new Error('Freighter was not found in this browser. Install it, or use a demo wallet.');
  const access = await requestAccess();
  if (access.error) throw freighterFail(access.error);
  const address = access.address;
  if (!address) throw new Error('Freighter gave no address. Unlock it, allow this site and try again.');
  await freighterOnNet();
  const known = await client.server.getAccount(address).then(() => true, (e) => { if (/not found/i.test(String(e?.message))) return false; throw e; });
  if (!known) throw new Error('This Freighter account is not funded on testnet yet. Fund it with testnet XLM (Friendbot) and connect again.');
  Object.assign(session, {
    kind: 'freighter', name: 'Freighter', address, secret: null,
    signer: {
      publicKey: address,
      async sign(txXdr) {
        await freighterOnNet();
        const res = await signTransaction(txXdr, { networkPassphrase: net.passphrase, address });
        if (res.error) throw freighterFail(res.error);
        if (res.signerAddress && res.signerAddress !== address) throw new Error('Freighter signed with another account. Switch it back and try again.');
        return res.signedTxXdr;
      },
    },
  });
  store.set('active', { kind: 'freighter', address });
  return session;
}

/** Pick up the wallet used last time, if it is a demo wallet (Freighter is asked again on a click). */
export function resumeWallet() {
  const last = store.get('active');
  if (last?.kind === 'demo' && demoWallets().some((w) => w.address === last.address)) return useDemo(last.address);
  return null;
}

const tabKey = (address) => `vellum:sk:${net.token}:${address}`;

export function forgetWallet() {
  if (session.address) sessionStorage.removeItem(tabKey(session.address));
  Object.assign(session, { kind: null, name: null, address: null, signer: null, secret: null });
  store.del('active');
}

async function freighterSignature(text, address) {
  await freighterOnNet();
  const res = await signMessage(text, { networkPassphrase: net.passphrase, address });
  if (res.error) throw freighterFail(res.error);
  if (res.signerAddress && res.signerAddress !== address) throw new Error('Freighter signed with another account. Switch it back and try again.');
  const s = res.signedMessage;
  if (typeof s === 'string') return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  if (s instanceof Uint8Array) return new Uint8Array(s);
  if (Array.isArray(s?.data)) return Uint8Array.from(s.data);
  throw new Error('Freighter returned no usable signature.');
}

/**
 * The confidential key of the connected wallet for this token. It is derived from a
 * signature over a fixed message, so the wallet alone brings it back on any device.
 * With Freighter the derived key is kept for this tab until it closes or disconnects.
 */
export async function accountKeys() {
  const { kind, address, secret } = session; // the wallet this started with, whatever is picked meanwhile
  const message = skSigningMessage(net.token, address);
  const payload = sep53Payload(message);
  let root;
  if (kind === 'demo') {
    root = new Uint8Array(Keypair.fromSecret(secret).sign(payload));
  } else {
    const cached = sessionStorage.getItem(tabKey(address));
    if (cached) return deriveKeys(BigInt(cached), addressToField(net.token));
    const text = new TextDecoder().decode(message);
    const first = await freighterSignature(text, address);
    const second = await freighterSignature(text, address);
    if (!Keypair.fromPublicKey(address).verify(payload, first)) throw new Error('The signature does not belong to this account, so no key was made.');
    if (first.length !== second.length || !first.every((b, i) => b === second[i])) {
      throw new Error('The wallet gave two different signatures for the same message, so the key could not be brought back later. No key was made.');
    }
    if (session.address !== address) throw new Error('The wallet was switched while the key was being made. Try again.');
    root = first;
  }
  const { sk, addrF } = deriveSk(root, net.token, address);
  if (kind === 'freighter') sessionStorage.setItem(tabKey(address), sk.toString());
  return deriveKeys(sk, addrF);
}

/** Public XLM balance of an address, in base units. */
export async function publicBalance(address) {
  try {
    return BigInt(scValToNative(await client.simulate(net.asset.id, 'balance', [new Address(address).toScVal()])));
  } catch { return 0n; }
}

// ---------- provers ----------

const provers = new Map();
/** One prover per circuit for the life of the page. Disclosure circuits use the zero-knowledge flavour. */
export async function prover(name) {
  if (!provers.has(name)) {
    const circuit = await (await fetch(new URL(`./circuits/${name}.json`, import.meta.url))).json();
    provers.set(name, new CircuitProver(circuit, { zk: name.startsWith('disclose_') }));
  }
  return provers.get(name);
}

export async function pinnedKey(name) {
  const { vkBase64 } = await (await fetch(new URL(`./circuits/${name}.vk.json`, import.meta.url))).json();
  return Uint8Array.from(atob(vkBase64), (c) => c.charCodeAt(0));
}

// ---------- the viewer registry ----------

const viewerCache = new Map();
export async function viewer(id) {
  if (!viewerCache.has(id)) {
    const v = scValToNative(await client.simulate(net.registry, 'viewer', [xdr.ScVal.scvU32(id)]));
    viewerCache.set(id, { id, owner: v.owner, name: v.name, key: new Uint8Array(v.key), ledger: v.enrolled_ledger });
  }
  return viewerCache.get(id);
}

export async function viewerCount() {
  return Number(scValToNative(await client.simulate(net.registry, 'count', [])));
}

/** The newest `limit` viewers, newest first. */
export async function latestViewers(limit = 12) {
  const count = await viewerCount();
  const ids = Array.from({ length: Math.min(limit, count) }, (_x, i) => count - 1 - i);
  return { count, list: await Promise.all(ids.map(viewer)) };
}

/** Enroll the public half of a fresh viewing key. Returns its number and the secret half. */
export async function enrollViewer(name) {
  const secret = randomScalar();
  const { address, signer } = actor();
  const enroll = () => client.invoke(net.registry, 'enroll', [
    new Address(address).toScVal(),
    nativeToScVal(name, { type: 'string' }),
    xdr.ScVal.scvBytes(pointToBytes(scalarMul(secret, H))),
  ], signer);
  // Numbers count up, so when several people enroll in the same moment only the first gets the number they
  // all prepared for and the other transactions fail. A failed one changed nothing: wait a little and prepare again.
  let done = null;
  for (let left = 3; !done; left--) {
    try { done = await enroll(); } catch (e) {
      if (left <= 0 || !/failed on-chain/.test(String(e?.message))) throw e;
      await new Promise((r) => setTimeout(r, Math.random() * 6000));
    }
  }
  return { id: Number(scValToNative(done.returnValue)), secret, hash: done.hash };
}

/** True when `secret` is the secret half of the key enrolled under viewer `id`. */
export async function ownsViewerKey(id, secret) {
  return scalarMul(secret, H).equals(pointFromBytes((await viewer(id)).key));
}

// ---------- reading the chain ----------

const zero = () => ({ v: 0n, r: 0n });
const add = (a, b) => ({ v: a.v + b.v, r: fpAdd(a.r, b.r) });
const opens = (o, point) => { try { return commit(o.v, o.r).equals(point); } catch { return false; } };
const stamp = (ev) => ({ id: ev.cursor, ledger: ev.ledger, tx: ev.txHash, at: times.get(ev.ledger) || null });

/** Events after `cursor`, or everything the RPC still holds when there is none. */
async function eventsSince(cursor) {
  if (cursor) {
    try { return await hybridFetchEvents(client, undefined, { fromLedger: net.fromLedger, startCursor: cursor }); } catch { /* the cursor aged out of the RPC, read what is left */ }
  }
  return hybridFetchEvents(client, undefined, { fromLedger: net.fromLedger });
}

const freshRecord = () => ({ registered: false, viewerId: null, spendable: zero(), receiving: zero(), cursor: null, ledger: 0, lines: [] });
const isOpening = (o) => typeof o?.v === 'bigint' && typeof o?.r === 'bigint';
const isRecord = (s) => isOpening(s?.spendable) && isOpening(s?.receiving) && Array.isArray(s.lines);
const score = (c) => c.spendableOk + c.receivingOk;

/** The key that locks the record in this browser. Only the account key gives it. */
async function recordKey(keys, name) {
  const bytes = (text) => new TextEncoder().encode(text);
  const base = await crypto.subtle.importKey('raw', bytes(toHex32(keys.sk)), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: bytes(`vellum record ${name}`) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/**
 * The holder's own record: the openings of both balances and a line per event,
 * rebuilt from chain events with the holder's key and kept in this browser,
 * encrypted under a key that only the account key gives.
 * The RPC only holds about seven days of events, so this record (and its
 * backup) is what keeps an older balance spendable. The last record that opened
 * what the chain holds is kept next to the current one and is only replaced by
 * another that does, so an old or wrong backup cannot destroy it.
 */
export class Journal {
  constructor(address, keys) {
    this.address = address;
    this.keys = keys;
    this.key = `journal:${net.token}:${address}`;
    this.engine = new StateEngine({ client, store: new MemoryStore(), keys, address, fromLedger: net.fromLedger });
    this.state = null; // read on the first sync
    this.good = null;
    this.checked = { ok: false, spendableOk: false, receivingOk: false };
  }

  async load() {
    this.lock ??= await recordKey(this.keys, this.key);
    const read = async (name) => {
      try {
        const kept = store.get(name);
        const s = kept?.sealed ? unpack(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(kept.iv) }, this.lock, unb64(kept.data)))) : kept;
        return isRecord(s) ? s : null;
      } catch { return null; }
    };
    this.good ??= await read(`${this.key}:good`);
    if (!isRecord(this.state)) this.state = await read(this.key) || structuredClone(this.good) || freshRecord();
  }

  async save() {
    const put = async (name, s) => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.lock, new TextEncoder().encode(pack(s)));
      store.set(name, { sealed: 1, iv: b64(iv), data: b64(data) });
    };
    if (this.checked.ok) { this.good = structuredClone(this.state); await put(`${this.key}:good`, this.good); }
    await put(this.key, this.state);
  }

  apply(ev) {
    const s = this.state;
    const me = this.address;
    if (s.lines.some((l) => l.id === ev.cursor)) return;
    const line = (more) => s.lines.push({ ...stamp(ev), ...more });
    switch (ev.type) {
      case 'register':
        if (ev.account !== me) break;
        s.registered = true; s.viewerId = ev.auditorId;
        line({ kind: 'open', viewerId: ev.auditorId });
        break;
      case 'deposit':
        if (ev.to !== me) break;
        s.receiving = add(s.receiving, { v: ev.amount, r: 0n });
        line({ kind: 'deposit', amount: ev.amount, party: ev.from });
        break;
      case 'merge':
        if (ev.account !== me) break;
        line({ kind: 'merge', amount: s.receiving.v, balance: s.spendable.v + s.receiving.v });
        s.spendable = add(s.spendable, s.receiving); s.receiving = zero();
        break;
      case 'withdraw': {
        if (ev.from !== me) break;
        const next = this.engine.openSpendable(ev.bTilde, ev.sigma);
        line({ kind: 'withdraw', amount: ev.amount, party: ev.to, balance: next.v });
        s.spendable = next;
        break;
      }
      case 'transfer': {
        const proofOf = { rE: pointToJson(ev.rE), sigma: toHex32(ev.sigma), vTilde: toHex32(ev.vTilde), from: ev.from, to: ev.to };
        if (ev.from === me) {
          const next = this.engine.openSpendable(ev.bTilde, ev.sigma);
          s.lines.push({ ...stamp(ev), id: ev.cursor, kind: 'sent', amount: s.spendable.v - next.v, party: ev.to, balance: next.v, proofOf });
          s.spendable = next;
        }
        if (ev.to === me) {
          const inc = this.engine.decryptIncoming(ev.rE, ev.vTilde, ev.sigma);
          s.receiving = add(s.receiving, { v: inc.vTransfer, r: inc.rTransfer });
          s.lines.push({ ...stamp(ev), id: ev.from === me ? `${ev.cursor}:in` : ev.cursor, kind: 'received', amount: inc.vTransfer, party: ev.from, proofOf });
        }
        break;
      }
    }
  }

  /** Read new events into the current record, then check both openings against the commitments the chain holds. */
  async follow(attempts = 3) {
    for (let attempt = 1; ; attempt++) {
      const { events, cursor } = await eventsSince(this.state.cursor);
      for (const ev of events) this.apply(ev);
      if (cursor) this.state.cursor = cursor;
      this.state.ledger = events.reduce((top, e) => Math.max(top, e.ledger), this.state.ledger);
      const onChain = await client.confidentialBalance(this.address);
      if (!onChain) {
        this.checked = { ok: !this.state.registered, spendableOk: !this.state.registered, receivingOk: !this.state.registered };
      } else {
        this.state.registered = true;
        if (this.state.viewerId === null) this.state.viewerId = onChain.auditorId;
        const spendableOk = opens(this.state.spendable, onChain.spendableBalance);
        const receivingOk = opens(this.state.receiving, onChain.receivingBalance);
        this.checked = { ok: spendableOk && receivingOk, spendableOk, receivingOk };
      }
      if (this.checked.ok || attempt >= attempts) break;
      await new Promise((r) => setTimeout(r, 2500)); // the event may be a ledger behind the balance
    }
  }

  /** Bring the record up to date. When it does not open what the chain holds, try again from the last one that did. */
  async sync() {
    await this.load();
    await this.follow();
    if (!this.checked.ok && this.good) {
      const [state, checked] = [this.state, this.checked];
      this.state = structuredClone(this.good);
      await this.follow(1);
      if (score(this.checked) <= score(checked)) Object.assign(this, { state, checked });
    }
    await this.save();
    return this.state;
  }

  /** Take in what a backup file held. Fails when it does not lead to the balances the chain holds. */
  async restore(inner) {
    if (inner?.address !== this.address || inner.token !== net.token) throw new Error('This backup belongs to another account.');
    if (!isRecord(inner.state)) throw new Error('There is no usable record in this backup.');
    await this.load();
    this.state = structuredClone(inner.state);
    await this.sync();
    if (!this.checked.ok) throw new Error('This backup does not lead to the balances the chain holds now. It is too old, or a newer one is needed.');
  }

  /** The spendable opening, only if the chain agrees with it. */
  async spendable() {
    await this.sync();
    if (!this.checked.spendableOk) throw new Error('This browser\'s record of the balance does not match the chain, so nothing was sent. Restore a backup of this account, or wait a moment and try again.');
    return { ...this.state.spendable };
  }
}

// ---------- the holder's actions ----------

/** The wallet an action starts with. It stays the signer even when another one is picked while a proof is made. */
function actor(journal) {
  const { address, signer } = session;
  if (!signer) throw new Error('Connect a wallet first.');
  if (journal && journal.address !== address) throw new Error('Another wallet was picked in the meantime. Nothing was sent.');
  return { address, signer };
}

export async function openAccount(keys, viewerId) {
  const { address, signer } = actor();
  const w = buildRegisterWitness(keys, address);
  const { proof } = await (await prover('register')).prove(w.inputs);
  return submitRegister(client, signer, address, viewerId, w, proof);
}

export const deposit = (amount) => submitDeposit(client, session.signer, session.address, session.address, amount);
export const merge = () => submitMerge(client, session.signer, session.address);

/** Who a payment would go to: their viewing key and the viewer they chose. Null when they have no account. */
export async function recipient(address) {
  const account = await client.confidentialBalance(address);
  if (!account) return null;
  return { account, viewer: await viewer(account.auditorId) };
}

export async function send(journal, to, amount, note = () => {}) {
  const { address, signer } = actor(journal);
  const there = await recipient(to);
  if (!there) throw new Error('That address has no Vellum account yet, so it cannot receive a private payment.');
  const open = await journal.spendable();
  if (amount > open.v) throw new Error(`The spendable balance is ${fmt(open.v)} XLM. Merge incoming funds first if you have any.`);
  const mine = await viewer(journal.state.viewerId);
  const w = buildTransferWitness({
    keys: journal.keys, v: open.v, r: open.r, amount,
    pvkB: there.account.viewingPublicKey, kAudR: pointFromBytes(there.viewer.key), kAudS: pointFromBytes(mine.key),
  });
  note('Making the proof in this browser...');
  const { proof } = await (await prover('transfer')).prove(w.inputs);
  note('Sending it to the network...');
  return submitTransfer(client, signer, address, to, w, proof);
}

export async function withdraw(journal, amount, note = () => {}) {
  const { address, signer } = actor(journal);
  const open = await journal.spendable();
  if (amount > open.v) throw new Error(`The spendable balance is ${fmt(open.v)} XLM.`);
  const mine = await viewer(journal.state.viewerId);
  const w = buildWithdrawWitness({ keys: journal.keys, v: open.v, r: open.r, amount, kAudS: pointFromBytes(mine.key) });
  note('Making the proof in this browser...');
  const { proof } = await (await prover('withdraw')).prove(w.inputs);
  note('Sending it to the network...');
  return submitWithdraw(client, signer, address, address, amount, w, proof);
}

/** Answer one request with a proof about one payment, for the person who asked and nobody else. */
export async function disclose(journal, line, request) {
  const p = line.proofOf;
  const event = { type: 'transfer', ledger: line.ledger, txHash: line.tx, cursor: line.id.replace(/:in$/, ''), from: p.from, to: p.to, rE: pointFromJson(p.rE), sigma: fromHex(p.sigma), vTilde: fromHex(p.vTilde) };
  if (line.kind === 'received') {
    return proveRecipientDisclosure({ keys: journal.keys, event, request, prover: await prover('disclose_recipient') });
  }
  const there = await client.confidentialBalance(p.to);
  if (!there) throw new Error('The receiving account can no longer be read from the chain.');
  const out = await proveSenderDisclosure({ keys: journal.keys, event, pvkB: there.viewingPublicKey, request, prover: await prover('disclose_sender') });
  if (!out.disclosable) throw new Error('This payment cannot be proven from the sender side with this key.');
  return out.bundle;
}

// ---------- the viewer's side ----------

/** Every event the RPC still holds for the token, oldest first. */
export async function allEvents() {
  return (await eventsSince(null)).events;
}

/** Accounts whose registration named viewer `id`. */
export const accountsOf = (events, id) => events.filter((e) => e.type === 'register' && e.auditorId === id).map((e) => ({ address: e.account, ...stamp(e) }));

/**
 * What a viewer can read about one account with secret `k`, line by line, and
 * whether the result opens the commitments the chain holds now. A value that
 * does not decrypt to a sane number is reported as unreadable, never guessed.
 */
export async function statement(events, address, k) {
  const lines = [];
  let spendable = zero();
  let receiving = zero();
  let started = false;
  const sane = (...values) => values.every((v) => v < VALUE_BOUND);
  for (const ev of events) {
    const row = (more) => lines.push({ ...stamp(ev), ...more });
    if (ev.type === 'register' && ev.account === address) { started = true; row({ kind: 'open', viewerId: ev.auditorId }); }
    if (ev.type === 'deposit' && ev.to === address) {
      receiving = receiving && add(receiving, { v: ev.amount, r: 0n });
      row({ kind: 'deposit', amount: ev.amount, party: ev.from });
    }
    if (ev.type === 'merge' && ev.account === address) {
      spendable = spendable && receiving ? add(spendable, receiving) : null;
      receiving = zero();
      row({ kind: 'merge', balance: spendable?.v ?? null });
    }
    if (ev.type === 'withdraw' && ev.from === address) {
      const d = auditWithdraw(k, ev);
      spendable = sane(d.senderBalance) ? { v: d.senderBalance, r: d.senderBlinding } : null;
      row({ kind: 'withdraw', amount: ev.amount, party: ev.to, balance: spendable?.v ?? null });
    }
    if (ev.type === 'transfer' && ev.from === address) {
      const d = auditTransferSenderChannel(k, ev);
      const ok = sane(d.amount, d.senderBalance);
      spendable = ok ? { v: d.senderBalance, r: d.senderBlinding } : null;
      row({ kind: 'sent', amount: ok ? d.amount : null, party: ev.to, balance: spendable?.v ?? null });
    }
    if (ev.type === 'transfer' && ev.to === address) {
      const d = auditTransferRecipientChannel(k, ev);
      const ok = sane(d.amount);
      receiving = ok && receiving ? add(receiving, { v: d.amount, r: d.rTransfer }) : null;
      row({ kind: 'received', amount: ok ? d.amount : null, party: ev.from });
    }
  }
  const onChain = await client.confidentialBalance(address);
  const spendableOk = !!(started && onChain && spendable && opens(spendable, onChain.spendableBalance));
  const receivingOk = !!(started && onChain && receiving && opens(receiving, onChain.receivingBalance));
  return { address, lines, complete: started, spendable: spendable?.v ?? null, receiving: receiving?.v ?? null, spendableOk, receivingOk };
}

// ---------- the passphrase box ----------

const b64 = (bytes) => btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join('')); // no spread, a long record overflows it
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const ROUNDS = 600000;

async function boxKey(passphrase, salt, rounds) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Encrypt any value under a passphrase (PBKDF2 with SHA-256, then AES-256-GCM). */
export async function seal(value, passphrase, about = {}) {
  if (String(passphrase).length < 8) throw new Error('Use a passphrase of at least 8 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await boxKey(passphrase, salt, ROUNDS), new TextEncoder().encode(pack(value)));
  return { vellum: 1, ...about, kdf: 'PBKDF2-SHA256', rounds: ROUNDS, cipher: 'AES-256-GCM', salt: b64(salt), iv: b64(iv), data: b64(data) };
}

export async function unseal(box, passphrase) {
  if (box?.vellum !== 1 || !box.data) throw new Error('This is not a Vellum file.');
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, await boxKey(passphrase, unb64(box.salt), box.rounds), unb64(box.data));
    return unpack(new TextDecoder().decode(plain));
  } catch { throw new Error('Wrong passphrase, or the file is damaged.'); }
}

export function download(name, text, type = 'application/json') {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
