// The holder's page: open an account under a viewer of your choice, move funds,
// and see the same activity the way you, your viewer and everyone else see it.
import {
  net, session, resumeWallet, accountKeys, Journal, latestViewers, viewer, viewerCount, openAccount, deposit, merge,
  send, withdraw, disclose, recipient, seal, unseal, download, store, fmt, parseAmount, short, txLink, isAccount, demoWallets, publicBalance,
} from './core.js';
import { h, $, act, say, when, veil, xlm, copy, field, readFile, viewerName, walletBar } from './ui.js';

/** Viewers whose key is kept in this browser: the person can also read the account from the viewer's side. */
const myViewers = () => store.get(`viewerkeys:${net.registry}`, []).map((box) => box.id);
/** A viewer's link opens this page with their number, see the viewer desk. */
const invited = /^\d{1,9}$/.test(new URLSearchParams(location.search).get('viewer') || '') ? Number(new URLSearchParams(location.search).get('viewer')) : null;

let journal = null;
let lens = 'me';
let redrawBar = () => {};

const KIND = { open: 'Account opened', deposit: 'Deposit', merge: 'Merge', withdraw: 'Withdrawal', sent: 'Sent', received: 'Received' };
const LENS = {
  me: ['You', 'Everything, read with your own key.'],
  viewer: ['Your viewer', 'What the viewer you chose can read with their key: every amount and balance of this account, the same figures you see. They cannot move funds, and they read nothing of accounts that chose another viewer.'],
  public: ['Everyone', 'What anyone can read from the chain: your address, who you pay and when, deposits and withdrawals. Payment amounts and your balance stay hidden.'],
};

async function load() {
  journal = null;
  const stage = $('#stage');
  if (!session.address) {
    stage.replaceChildren(h('section', { class: 'sheet' }, h('h2', {}, 'Connect a wallet to begin'),
      h('p', {}, 'Press "New demo wallet" above. It makes a throwaway testnet key in this browser and funds it from the public faucet, which takes some seconds.'),
      h('ol', { class: 'steps' },
        h('li', {}, h('strong', {}, 'Choose your viewer'), ' and open the account. To see their side too, ', h('a', { href: 'viewer' }, 'make a viewing key'), ' first.'),
        h('li', {}, h('strong', {}, 'Deposit'), ' some XLM, then ', h('strong', {}, 'merge'), ' it to make it spendable.'),
        h('li', {}, h('strong', {}, 'Pay privately'), ', and switch "Read as" to see what you, your viewer and everyone else can read.'))));
    return;
  }
  stage.replaceChildren(h('section', { class: 'sheet' }, h('p', { class: 'dim' }, 'Reading the chain...')));
  let failure = null;
  const ok = await act(session.kind === 'freighter' ? 'Freighter will ask for two signatures. They make your account key and move no funds.' : 'Reading your account from the chain...', async () => {
    const keys = await accountKeys();
    journal = new Journal(session.address, keys);
    await journal.sync();
    return ' ';
  }).catch((e) => { failure = e; });
  if (ok) { say(''); draw(); } else stage.replaceChildren(h('section', { class: 'sheet' }, h('p', {}, 'The account could not be read.'), h('button', { onclick: load }, 'Try again')));
  if (failure) throw failure;
}

async function refresh(message) {
  await journal.sync();
  redrawBar();
  draw();
  return message;
}

function draw() {
  const s = journal.state;
  $('#stage').replaceChildren(...(s.registered ? [next(), balances(), actions(), activity(), backup()].filter(Boolean) : [choose()]));
}

// ----- before the account exists: choose who may see -----

