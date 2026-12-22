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
  if (props?.placeholder && !props['aria-label']) el.setAttribute('aria-label', props.placeholder);
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

export const $ = (selector) => document.querySelector(selector);

/** A field with its name written above it. */
export const field = (name, input) => h('label', { class: 'field' }, h('span', {}, name), input);

/**
 * A viewer's name, safe to show. Anyone can write any name into the open registry, so characters
 * that hide, reorder or pile up text are dropped. h() already puts it on the page as text, never as markup.
 */
export function viewerName(name) {
  const plain = String(name ?? '').normalize('NFC')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}\uFFFD]/gu, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim();
  return plain || '(no readable name)';
}

let clock = null;
/** The one status line of the page. kind: '', 'work', 'good' or 'bad'. Work shows the seconds it has taken. */
export function say(text, kind = '') {
  const el = $('#status');
  el.textContent = String(text).trim();
  el.className = `status ${kind}`;
  el.hidden = !el.textContent;
  if (kind !== 'work') { clearInterval(clock); clock = null; return; }
  const secs = h('span', { class: 'secs', 'aria-hidden': 'true' });
  el.append(secs);
  clearInterval(clock);
  const tick = () => { const s = Math.round((Date.now() - began) / 1000); secs.textContent = s > 1 ? ` ${s} s` : ''; };
  tick();
  clock = setInterval(tick, 1000);
}

/** explain() covers the known failures. What is left of a raw network answer goes behind one plain sentence. */
function inWords(error) {
  const text = explain(error);
  if (/error #10\)/.test(text)) return 'The wallet does not hold enough public XLM for this.'; // the XLM token contract's own code
  const refused = text.match(/rejected the operation \(error #(\d+)\)/);
  if (refused) return `The contract refused this step, so nothing changed. Refresh and try again. If it happens again, the code is ${refused[1]}.`;
  if (/preflight queue full/.test(text)) return 'The public testnet node is busy, so this step was not sent. Wait a moment and try again.';
  if (/too many requests|\b(429|502|503|504)\b/i.test(text)) return 'The public testnet node is busy and did not answer. Wait a moment, refresh, and then try again.';
  if (/failed on-chain/.test(text)) return 'The network took the transaction but it failed, so nothing changed apart from its fee. Refresh and try again.';
  if (!/HostError|Error\((Contract|WasmVm|Auth|Value|Budget|Storage|Context)|Diagnostic|scv[A-Z]|^\s*[[{]|\n/.test(text)) return text;
  const code = text.match(/Error\(\w+, #?\w+\)/)?.[0];
  return `The network refused this step. Refresh and try again${code ? `. If it happens again, the code is ${code}` : ''}.`;
}

let working = false;
let began = 0;
// While one action runs, a second press or Enter must not start another: greyed buttons still take the keyboard.
for (const kind of ['submit', 'click']) {
  document.addEventListener(kind, (e) => {
    if (!working || (kind === 'click' && !e.target.closest?.('button'))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
}
/** Run one action at a time, with the page's buttons locked and failures put into words. */
export async function act(label, fn) {
  // An action started from inside another one runs as part of it: same lock, and its failure is the outer one's.
  if (working) return (await fn((text) => say(text, 'work'))) ?? true;
  working = true;
  began = Date.now();
  document.body.classList.add('working');
  say(label, 'work');
  try {
    const done = await fn((text) => say(text, 'work'));
    say(typeof done === 'string' ? done : 'Done.', 'good');
    return done ?? true;
  } catch (e) {
    console.error(e);
    say(inWords(e), 'bad');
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

export const veil = (label = 'hidden') => h('span', { class: 'veil', role: 'img', title: label, 'aria-label': label });
export const xlm = (v) => (v === null || v === undefined ? veil('not readable') : h('span', { class: 'num' }, `${fmt(v)} XLM`));

export async function copy(text, button) {
  const was = button.dataset.label ||= button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    // The browser may refuse the clipboard: copy the older way, through a field that is gone again at once.
    const area = h('textarea', { value: text, readonly: true });
    document.body.append(area);
    area.select();
    button.textContent = document.execCommand('copy') ? 'Copied' : 'Copy was blocked';
    area.remove();
  }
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
    const make = h('button', { class: session.address ? '' : 'primary', onclick: () => act('Making a testnet wallet and asking the faucet for funds...', async () => { await newDemoWallet(); draw(); await changed(); return 'Demo wallet ready, funded with testnet XLM.'; }) }, 'New demo wallet');
    const freighter = h('button', { onclick: () => act('Waiting for Freighter...', async () => { await useFreighter(); draw(); await changed(); return 'Freighter connected.'; }) }, 'Connect Freighter');
    if (!session.address) {
      root.replaceChildren(h('div', { class: 'who' }, h('strong', {}, 'No wallet connected'), h('span', { class: 'dim' }, 'No extension needed: a demo wallet is a throwaway testnet key kept in this browser.')),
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
