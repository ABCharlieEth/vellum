// End to end run on testnet, from the command line, with real proofs.
//
// Three viewers enroll their own viewing keys. Alice picks the first as her
// viewer, Bob picks the second. Alice pays Bob confidentially. Then each
// viewer reads the chain with their own key, and the run checks that each one
// sees exactly what the holder who chose them agreed to show, and no more.
//
//   npm run demo
import { readFileSync } from 'node:fs';
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import {
  ChainClient, CircuitProver, MemoryStore, StateEngine, H,
  addressToField, auditTransferRecipientChannel, auditTransferSenderChannel, auditWithdraw,
  buildRegisterWitness, buildTransferWitness, buildWithdrawWitness, commit, deriveKeys,
  hybridFetchEvents, keypairSigner, pointToBytes, randomScalar, scalarMul,
  submitDeposit, submitMerge, submitRegister, submitTransfer, submitWithdraw,
} from 'stellar-confidential-token-sdk';
import { loadCircuit } from 'stellar-confidential-token-sdk/proving/artifacts';

const net = JSON.parse(readFileSync(new URL('../deployments.json', import.meta.url))).testnet;
const XLM = 10_000_000n;
const step = (text) => console.log(`\n${text}`);
let failed = 0;
const check = (what, ok) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const client = new ChainClient({
  rpcUrl: net.rpc,
  networkPassphrase: net.passphrase,
  contracts: { token: net.token, verifier: net.verifier, auditor: net.registry },
});

async function account(name) {
  const keypair = Keypair.random();
  const res = await fetch(`${net.friendbot}?addr=${keypair.publicKey()}`);
  if (!res.ok) throw new Error(`faucet answered ${res.status}`);
  return { name, address: keypair.publicKey(), signer: keypairSigner(keypair.secret(), net.passphrase) };
}

/** A viewer makes a key and enrolls its public half. The secret never leaves them. */
async function enroll(who, label) {
  const secret = randomScalar();
  const point = scalarMul(secret, H);
  const once = () => client.invoke(net.registry, 'enroll', [
    new Address(who.address).toScVal(),
    nativeToScVal(label, { type: 'string' }),
    xdr.ScVal.scvBytes(Buffer.from(pointToBytes(point))),
  ], who.signer);
  // Somebody else on testnet may take the number this was prepared for. That one fails, so prepare it again.
  let done = null;
  for (let left = 3; !done; left--) {
    try { done = await once(); } catch (e) {
      if (left <= 0 || !/failed on-chain/.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, Math.random() * 6000));
    }
  }
  const id = scValToNative(done.returnValue);
  console.log(`  ${label}: viewer ${id} (${done.hash})`);
  return { id, secret, point, label };
}

step('1. Five fresh testnet accounts from the faucet');
const [alice, bob, accountant, bank, stranger] = await Promise.all(['Alice', 'Bob', 'Accountant', 'Bank', 'Stranger'].map(account));

step('2. Three viewers enroll their own keys in the open registry');
const vAccountant = await enroll(accountant, "Alice's accountant");
const vBank = await enroll(bank, "Bob's bank");
const vStranger = await enroll(stranger, 'Somebody else');

step('3. Alice and Bob register confidential accounts, each naming their own viewer');
const addrF = addressToField(net.token);
const provers = Object.fromEntries(['register', 'transfer', 'withdraw'].map((n) => [n, new CircuitProver(loadCircuit(n))]));
for (const [who, viewer] of [[alice, vAccountant], [bob, vBank]]) {
  who.keys = deriveKeys(randomScalar(), addrF);
  who.viewer = viewer;
  who.engine = new StateEngine({ client, store: new MemoryStore(), keys: who.keys, address: who.address, fromLedger: net.fromLedger });
  const w = buildRegisterWitness(who.keys, who.address);
  const { proof } = await provers.register.prove(w.inputs);
  const done = await submitRegister(client, who.signer, who.address, viewer.id, w, proof);
  console.log(`  ${who.name} registered with viewer ${viewer.id}, "${viewer.label}" (${done.hash})`);
}

step('4. Alice deposits 100 XLM (deposits are public) and merges it into her spendable balance');
console.log(`  deposit ${(await submitDeposit(client, alice.signer, alice.address, alice.address, 100n * XLM)).hash}`);
console.log(`  merge   ${(await submitMerge(client, alice.signer, alice.address)).hash}`);

