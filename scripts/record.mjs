// The app's own core (web/core.js) run in Node against testnet, for what the browser walk cannot stage:
// history the network no longer keeps, an old backup restored over a newer record, a record at rest,
// forged and replayed payment proofs, a wallet switched half way, and the amounts a person may type.
//
//   npm run build && npm run record
import { build } from 'esbuild';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const box = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), all: () => [...m.entries()] }; };
globalThis.localStorage = box();
globalThis.sessionStorage = box();

// The same sources the page is built from, bundled for Node. core.js reads its files next to the bundle: hand it the built ones.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
if (!existsSync(join(ROOT, 'public', 'app', 'circuits'))) { console.error('Run "npm run build" first.'); process.exit(1); }
const dir = mkdtempSync(join(ROOT, 'public', 'app', 'record-'));
await build({
  stdin: { contents: "export * from './core.js'; export { checkBundle, generateKeys, newRequest } from './check-core.js';", resolveDir: join(ROOT, 'web') },
  outfile: join(dir, 'core.mjs'), bundle: true, format: 'esm', platform: 'node', logLevel: 'warning',
  external: ['@stellar/stellar-sdk', 'stellar-confidential-token-sdk'],
});
const netFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => (String(url).startsWith('file:') ? new Response(await readFile(fileURLToPath(String(url).replace(/record-[^/]+\//, '')))) : netFetch(url, init));
const core = await import(pathToFileURL(join(dir, 'core.mjs')).href).finally(() => rmSync(dir, { recursive: true }));
const { checkBundle, generateKeys, newRequest } = core;
const { setUltraHonkBackendLoader, submitDeposit } = await import('stellar-confidential-token-sdk');

let failed = 0;
const check = (what, ok) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };
const refusal = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
const XLM = core.UNIT;

console.log('1. Typed amounts');
for (const [text, want] of [['12.5', 125n * XLM / 10n], ['1,234.5', 12345n * XLM / 10n], ['0.0000001', 1n], ['12,5', null], ['1,23', null], ['1e3', null], ['-1', null], ['0', null], ['0.00000001', null]]) {
  let got = null;
  try { got = core.parseAmount(text); } catch { /* refused */ }
  check(`"${text}" is ${want === null ? 'refused' : `${core.fmt(want)} XLM`}`, got === want);
}

console.log('2. The passphrase box');
const value = { note: 'big: plans', n: 7n, long: 'x'.repeat(400000) };
const sealed = await core.seal(value, 'correct horse battery');
const again = await core.seal(value, 'correct horse battery');
const opened = await core.unseal(sealed, 'correct horse battery');
check('a long record goes in and comes back unchanged, text that starts with "big:" included', opened.n === 7n && opened.note === value.note && opened.long === value.long);
check('salt and nonce are new every time', sealed.salt !== again.salt && sealed.iv !== again.iv);
check('a wrong passphrase is refused', /Wrong passphrase/.test(await refusal(() => core.unseal(sealed, 'wrong horse battery'))));
check('a changed file is refused', /damaged/.test(await refusal(() => core.unseal({ ...sealed, data: (sealed.data[0] === 'A' ? 'B' : 'A') + sealed.data.slice(1) }, 'correct horse battery'))));

console.log('3. An account on testnet, with two backups taken along the way');
await core.boot();
setUltraHonkBackendLoader(async () => (await import('@aztec/bb.js')).UltraHonkBackend);
const wallet = await core.newDemoWallet();
const alice = wallet.address;
const keys = await core.accountKeys();
const journal = new core.Journal(alice, keys);
await journal.sync();
await core.openAccount(keys, 0);
await core.deposit(20n * XLM); await core.merge(); await journal.sync();
const backup = () => core.store.unpack(core.store.pack({ address: alice, token: core.net.token, state: journal.state }));
const old = backup();
await core.deposit(5n * XLM); await core.merge(); await journal.sync();
check('25 XLM spendable, checked against the chain', journal.state.spendable.v === 25n * XLM && journal.checked.ok);
const rest = JSON.stringify(localStorage.all().filter(([k]) => k.includes('journal')));
check('the record at rest shows neither the balance nor its opening', rest.length > 100 && !rest.includes(String(25n * XLM)) && !rest.includes('big:') && !rest.includes('spendable'));

console.log('4. The network forgets everything up to now');
const horizon = journal.state.ledger;
const getEvents = core.client.server.getEvents;
core.client.server.getEvents = async (request) => { const r = await getEvents(request); return { ...r, events: r.events.filter((e) => e.ledger > horizon) }; };
const next = new core.Journal(alice, keys);
await next.sync();
check('the record in this browser still opens 25 XLM', next.state.spendable.v === 25n * XLM && next.checked.ok);
// The way an older page did it: the backup is put straight over the record, on disk and in memory.
core.store.set(next.key, old.state); next.state = old.state;
await next.sync();
check('an older backup put over it does not cost the newer record', next.state.spendable.v === 25n * XLM && next.checked.ok);
check('a backup of another account is refused', /another account/.test(await refusal(() => next.restore({ ...old, address: 'G' }))));
check('a backup without a record is refused', /no usable record/.test(await refusal(() => next.restore({ ...old, state: undefined }))));
const fresh = backup();
for (const [k] of localStorage.all()) if (k.includes('journal')) localStorage.removeItem(k);
const device = new core.Journal(alice, keys);
await device.sync();
check('a new device without a backup says it cannot spend, and sends nothing', !device.checked.ok && /does not match the chain/.test(await refusal(() => core.withdraw(device, XLM))));
check('there, a backup that is too old is reported as such', /too old/.test(await refusal(() => device.restore(old))));
await device.restore(fresh);
check('there, the right backup brings back 25 XLM', device.state.spendable.v === 25n * XLM && device.checked.ok);
core.client.server.getEvents = getEvents;

console.log('5. A second wallet, two enrollments in the same moment, and a wallet switched half way');
const bobAddress = (await core.newDemoWallet()).address;
core.useDemo(alice);
const first = core.enrollViewer('Alice, for herself');
core.useDemo(bobAddress);
const both = await Promise.all([first, core.enrollViewer('Bob, for himself')]);
check('both viewers get a number of their own, and it is their key that stands under it', both[0].id !== both[1].id && await core.ownsViewerKey(both[0].id, both[0].secret) && await core.ownsViewerKey(both[1].id, both[1].secret) && !(await core.ownsViewerKey(both[0].id, both[1].secret)));
const bobKeys = await core.accountKeys();
await core.openAccount(bobKeys, 0);
check("Alice's record is not used with Bob's wallet", /Another wallet/.test(await refusal(() => core.withdraw(device, XLM))));
core.useDemo(alice);
const paid = await core.send(device, bobAddress, 3n * XLM, (note) => { if (/proof/.test(note)) core.useDemo(bobAddress); });
check('Bob is picked while the proof is being made, and the payment is still signed by Alice', !!paid.hash);
core.useDemo(alice);
await device.sync();
check('Alice has 22 XLM left', device.state.spendable.v === 22n * XLM && device.checked.ok);

console.log('6. The balance moves between making a proof and sending it');
const transferProver = await core.prover('transfer');
const prove = transferProver.prove.bind(transferProver);
const afterProof = (fn) => { transferProver.prove = async (inputs) => { const out = await prove(inputs); transferProver.prove = prove; await fn(); return out; }; };
const bobSigner = core.useDemo(bobAddress).signer;
core.useDemo(alice);
afterProof(() => submitDeposit(core.client, bobSigner, bobAddress, alice, 2n * XLM));
check('money that arrives in between does not stop the payment', !!(await core.send(device, bobAddress, XLM)).hash);
afterProof(() => core.merge());
const moved = await refusal(() => core.send(device, bobAddress, XLM));
check('a merge in between, as from another tab, is refused by the network and said in plain words', /balance most likely changed/.test(core.explain(moved)));
await device.sync();
check('nothing was lost: 23 XLM, checked against the chain', device.state.spendable.v === 23n * XLM && device.checked.ok);

console.log('7. The proof of the first payment');
const ask = () => { const k = generateKeys(); return { label: '', secret: k.rR, request: newRequest(k) }; };
const mine = ask();
const other = ask();
const line = device.state.lines.find((l) => l.kind === 'sent');
const bundle = await core.disclose(device, line, mine.request);
const verdict = await checkBundle(bundle, [other, mine]);
check('it holds for the request it answers: Alice sent Bob 3 XLM', verdict.amount === 3n * XLM && verdict.disclosingAccount === alice && verdict.event.to === bobAddress && verdict.request.nu === mine.request.nu);
check('it does not hold for anybody else\'s request', /does not hold/.test(await refusal(() => checkBundle(bundle, [other]))));
check('with a changed sealed amount it is refused', /does not hold/.test(await refusal(() => checkBundle({ ...bundle, vTildeDisc: `0x${'0'.repeat(63)}1` }, [mine]))));
const flip = bundle.proof.slice(0, -1) + (bundle.proof.endsWith('0') ? '1' : '0');
check('with one changed digit in the proof it is refused', !!(await refusal(() => checkBundle({ ...bundle, proof: flip }, [mine]))));
check('relabelled as the receiver\'s proof it is refused', !!(await refusal(() => checkBundle({ ...bundle, circuitId: 'disclose_recipient' }, [mine]))));
check('pointed at a payment that is not on chain it is refused', /not found on chain/.test(await refusal(() => checkBundle({ ...bundle, refE: { ...bundle.refE, txHash: '0'.repeat(64) } }, [mine]))));
core.useDemo(alice);
const second = await core.send(device, bobAddress, 4n * XLM);
await device.sync();
const line2 = device.state.lines.find((l) => l.tx === second.hash);
const elsewhere = await core.disclose(device, line2, mine.request);
check('pointed at another real payment of the same two people it is refused', /does not hold/.test(await refusal(() => checkBundle({ ...bundle, refE: elsewhere.refE }, [mine]))));
check('and the honest proof of that one reads 4 XLM', (await checkBundle(elsewhere, [mine])).amount === 4n * XLM);

console.log(failed ? `${failed} check(s) FAILED` : 'PASS');
process.exit(failed ? 1 : 0);
