// The viewer desk: make and keep a viewing key, see which accounts chose it,
// and read a checked statement for each. Reading needs no wallet at all.
import {
  net, session, resumeWallet, enrollViewer, ownsViewerKey, viewer, allEvents, accountsOf, statement,
  seal, unseal, download, store, fmt, short, txLink,
} from './core.js';
import { h, $, act, when, xlm, copy, field, readFile, viewerName, walletBar } from './ui.js';

const open = new Map(); // viewer number to secret, for this page only
let redrawBar = () => {};
let reading = null; // { id, events, accounts, statement }
const KIND = { open: 'Account opened', deposit: 'Deposit', merge: 'Merge', withdraw: 'Withdrawal', sent: 'Sent', received: 'Received' };

const keys = () => store.get(`viewerkeys:${net.registry}`, []);
const saveKeys = (list) => store.set(`viewerkeys:${net.registry}`, list);

function draw() {
  $('#stage').replaceChildren(make(), held(), ...(reading ? [desk()] : []));
}

function make() {
  const name = h('input', { placeholder: 'Northside Accounting', maxlength: '48', required: true, autocomplete: 'off' });
  const pass = h('input', { type: 'password', placeholder: '8 characters or more', minlength: '8', autocomplete: 'new-password', required: true });
  return h('section', { class: 'sheet' },
    h('h2', {}, 'Become a viewer'),
    h('p', {}, 'A viewer holds a viewing key. The public half goes into the open registry under a number. Account holders pick that number when they open an account, and from then on you can read the amounts and balances of those accounts, and of no others. You can never move their funds.'),
    session.address
      ? h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); act('Making the key and enrolling its public half, about 10 seconds, longer when others enroll in the same moment...', async () => {
        if (pass.value.length < 8) throw new Error('Use a passphrase of at least 8 characters.');
        const label = name.value.trim();
        if (!label || new TextEncoder().encode(label).length > 48) throw new Error('Use a shorter name: the registry holds 48 bytes, and letters outside English take two or three each.');
        const made = await enrollViewer(label);
        const box = await seal({ id: made.id, secret: made.secret }, pass.value, { kind: 'viewer-key', id: made.id, name: label, registry: net.registry });
        saveKeys([...keys(), box]);
        open.set(made.id, made.secret);
        e.target.reset();
        redrawBar();
        await read(made.id);
        return `You are viewer ${made.id}. Download the key file, then give your number or link to the people you will read for.`;
      }); } }, field('Name holders will see', name), field('Passphrase that locks the key', pass), h('button', { class: 'primary' }, 'Make a viewing key and enroll it'))
      : h('p', { class: 'dim' }, 'Connect a wallet above to enroll a new key. Enrolling is one transaction, with a network fee of over 200 test XLM today; a demo wallet starts with 10,000. Reading with a key you already hold needs no wallet.'));
}

function held() {
  const file = h('input', { type: 'file', 'aria-label': 'Viewer key file', accept: '.json,application/json' });
  const rows = keys().map((box) => {
    const pass = h('input', { type: 'password', placeholder: 'Passphrase', 'aria-label': `Passphrase of key ${box.id}`, autocomplete: 'off' });
    const unlocked = open.has(box.id);
    return h('li', { class: 'key' },
      h('span', { class: 'tag' }, `No. ${box.id}`), h('strong', { class: 'name' }, viewerName(box.name)),
      unlocked
        ? h('span', { class: 'row' }, h('span', { class: 'seal good' }, 'Unlocked'), h('button', { onclick: () => act('Reading the chain...', async () => { await read(box.id); return ' '; }) }, 'Open the desk'),
          h('button', { class: 'link', onclick: () => { open.delete(box.id); if (reading?.id === box.id) reading = null; draw(); } }, 'Lock'))
        : h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); act('Unlocking...', async () => {
          const inner = await unseal(box, pass.value);
          if (!(await ownsViewerKey(inner.id, inner.secret))) throw new Error('This key does not match the one enrolled under that number.');
          open.set(inner.id, inner.secret);
          await read(inner.id);
          return `Viewer ${inner.id} unlocked.`;
        }); } }, pass, h('button', { class: 'primary' }, 'Unlock')),
      h('button', { class: 'link', onclick: () => download(`vellum-viewer-${box.id}.json`, JSON.stringify(box, null, 2)) }, 'Download key file'),
      h('button', { class: 'link', onclick: () => { if (confirm(`Remove key ${box.id} from this browser? Without a downloaded key file it is gone for good.`)) { saveKeys(keys().filter((k) => k.id !== box.id)); open.delete(box.id); if (reading?.id === box.id) reading = null; draw(); } } }, 'Remove'));
  });
  return h('section', { class: 'sheet' },
    h('h2', {}, 'Keys in this browser'),
    h('p', {}, 'A key is stored here only in encrypted form and is unlocked in memory for as long as this page is open. The key file is the same encrypted form. Lose both the file and this browser and the key is gone: nobody can make it again.'),
    rows.length ? h('ul', { class: 'keys' }, rows) : h('p', { class: 'dim' }, 'No keys yet.'),
    h('div', { class: 'row' }, file, h('button', { onclick: () => act('Adding the key file...', async () => {
      const box = await readFile(file);
      if (box?.vellum !== 1 || box.kind !== 'viewer-key') throw new Error('That is not a Vellum viewer key file.');
      if (box.registry !== net.registry) throw new Error('That key belongs to another registry.');
      saveKeys([...keys().filter((k) => k.id !== box.id), box]); draw();
      return `Key ${box.id} added. Unlock it with its passphrase.`;
    }) }, 'Add a key file')));
}