function choose() {
  const list = h('div', { class: 'viewers' }, h('p', { class: 'dim' }, 'Reading the registry...'));
  let chosen = null;
  const mine = myViewers();
  const go = h('button', { class: 'primary', disabled: true, onclick: () => act('Making the proof in this browser and sending it, about 10 to 20 seconds...', async (note) => {
    const done = await openAccount(journal.keys, chosen);
    note('Account opened. Reading it back from the chain...');
    return refresh(`Account opened under viewer ${chosen}. Transaction ${short(done.hash)}.`);
  }) }, 'Open my account');
  const pick = (v) => h('label', { class: 'viewer', 'data-viewer': v.id },
    h('input', { type: 'radio', name: 'viewer', value: v.id, onchange: () => { chosen = v.id; go.disabled = false; go.textContent = `Open my account under viewer ${v.id}`; } }),
    h('span', { class: 'tag' }, `No. ${v.id}`), h('strong', { class: 'name' }, viewerName(v.name)),
    mine.includes(v.id) && h('span', { class: 'mine' }, 'your key, in this browser'),
    h('span', { class: 'dim mono' }, `enrolled by ${short(v.owner)}`));
  /** Put one viewer first in the list, once, and pick it. */
  const pickFirst = (v) => { list.querySelector(`[data-viewer="${v.id}"]`)?.remove(); list.prepend(pick(v)); list.firstChild.querySelector('input').click(); };
  const byNumber = h('input', { type: 'number', min: '0', inputmode: 'numeric', placeholder: 'Viewer number', 'aria-label': 'Viewer number' });
  const find = h('button', { onclick: () => act('Looking up that viewer...', async () => {
    const id = byNumber.value.trim() === '' ? NaN : Number(byNumber.value);
    if (Number.isNaN(id)) throw new Error('Type the number your viewer gave you.');
    if (!Number.isInteger(id) || id < 0 || id >= await viewerCount()) throw new Error('No viewer has that number.');
    const v = await viewer(id);
    pickFirst(v);
    return `Viewer ${id} is "${viewerName(v.name)}".`;
  }) }, 'Find');
  latestViewers().then(async ({ count, list: viewers }) => {
    list.replaceChildren(...(viewers.length ? viewers.map(pick) : [h('p', {}, 'Nobody has enrolled a viewing key yet. Open the viewer desk to enroll one.')]));
    if (count > viewers.length) list.append(h('p', { class: 'dim' }, `Showing the newest ${viewers.length} of ${count}. Use the number to find any other.`));
    const first = invited ?? mine.at(-1);
    if (first === undefined || first >= count) return;
    const v = await viewer(first);
    if (chosen === null) pickFirst(v); // never over a choice already made
  }).catch(() => list.replaceChildren(h('p', {}, 'The registry could not be read. Reload to try again.')));
  return h('section', { class: 'sheet' },
    h('h2', {}, 'Choose who may see this account'),
    h('p', {}, 'A Vellum account hides its balance and the amounts it sends and receives from everyone except one viewer, and you pick that viewer now: an accountant, a bank, an auditor, or a key you hold yourself. To read it from the viewer\'s side as well, first ', h('a', { href: 'viewer' }, 'make your own viewing key'), '.'),
    invited !== null && h('p', { class: 'next' }, `The link you followed asks for viewer ${invited}. Open the account only if the person you want to see it gave you that number.`),
    h('p', {}, 'Anyone can enroll under any name, so a name proves nothing. Pick a viewer by the number they gave you.'),
    h('p', { class: 'warn' }, 'This choice is permanent for this account. The protocol has no way to change it later.'),
    h('form', { class: 'row', onsubmit: (e) => e.preventDefault() }, byNumber, find),
    list,
    h('div', { class: 'row end' }, go));
}

// ----- the account -----

/** One line that says what to do now, from the state of the account. */
function next() {
  const s = journal.state;
  const mine = myViewers().includes(s.viewerId);
  const line = (...kids) => h('p', { class: 'next' }, h('strong', {}, 'Next: '), ...kids);
  if (s.receiving.v > 0n) return line('press Merge. Funds that arrive wait apart until you merge them into the balance you can spend.');
  if (!s.lines.some((l) => l.kind === 'deposit' || l.kind === 'received')) return line('deposit some XLM, for example 100.');
  if (!s.lines.some((l) => l.kind === 'sent' || l.kind === 'received')) return line('pay another Vellum account privately, then switch "Read as" in the activity list.');
  return line('switch "Read as" in the activity list, ', mine ? ['or read this account with your own key at the ', h('a', { href: 'viewer' }, 'viewer desk'), '.'] : 'or press "Prove this payment" to show one payment to one person.');
}

function balances() {
  const s = journal.state;
  const c = journal.checked;
  const who = h('span', {}, `viewer ${s.viewerId}`);
  viewer(s.viewerId).then((v) => { who.textContent = `No. ${v.id}, ${viewerName(v.name)}`; }).catch(() => {});
  return h('section', { class: 'sheet balances' },
    h('div', { class: 'figure' }, h('span', { class: 'label' }, 'Spendable, private'), h('span', { class: 'big num' }, fmt(s.spendable.v)), h('span', { class: 'unit' }, 'XLM')),
    h('div', { class: 'figure' }, h('span', { class: 'label' }, 'Incoming, waiting for a merge'), h('span', { class: 'big num' }, fmt(s.receiving.v)), h('span', { class: 'unit' }, 'XLM'),
      s.receiving.v > 0n && h('button', { class: 'primary', onclick: () => act('Merging incoming funds into the spendable balance...', async () => { await merge(); return refresh('Merged. The funds can now be sent or withdrawn.'); }) }, 'Merge')),
    h('p', { class: c.ok ? 'seal good' : 'seal bad' }, c.ok
      ? 'Checked against the chain just now: these figures are exactly what the network holds, sealed, for this account.'
      : 'These figures do not match the chain right now. Refresh, or restore a backup of this account.'),
    h('p', { class: 'dim' }, 'Seen by you and by ', who, '. ', h('button', { class: 'link', onclick: () => act('Reading the chain...', () => refresh('Up to date.')) }, 'Refresh')));
}

