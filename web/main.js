import './shim.js';
import { boot, net } from './core.js';
import { say } from './ui.js';
import { start as wallet } from './wallet.js';
import { start as viewer } from './viewer.js';
import { start as check } from './check.js';

const pages = { wallet, viewer, check, home() {} };
try {
  await boot();
  for (const el of document.querySelectorAll('[data-net]')) el.textContent = net[el.dataset.net];
  if (!crossOriginIsolated) say('This browser did not switch on shared memory for this page, so proofs will be slow or fail. Use a current Chrome, Edge, Firefox or Safari, over https or on localhost.', 'bad');
  pages[document.body.dataset.page]?.();
} catch (e) {
  console.error(e);
  say('The page could not start: the network settings did not load. Reload to try again.', 'bad');
}
