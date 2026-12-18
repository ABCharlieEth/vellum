// Small page helpers shared by the three pages.
import { session, demoWallets, newDemoWallet, useDemo, useFreighter, forgetWallet, publicBalance, explain, fmt, short } from './core.js';

/** Build an element: h('button', { class: 'primary', onclick }, 'Send'). */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

export const $ = (selector) => document.querySelector(selector);

/** The one status line of the page. kind: '', 'work', 'good' or 'bad'. */
export function say(text, kind = '') {
  const el = $('#status');
  el.textContent = String(text).trim();
  el.className = `status ${kind}`;
  el.hidden = !el.textContent;
}

let working = false;
/** Run one action at a time, with the page's buttons locked and failures put into words. */
export async function act(label, fn) {
  // An action started from inside another one runs as part of it: same lock, and its failure is the outer one's.
  if (working) return (await fn((text) => say(text, 'work'))) ?? true;
  working = true;
  document.body.classList.add('working');
  say(label, 'work');
  try {
    const done = await fn((text) => say(text, 'work'));
    say(typeof done === 'string' ? done : 'Done.', 'good');
    return done ?? true;
  } catch (e) {
    console.error(e);
    say(explain(e), 'bad');
    return undefined;
  } finally {
    working = false;
    document.body.classList.remove('working');
  }
}

export function when(line) {
  if (!line.at) return `ledger ${line.ledger}`;
  const d = new Date(line.at);
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

export const veil = (label = 'hidden') => h('span', { class: 'veil', title: label, 'aria-label': label });
export const xlm = (v) => (v === null || v === undefined ? veil('not readable') : h('span', { class: 'num' }, `${fmt(v)} XLM`));

export async function copy(text, button) {
  await navigator.clipboard.writeText(text);
  const was = button.textContent;
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = was; }, 1400);
}

export function readFile(input) {
  return new Promise((resolve, reject) => {
    const file = input.files?.[0];
    if (!file) return reject(new Error('Choose a file first.'));
    const reader = new FileReader();
    reader.onload = () => { try { resolve(JSON.parse(reader.result)); } catch { reject(new Error('That file could not be read.')); } };
    reader.onerror = () => reject(new Error('That file could not be read.'));
    reader.readAsText(file);
  });
}

/** The wallet strip at the top of a page. `changed` runs after every connect, switch or disconnect. */
export function walletBar(changed) {
  const root = $('#wallet');
  const draw = async () => {
    const list = demoWallets();
    const picker = list.length
      ? h('select', { 'aria-label': 'Demo wallet', onchange: (e) => { if (e.target.value) { useDemo(e.target.value); draw(); changed(); } } },
        h('option', { value: '' }, session.kind === 'demo' ? 'Switch demo wallet' : 'Use a demo wallet'),
        list.map((w) => h('option', { value: w.address }, `${w.name}, ${short(w.address)}`)))
      : null;
    const make = h('button', { onclick: () => act('Making a testnet wallet and asking the faucet for funds...', async () => { await newDemoWallet(); draw(); await changed(); return 'Demo wallet ready, funded with testnet XLM.'; }) }, 'New demo wallet');
    const freighter = h('button', { onclick: () => act('Waiting for Freighter...', async () => { await useFreighter(); draw(); await changed(); return 'Freighter connected.'; }) }, 'Connect Freighter');
    if (!session.address) {
      root.replaceChildren(h('div', { class: 'who' }, h('strong', {}, 'No wallet connected'), h('span', { class: 'dim' }, 'Testnet only. A demo wallet is a throwaway key kept in this browser.')),
        h('div', { class: 'row' }, make, picker, freighter));
      return;
    }
    const balance = h('span', { class: 'num dim' }, '');
    root.replaceChildren(
      h('div', { class: 'who' }, h('strong', {}, session.name), h('span', { class: 'mono', title: session.address }, short(session.address)),
        h('button', { class: 'link', onclick: (e) => copy(session.address, e.target) }, 'Copy address'), balance),
      h('div', { class: 'row' }, picker, make, session.kind !== 'freighter' && freighter, h('button', { class: 'link', onclick: () => { forgetWallet(); draw(); changed(); } }, 'Disconnect')));
    publicBalance(session.address).then((v) => { balance.textContent = `${fmt(v)} XLM public`; });
  };
  draw();
  return draw;
}