function actions() {
  const form = (title, about, fields, label, run) => {
    const el = h('form', { class: 'action', onsubmit: (e) => { e.preventDefault(); run(el); } }, h('h3', {}, title), h('p', { class: 'dim' }, about), fields, h('button', { class: 'primary' }, label));
    return el;
  };
  const amount = () => field('Amount in XLM', h('input', { name: 'amount', inputmode: 'decimal', required: true, autocomplete: 'off' }));
  const to = h('input', { name: 'to', placeholder: 'G...', required: true, autocomplete: 'off', spellcheck: 'false' });
  const toNote = h('p', { class: 'dim small' }, '');
  to.addEventListener('change', async () => {
    toNote.textContent = '';
    if (!isAccount(to.value.trim())) return;
    const there = await recipient(to.value.trim()).catch(() => null);
    toNote.textContent = there ? `Has an account. Their viewer, No. ${there.viewer.id}, ${viewerName(there.viewer.name)}, will see the amount they receive.` : 'This address has no Vellum account yet.';
  });
  const others = session.kind === 'demo' ? demoWallets().filter((w) => w.address !== session.address) : [];
  const help = others.length
    ? h('p', { class: 'dim hint' }, 'In this browser: ', others.slice(0, 4).map((w, i) => [i ? ', ' : '', h('button', { type: 'button', class: 'link', onclick: () => { to.value = w.address; to.dispatchEvent(new Event('change')); } }, w.name)]))
    : h('p', { class: 'dim hint' }, 'Nobody to pay yet? Press "New demo wallet" at the top, open an account for it, then switch back to this wallet.');
  return h('section', { class: 'sheet three' },
    form('Deposit', 'Move public XLM from this wallet into the account. The deposit amount is public.', amount(), 'Deposit', (f) => act('Depositing...', async () => {
      const value = parseAmount(f.amount.value);
      const held = await publicBalance(session.address);
      if (held > 0n && value >= held) throw new Error(`This wallet holds ${fmt(held)} public XLM. Deposit less than that: some must stay for fees and the account reserve.`);
      await deposit(value); f.reset();
      return refresh('Deposited. Merge it to make it spendable.');
    })),
    form('Pay privately', 'The amount is hidden on chain. Both addresses stay public.', [field('Receiving address', to), help, toNote, amount()], 'Send', (f) => act('Checking the balance against the chain...', async (note) => {
      const dest = f.to.value.trim();
      if (!isAccount(dest)) throw new Error('That is not a Stellar address.');
      const value = parseAmount(f.amount.value);
      const done = await send(journal, dest, value, note); f.reset(); toNote.textContent = '';
      return refresh(`Sent ${fmt(value)} XLM to ${short(dest)}. Transaction ${short(done.hash)}.`);
    })),
    form('Withdraw', 'Move funds back to this wallet as public XLM. The withdrawn amount is public.', amount(), 'Withdraw', (f) => act('Checking the balance against the chain...', async (note) => {
      const value = parseAmount(f.amount.value);
      await withdraw(journal, value, note); f.reset();
      return refresh(`Withdrew ${fmt(value)} XLM to this wallet.`);
    })));
}

/** One cell of the activity list as a given reader sees it. */
function seenAs(line, field) {
  const value = line[field];
  if (value === undefined) return null;
  const isPublic = field === 'amount' && (line.kind === 'deposit' || line.kind === 'withdraw');
  if (lens === 'public' && !isPublic) return veil('hidden from the public');
  return xlm(value);
}