step('5. Alice pays Bob 37.5 XLM confidentially: the amount is hidden on chain');
const SENT = 375n * XLM / 10n;
await alice.engine.sync();
const open = await alice.engine.spendableForProof();
const tw = buildTransferWitness({
  keys: alice.keys, v: open.v, r: open.r, amount: SENT,
  pvkB: bob.keys.PVK, kAudR: vBank.point, kAudS: vAccountant.point,
});
const started = Date.now();
const tProof = await provers.transfer.prove(tw.inputs);
console.log(`  proof made in ${((Date.now() - started) / 1000).toFixed(1)} s, ${tProof.proof.length} bytes`);
console.log(`  transfer ${(await submitTransfer(client, alice.signer, alice.address, bob.address, tw, tProof.proof)).hash}`);

step('6. Bob sees the payment with his own key, merges it, and withdraws 10 XLM to his public balance');
const bState = await bob.engine.sync();
check('Bob decrypts the incoming amount', bState.receiving.v === SENT);
await submitMerge(client, bob.signer, bob.address);
await bob.engine.sync();
const bOpen = await bob.engine.spendableForProof();
const ww = buildWithdrawWitness({ keys: bob.keys, v: bOpen.v, r: bOpen.r, amount: 10n * XLM, kAudS: vBank.point });
const wProof = await provers.withdraw.prove(ww.inputs);
console.log(`  withdraw ${(await submitWithdraw(client, bob.signer, bob.address, bob.address, 10n * XLM, ww, wProof.proof)).hash}`);

step('7. What each viewer can read from the chain with their own key');
const { events } = await hybridFetchEvents(client, undefined, { fromLedger: net.fromLedger });
const evT = events.find((e) => e.type === 'transfer' && e.from === alice.address && e.to === bob.address);
const evW = events.find((e) => e.type === 'withdraw' && e.from === bob.address);
const aliceOnChain = await client.confidentialBalance(alice.address);
const bobOnChain = await client.confidentialBalance(bob.address);
// A decryption is only believed if it opens the commitment the chain holds.
const opens = (v, r, point) => { try { return commit(v, r).equals(point); } catch { return false; } };

const acc = auditTransferSenderChannel(vAccountant.secret, evT);
check(`the accountant reads the amount Alice sent: ${Number(acc.amount) / 1e7} XLM`, acc.amount === SENT);
check(`the accountant reads Alice's balance after it: ${Number(acc.senderBalance) / 1e7} XLM, and it opens her on-chain commitment`,
  acc.senderBalance === 100n * XLM - SENT && opens(acc.senderBalance, acc.senderBlinding, aliceOnChain.spendableBalance));

const bnk = auditTransferRecipientChannel(vBank.secret, evT);
check(`the bank reads the amount Bob received: ${Number(bnk.amount) / 1e7} XLM`, bnk.amount === SENT);
const bnkW = auditWithdraw(vBank.secret, evW);
check(`the bank reads Bob's balance after his withdrawal: ${Number(bnkW.senderBalance) / 1e7} XLM, and it opens his on-chain commitment`,
  bnkW.senderBalance === SENT - 10n * XLM && opens(bnkW.senderBalance, bnkW.senderBlinding, bobOnChain.spendableBalance));

const bankOnAlice = auditTransferSenderChannel(vBank.secret, evT);
check("the bank cannot read Alice's balance: its key opens nothing of hers",
  !opens(bankOnAlice.senderBalance, bankOnAlice.senderBlinding, aliceOnChain.spendableBalance) && bankOnAlice.amount !== SENT);
const accOnBob = auditWithdraw(vAccountant.secret, evW);
check("the accountant cannot read Bob's balance",
  !opens(accOnBob.senderBalance, accOnBob.senderBlinding, bobOnChain.spendableBalance));
const out = auditTransferSenderChannel(vStranger.secret, evT);
const outR = auditTransferRecipientChannel(vStranger.secret, evT);
check('a third enrolled viewer, chosen by nobody here, reads neither amount nor balance',
  out.amount !== SENT && outR.amount !== SENT && !opens(out.senderBalance, out.senderBlinding, aliceOnChain.spendableBalance));

await Promise.all(Object.values(provers).map((p) => p.destroy()));
step(failed ? `${failed} check(s) FAILED` : `Done. Registry ${net.registry}, token ${net.token}.`);
process.exit(failed ? 1 : 0);