async function read(id, address = null) {
  const events = await allEvents();
  const accounts = accountsOf(events, id);
  reading = { id, name: viewerName((await viewer(id)).name), events, accounts, statement: address ? await statement(events, address, open.get(id)) : null };
  draw();
}

/** The wallet page with this viewer already picked. The holder still has to confirm it there. */
const inviteLink = (id) => new URL(`wallet?viewer=${id}`, document.baseURI).href;

function desk() {
  const r = reading;
  const list = r.accounts.length
    ? h('ul', { class: 'accounts' }, r.accounts.map((a) => h('li', {},
      h('span', { class: 'mono', title: a.address }, short(a.address)), h('span', { class: 'dim' }, `chose you on ${when(a)}`),
      h('button', { class: r.statement?.address === a.address ? 'on' : '', onclick: () => act('Decrypting and checking against the chain...', async () => { await read(r.id, a.address); return ' '; }) }, 'Read statement'))))
    : h('p', {}, `No account has chosen viewer ${r.id} yet. Send your link to someone you will read for, or try it yourself: `, h('a', { href: inviteLink(r.id) }, `open an account under viewer ${r.id}`), '.');
  return h('section', { class: 'sheet desk' },
    h('div', { class: 'head' }, h('h2', {}, `Desk of viewer ${r.id}, ${r.name}`), h('button', { class: 'link', onclick: (e) => copy(inviteLink(r.id), e.target) }, 'Copy link for holders'),
      h('button', { class: 'link', onclick: () => act('Reading the chain...', async () => { await read(r.id, r.statement?.address); return 'Up to date.'; }) }, 'Refresh')),
    h('p', { class: 'dim' }, 'Accounts that named this viewer when they opened. The list is read from the network, which keeps about seven days of history.'),
    list,
    r.statement && sheet(r.statement));
}

function sheet(st) {
  const rows = st.lines.map((l) => h('tr', {},
    h('td', {}, h('a', { href: txLink(l.tx), target: '_blank', rel: 'noopener' }, when(l))),
    h('td', {}, KIND[l.kind]),
    h('td', { class: 'mono' }, l.party ? short(l.party) : ''),
    h('td', { class: 'r', 'data-label': 'Amount' }, l.amount !== undefined ? xlm(l.amount) : ''),
    h('td', { class: 'r', 'data-label': 'Spendable after' }, l.balance !== undefined ? xlm(l.balance) : '')));
  const plain = st.lines.map((l) => ({ time: l.at || '', ledger: l.ledger, transaction: l.tx, kind: KIND[l.kind], counterparty: l.party || '', amount_xlm: l.amount != null ? fmt(l.amount).replace(/,/g, '') : '', spendable_after_xlm: l.balance != null ? fmt(l.balance).replace(/,/g, '') : '' }));
  const head = { account: st.address, viewer: reading.id, token: net.token, made: new Date().toISOString(), spendable_xlm: st.spendable != null ? fmt(st.spendable).replace(/,/g, '') : null, incoming_xlm: st.receiving != null ? fmt(st.receiving).replace(/,/g, '') : null, spendable_checked_against_chain: st.spendableOk, incoming_checked_against_chain: st.receivingOk };
  const csv = [Object.keys(plain[0] || { time: '' }).join(','), ...plain.map((p) => Object.values(p).map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))].join('\n');
  const ok = st.spendableOk && st.receivingOk;
  return h('div', { class: 'statement' },
    h('h3', {}, 'Statement for ', h('span', { class: 'mono' }, short(st.address)), ' ', h('button', { class: 'link', onclick: (e) => copy(st.address, e.target) }, 'Copy address')),
    h('div', { class: 'balances' },
      h('div', { class: 'figure' }, h('span', { class: 'label' }, 'Spendable now'), h('span', { class: 'big' }, xlm(st.spendable))),
      h('div', { class: 'figure' }, h('span', { class: 'label' }, 'Incoming, not merged'), h('span', { class: 'big' }, xlm(st.receiving)))),
    h('p', { class: ok ? 'seal good' : 'seal bad' }, ok
      ? 'Checked against the chain just now: both balances are exactly what the network holds, sealed, for this account.'
      : !st.complete
        ? 'This account opened more than about seven days ago, before the history the network still keeps, so the balance cannot be rebuilt from here alone.'
        : 'Not confirmed: the figures read with this key do not match what the network holds for this account. Refresh, and do not rely on them until they check.'),
    h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, ['When', 'What', 'Counterparty', 'Amount', 'Spendable after'].map((t, i) => h('th', { class: i > 2 ? 'r' : '' }, t)))), h('tbody', {}, rows))),
    h('div', { class: 'row' },
      h('button', { onclick: () => download(`vellum-statement-${st.address.slice(0, 6)}.csv`, csv, 'text/csv') }, 'Download CSV'),
      h('button', { onclick: () => download(`vellum-statement-${st.address.slice(0, 6)}.json`, JSON.stringify({ ...head, lines: plain }, null, 2)) }, 'Download JSON')));
}

export function start() {
  resumeWallet();
  redrawBar = walletBar(draw);
  draw();
}