function activity() {
  const s = journal.state;
  const tabs = h('div', { class: 'lens', role: 'group', 'aria-label': 'Read as' }, Object.entries(LENS).map(([key, [label]]) =>
    h('button', { 'aria-pressed': String(lens === key), class: lens === key ? 'on' : '', onclick: () => { lens = key; $('.activity').replaceWith(activity()); $('.lens .on').focus(); } }, label)));
  const rows = [...s.lines].reverse().map((line) => {
    const party = line.party && line.party !== session.address ? h('span', { class: 'mono dim', title: line.party }, `${line.kind === 'sent' || line.kind === 'withdraw' ? 'to' : 'from'} ${short(line.party)}`) : null;
    const prove = (line.kind === 'sent' || line.kind === 'received') && lens === 'me';
    const row = h('li', { class: `line ${line.kind}` },
      h('div', { class: 'what' }, h('strong', {}, KIND[line.kind]), party, line.kind === 'open' && h('span', { class: 'dim' }, `under viewer ${line.viewerId}`)),
      h('div', { class: 'amount' }, line.kind === 'merge' && lens === 'public' ? veil('hidden from the public') : seenAs(line, 'amount')),
      h('div', { class: 'after' }, line.balance !== undefined && [h('span', { class: 'label' }, 'balance after'), seenAs(line, 'balance')]),
      h('div', { class: 'meta' }, h('a', { href: txLink(line.tx), target: '_blank', rel: 'noopener' }, when(line)),
        prove && h('button', { class: 'link', onclick: () => proofPanel(row, line) }, 'Prove this payment')));
    return row;
  });
  return h('section', { class: `sheet activity as-${lens}` },
    h('div', { class: 'head' }, h('h2', {}, 'Activity'), h('span', { class: 'dim' }, 'Read as'), tabs),
    h('p', { class: 'caption' }, LENS[lens][1]),
    rows.length ? h('ul', { class: 'lines' }, rows) : h('p', { class: 'dim' }, 'Nothing yet. Deposit some XLM to start.'));
}

function proofPanel(row, line) {
  if (row.querySelector('.proof')) return row.querySelector('.proof').remove();
  const request = h('textarea', { rows: '4', placeholder: 'Paste the request you were given', 'aria-label': 'Request you were given', spellcheck: 'false' });
  const out = h('textarea', { rows: '5', readonly: true, hidden: true, 'aria-label': 'The proof to send back', spellcheck: 'false' });
  const copyOut = h('button', { hidden: true, onclick: (e) => copy(out.value, e.target) }, 'Copy the proof');
  row.append(h('div', { class: 'proof' },
    h('p', {}, `Show one person that you ${line.kind === 'sent' ? 'sent' : 'received'} exactly this amount, and nothing else about your account. They make a request at `, h('a', { href: 'check', target: '_blank' }, 'Check a payment'), ', you paste it here, and you hand back the proof. Only they can read it.'),
    request,
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => act('Making a zero-knowledge proof for this one payment, usually some seconds...', async () => {
      let parsed;
      if (!request.value.trim()) throw new Error('Paste the request first. The person who wants the proof makes it at Check a payment.');
      try { parsed = JSON.parse(request.value); } catch { throw new Error('The request is not complete. Paste all of it.'); }
      if (!parsed?.pR?.x || !parsed?.nu) throw new Error('That does not look like a Vellum request.');
      const bundle = await disclose(journal, line, { pR: parsed.pR, nu: parsed.nu });
      out.value = JSON.stringify(bundle); out.hidden = false; copyOut.hidden = false;
      return 'Proof ready. Copy it and send it to the person who asked.';
    }) }, 'Make the proof'), copyOut),
    out));
}

function backup() {
  const pass = h('input', { type: 'password', placeholder: 'Passphrase, 8 characters or more', autocomplete: 'new-password' });
  const file = h('input', { type: 'file', 'aria-label': 'Backup file', accept: '.json,application/json' });
  const restorePass = h('input', { type: 'password', placeholder: 'Passphrase of the backup', autocomplete: 'off' });
  return h('section', { class: 'sheet' },
    h('h2', {}, 'Backup'),
    h('p', {}, 'Your account key is made from your wallet, so it is never stored and cannot be lost while you have the wallet. The record of your balance is different: the network keeps only about seven days of history, so after that this browser holds the only copy of the numbers needed to spend. Keep an encrypted backup.'),
    h('div', { class: 'row' }, pass, h('button', { onclick: () => act('Encrypting...', async () => {
      const box = await seal({ address: session.address, token: net.token, state: journal.state }, pass.value, { kind: 'account-backup', address: session.address, token: net.token, made: new Date().toISOString() });
      download(`vellum-backup-${session.address.slice(0, 6)}.json`, JSON.stringify(box, null, 2)); pass.value = '';
      return 'Backup downloaded. It opens only with the passphrase.';
    }) }, 'Download encrypted backup')),
    h('div', { class: 'row' }, file, restorePass, h('button', { onclick: () => act('Opening the backup...', async () => {
      const inner = await unseal(await readFile(file), restorePass.value);
      if (inner.address !== session.address || inner.token !== net.token) throw new Error('This backup belongs to another account.');
      store.set(journal.key, inner.state); journal.state = inner.state; restorePass.value = '';
      return refresh('Backup restored and checked against the chain.');
    }) }, 'Restore')));
}

export function start() {
  resumeWallet();
  redrawBar = walletBar(load);
  load();
}
