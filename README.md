# Vellum

A confidential account on Stellar where the holder chooses who can see.

Vellum hides an account's balance and the amounts it sends and receives. One viewer, picked by the account
holder when the account opens, can read them: an accountant, a bank, an auditor, or a key the holder keeps.
Everyone else sees that a payment happened, not how much. A holder can also prove one single payment to any
third party with a zero-knowledge proof, without showing anything else.

Built for Stellar Hacks: Full Orbit. Runs on Stellar testnet, with test funds only. The library underneath is a
developer preview and its on-chain verifier accepts proofs that are not zero-knowledge today, so do not treat
Vellum as private yet: see [Limits](#limits-and-what-is-not-done).

```
git clone https://github.com/ABCharlieEth/vellum && cd vellum && npm install && npm start
```

Then open http://127.0.0.1:8950 and follow "Try it, playing both sides" on the first page. No keys, no accounts,
no wallet extension and no settings are needed.

## Who it is for

- People and small businesses who want payments that do not publish their balance and turnover, and who still
  need one party (bookkeeper, bank, tax adviser) to see the real numbers.
- Accountants, banks and auditors who are asked to read a client's account and must not be able to read
  anybody else's, or to move funds.
- Anyone who is told "I paid you" or "I was paid" and wants proof of that one payment.

## What is new

Confidential tokens on Stellar (the OpenZeppelin library) come with an auditor: a key that can read accounts.
The existing [confidential token demo](https://github.com/brozorec/stellar-confidential-token-demo) has one
auditor for everybody, set with the deployment, and publishes that auditor's secret in its source
(`auditorSecretHex` in `packages/app/lib/deployment.ts`) so that anyone can try the role.

Vellum turns that around:

- **An open viewer registry** (`contracts/registry`, written for this project). Anyone enrolls a viewing key
  and gets a number. Keys can never be changed and there is no admin. The token reads keys from it.
- **The holder picks the viewer** when the account opens. Every payment is then encrypted on chain to the two
  viewers the two parties chose. A viewer reads the accounts that chose it and nothing else.
- **A link for holders**: a viewer sends `wallet?viewer=12`, and the wallet opens with that viewer picked. The
  holder still confirms it, and is told that names in the open registry prove nothing.
- **A viewer desk**: the viewing key is made in the browser, stored only under a passphrase, and exported as an
  encrypted key file. The desk lists the accounts that chose the viewer and builds a statement for each, and
  every balance it shows is checked against the commitment the chain holds.
- **"Read as" in the wallet**: the holder switches the same activity list between what they see, what their
  viewer sees and what the public sees.
- **Proof of one payment**: sender or receiver answers a third party's request with a zero-knowledge proof. The
  third party checks it in the browser against the chain and learns that one amount, nothing more.
- **Encrypted backup** of the numbers needed to spend, because the network keeps only about seven days of
  history.
- **No stored account key**: the confidential key is derived from a wallet signature each time.

The confidential token contract, its circuits, the client library and the single payment proofs come from the
projects named under [Credits](#credits). The registry, the app and its checks are ours.

## How to run

Needs Node 20 or newer, a current browser and an internet connection. No keys, no accounts and no environment
settings.

```
npm install
npm start
```

Then open http://127.0.0.1:8950. `npm start` builds the browser app first, then serves it. Set `PORT` to use
another port. The server only hands out static files: every key, proof and decryption happens in the browser,
and the browser talks to the Stellar RPC directly.

A walk through, with no wallet extension needed:

1. **Viewer desk**: press "New demo wallet" (it becomes "Alice"), type a name and a passphrase, press "Make a
   viewing key and enroll it". You get a viewer number.
2. **Wallet**: the same demo wallet is still in use and your own viewer number is already picked. Press "Open my
   account under viewer ...": the proof is made in the page. Type 100 under Deposit, press "Deposit", then
   "Merge".
3. Switch "Read as" between You, Your viewer and Everyone.
4. Press "New demo wallet" again (it becomes "Bob") and open its account too. Pick Alice under "Switch demo
   wallet", press "Bob" under the receiving address, type an amount and press "Send". Now "Everyone" shows a
   hatched bar where you read the amount.
5. **Viewer desk**: unlock your key with the passphrase and press "Read statement" next to an account. These are
   the same figures, read with the viewer's key only and checked against the chain.
6. **Check a payment**: press "Make a request" and copy it. In the wallet press "Prove this payment" on the
   payment, paste the request, press "Make the proof" and copy it. Paste it back at "Check a payment" and press
   "Check the proof".

### As a static site

The app is only static files, so any static host can serve it. `npm run build` fills `public/`, and
`.github/workflows/pages.yml` publishes that folder to GitHub Pages on every push to `main` (set Pages
"Source" to "GitHub Actions" in the repository settings once). All links are relative, so it works under a
sub-path. The planned public address is `https://abcharlieeth.github.io/vellum/`; it is not live yet, so run it
locally. GitHub Pages cannot send the two headers the prover needs for shared memory, so on such a host a
small service worker (`public/sw.js`) adds them and the page reloads once on the first visit.

### The same story as tests

```
npm run demo    # command line, 8 checks, real proofs, about a minute
npm start       # in one terminal
npm run walk    # in another: headless Chrome through all pages, 17 checks (needs google-chrome)
npm run freighter   # with the app running: the wallet's Freighter path against a stand-in, 30 checks
cargo test      # the registry contract, 4 tests (needs Rust and the wasm32v1-none target)
```

`demo`, `walk` and `freighter` use fresh faucet accounts on testnet each time. If the app runs on another port,
tell `walk` and `freighter` with `VELLUM_URL=http://127.0.0.1:PORT`.

## On testnet

| What | Address |
| --- | --- |
| Viewer registry (ours) | [`CAW2L5PKRVBKKFLIXKUVIRMMDLDKNUEED4D4D45SLNBYQTI4HP5ADPQ3`](https://stellar.expert/explorer/testnet/contract/CAW2L5PKRVBKKFLIXKUVIRMMDLDKNUEED4D4D45SLNBYQTI4HP5ADPQ3) |
| Confidential token (ours, on the OpenZeppelin library, wraps XLM) | [`CARXO7WVNJYDEX2DMUBLJHLHDSMOOTXNR6GDP3HL7BO3WQ667QB7QKMH`](https://stellar.expert/explorer/testnet/contract/CARXO7WVNJYDEX2DMUBLJHLHDSMOOTXNR6GDP3HL7BO3WQ667QB7QKMH) |
| Proof verifier (shared developer preview deployment, not ours) | [`CCKP6V2F4JAGQKWI6MR6VMD5Q724ZQR54XIF4PVDRQAYMQQ2F34TB2EF`](https://stellar.expert/explorer/testnet/contract/CCKP6V2F4JAGQKWI6MR6VMD5Q724ZQR54XIF4PVDRQAYMQQ2F34TB2EF) |
| XLM token contract | [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |

They are also in `deployments.json`, which the app reads.

## Who sees what

| | Everyone | Your viewer | Another viewer | Someone you prove one payment to |
| --- | --- | --- | --- | --- |
| That your address has an account, and who you pay | yes | yes | yes | yes |
| Deposits and withdrawals | yes | yes | yes | yes |
| The amount of each private payment | no | yes | no | that one payment |
| Your balance | no | yes | no | no |
| Moving your funds | no | no | no | no |

When you pay someone, their viewer learns the amount they received and nothing about your balance.

## Limits and what is not done

Said plainly, because a privacy tool that overstates itself is worse than none.

- **Testnet only**, test funds only.
- **The underlying library is a developer preview.** Its on-chain verifier accepts the UltraHonk proof flavour
  that is not zero-knowledge today, so the maintainers do not promise privacy yet. Vellum inherits that. The
  single payment proofs on the check page are the zero-knowledge flavour; they are checked in the browser, not
  on chain.
- **Addresses are public.** So are deposits, withdrawals, and the fact and time of every payment. Only payment
  amounts and balances are hidden.
- **A viewer cannot be changed** after the account opens. The protocol has no call for it.
- **Seven days of history.** The RPC keeps about seven days of events and no indexer is set up. The wallet
  keeps its own record in the browser and offers an encrypted backup; without either, a balance older than
  that cannot be spent from a new device. The viewer desk reads the last seven days only and says so when an
  account is older.
- **Freighter is tested against a stand-in, not against the real extension.** `npm run freighter` runs the
  wallet page's Freighter path on testnet (connect, open an account, deposit, merge, a private payment, reload
  and the same key again; and wallet locked, wrong network, a rejected signature, an unfunded account) with a
  stand-in that answers the message protocol of `@stellar/freighter-api` 6.0.2 as that library's source reads
  it, and signs with throwaway testnet keys. That covers our side of the API contract. It has not been run
  with the Freighter extension itself. The stand-in assumes what the library does not state: that
  `signMessage` signs by SEP-53 and returns the signature as base64, and how the extension answers when it
  is locked or on another network. The other two runs use the built-in demo wallet, a throwaway testnet key
  kept in the browser's local storage.
- **Demo wallet keys are stored unencrypted** in the browser. They are for testnet only.
- **XLM only.** The token wraps one asset.
- **No delegated spending, no clawback, no recovery.** The library has them; Vellum does not use them.
- **The shared verifier is not ours.** If its deployment on testnet goes away, a new one must be deployed and
  the token redeployed against it.
- Testnet is reset from time to time. After a reset the contracts must be deployed again.

## How it is built

- `contracts/registry`: the open viewer registry, original to this project. Soroban, Rust, 4 tests.
- `contracts/token`: the OpenZeppelin confidential token, bound to XLM, the verifier and the registry.
- `web/`: the browser app, plain JavaScript modules, no framework. `core.js` holds the wallet, the proofs, the
  holder's record, the viewer's statement and the passphrase box. Bundled by esbuild into `public/app`.
- `server/main.mjs`: static files, plus the two headers that switch on shared memory for the prover.
- `public/sw.js`: adds the same two headers on hosts that cannot send them.
- `scripts/demo.mjs` and `scripts/walk.mjs`: the two end to end runs. `scripts/freighter.mjs`: the Freighter
  path with a stand-in for the extension.

Proofs are made in the browser with Noir circuits and the Barretenberg prover (about two to four seconds
each). Viewing keys and backups are encrypted with PBKDF2 (SHA-256, 600,000 rounds) and AES-256-GCM through
the browser's own crypto.

## Credits

- [OpenZeppelin Stellar Contracts](https://github.com/OpenZeppelin/stellar-contracts), `stellar-confidential`
  (MIT): the confidential token and its circuits.
- [stellar-confidential-token-sdk](https://github.com/brozorec/stellar-confidential-token-sdk) by Boyan Barakov
  (MIT): the client library, the compiled circuits and verification keys.
- Noir and Barretenberg by Aztec for proving.

## Licence

MIT, see `LICENSE`.
