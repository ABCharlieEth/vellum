import './shim.js';
import { boot, net } from './core.js';
import { say } from './ui.js';
import { start as wallet } from './wallet.js';
import { start as viewer } from './viewer.js';
import { start as check } from './check.js';

const pages = { wallet, viewer, check, home() {} };

/**
 * The prover needs shared memory, which a browser only grants to a page sent with two
 * isolation headers. Our own server sends them. A plain static host (GitHub Pages) cannot,
 * so there a small service worker adds them and the page reloads once to pick them up.
 */
async function isolate() {
  if (crossOriginIsolated || !('serviceWorker' in navigator) || !isSecureContext) return false;
  if (sessionStorage.getItem('vellum:isolating')) return false; // tried already in this tab, do not loop
  sessionStorage.setItem('vellum:isolating', '1');
  await navigator.serviceWorker.register(new URL('../sw.js', import.meta.url));
  const ready = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 8000))]);
  if (!ready) return false; // the worker never came up, start without it
  location.reload();
  return true;
}

try {
  if (!(await isolate().catch(() => false))) {
    await boot();
    for (const el of document.querySelectorAll('[data-net]')) el.textContent = net[el.dataset.net];
    if (crossOriginIsolated) sessionStorage.removeItem('vellum:isolating');
    else say('This browser did not switch on shared memory for this page, so proofs will be slow or fail. Use a current Chrome, Edge, Firefox or Safari, and reload once.', 'bad');
    pages[document.body.dataset.page]?.();
    document.body.dataset.ready = '1';
  }
} catch (e) {
  console.error(e);
  say('The page could not start: the network settings did not load. Reload to try again.', 'bad');
}
