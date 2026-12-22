// For a third party: ask one account holder to prove one payment, then check
// the answer against the chain. No wallet is needed.
import { generateKeys, newRequest, checkBundle, store, fmt, short, txLink } from './check-core.js';
import { h, $, act, copy } from './ui.js';

const pending = () => store.get('requests', []);
let result = null;

function draw() {
  const list = pending();
  const label = h('input', { placeholder: 'Note for yourself, for example Invoice 118 from Alice', maxlength: '80' });
  const bundle = h('textarea', { rows: '6', 'aria-label': 'Proof you were sent', placeholder: 'Paste the proof you were sent', spellcheck: 'false' });
  $('#stage').replaceChildren(
    h('section', { class: 'sheet' },
      h('h2', {}, '1. Ask'),
      h('p', {}, 'Make a request and send it to the person who says they paid or were paid. They paste it under "Prove this payment" in their Vellum wallet and send you back a proof. The request holds a one-time public key and a number, nothing secret. Only this browser can read the proof, and each request accepts one proof.'),
      h('form', { class: 'row', onsubmit: (e) => e.preventDefault() }, label, h('button', { class: 'primary', onclick: () => act('Making a request...', async () => {
        const keys = generateKeys();
        store.set('requests', [...pending(), { made: new Date().toISOString(), label: label.value.trim(), secret: keys.rR, request: newRequest(keys) }]);
        draw();
        return 'Request made. Copy it and send it to them.';
      }) }, 'Make a request')),
      list.length ? h('ul', { class: 'requests' }, list.map((r, i) => {
        const text = JSON.stringify(r.request);
        return h('li', {}, h('strong', {}, r.label || `Request ${i + 1}`), h('span', { class: 'dim' }, new Date(r.made).toLocaleString('en-GB')),
          h('code', { class: 'blob' }, text),
          h('span', { class: 'row' }, h('button', { onclick: (e) => copy(text, e.target) }, 'Copy request'),
            h('button', { class: 'link', onclick: () => { store.set('requests', pending().filter((x) => x.request.nu !== r.request.nu)); draw(); } }, 'Discard')));
      })) : h('p', { class: 'dim' }, 'No open requests.')),
    h('section', { class: 'sheet' },
      h('h2', {}, '2. Check'),
      h('p', {}, 'Paste the proof. This page finds the payment on chain itself, checks the proof against it, and only then opens the amount.'),
      bundle,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => act('Finding the payment on chain and checking the proof, usually some seconds...', async () => {
        let parsed;
        if (!bundle.value.trim()) throw new Error('Paste the proof first.');
        try { parsed = JSON.parse(bundle.value); } catch { throw new Error('The proof is not complete. Paste all of it.'); }
        if (!pending().length) throw new Error('There is no open request in this browser. A proof only answers the request it was made for.');
        result = await checkBundle(parsed, pending());
        store.set('requests', pending().filter((x) => x.request.nu !== result.request.nu));
        draw();
        $('.verdict').scrollIntoView({ block: 'center' });
        return 'The proof holds.';
      }) }, 'Check the proof'))),
    ...(result ? [verdict(result)] : []));
}

function verdict(r) {
  const e = r.event;
  return h('section', { class: 'sheet verdict' },
    h('h2', {}, 'Proven'),
    h('p', { class: 'big' }, h('span', { class: 'mono', title: r.disclosingAccount }, short(r.disclosingAccount)), r.role === 'sender' ? ' sent ' : ' received ', h('span', { class: 'num' }, `${fmt(r.amount)} XLM`)),
    h('dl', {},
      h('dt', {}, 'From'), h('dd', { class: 'mono' }, e.from),
      h('dt', {}, 'To'), h('dd', { class: 'mono' }, e.to),
      h('dt', {}, 'Ledger'), h('dd', {}, String(e.ledger)),
      h('dt', {}, 'Transaction'), h('dd', {}, h('a', { href: txLink(e.txHash), target: '_blank', rel: 'noopener' }, e.txHash)),
      r.label && [h('dt', {}, 'Your note'), h('dd', {}, r.label)]),
    h('p', { class: 'seal good' }, 'The addresses, ledger and transaction were read from the chain by this page, not taken from the proof. The amount is the one hidden in that payment. Nothing else about either account was revealed.'),
    h('details', {}, h('summary', {}, 'Steps of the check'), h('ol', {}, r.steps.map((s) => h('li', {}, s)))));
}

export function start() { draw(); }
