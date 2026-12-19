// Browser walk on testnet: drives headless Chrome (google-chrome on the PATH) through the
// whole story with real proofs made in the page. Start the app first (npm start), then:
//
//   npm run walk
//
// Five separate browser profiles: two viewers, Alice, Bob, and a third party who checks one payment.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.VELLUM_URL || 'http://127.0.0.1:8950';
const SHOTS = process.env.VELLUM_SHOTS || join(tmpdir(), 'vellum-shots');
mkdirSync(SHOTS, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'vellum-walk-'));
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--window-size=1280,900'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let seq = 0;
let buf = '';
const waiting = new Map();
const logs = [];
chrome.stdio[4].on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\0')) >= 0) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id && waiting.has(m.id)) { const [res, rej] = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); }
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push('console.error: ' + m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 400));
    else if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  }
});
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; waiting.set(id, [res, rej]); chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0'); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const q = (s) => JSON.stringify(s);

async function page(path, width = 1280) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
  const p = {
    go: async (u) => { await send('Page.navigate', { url: BASE + u }, sessionId); await sleep(1500); await p.until('page start', `document.body?.dataset.ready === '1'`, 60); },
    run: async (expr) => {
      const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    shot: async (name) => {
      const clip = await p.run('return {x:0,y:0,width:document.documentElement.scrollWidth,height:Math.min(document.documentElement.scrollHeight,3200),scale:1}');
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip }, sessionId);
      writeFileSync(join(SHOTS, name + '.png'), Buffer.from(data, 'base64'));
    },
    until: async (what, expr, seconds = 120) => {
      for (let i = 0; i < seconds; i++) { const v = await p.run('return ' + expr).catch(() => null); if (v) return v; await sleep(1000); } // a reload mid-check just means: look again
      throw new Error('timed out: ' + what);
    },
    // Click the button with this exact text (inside `within` when given), then wait for the action to end well.
    press: async (text, within = 'document') => {
      await p.run(`const b=[...(${within}).querySelectorAll('button')].find(b=>b.textContent.trim()===${q(text)}); if(!b) throw new Error('no button: '+${q(text)}); document.querySelector('#status').className='status'; b.click();`);
      const cls = await p.until(`"${text}" to finish`, `(()=>{const s=document.querySelector('#status'); return !document.body.classList.contains('working') && (s.classList.contains('good')||s.classList.contains('bad')) ? s.className : ''})()`);
      const said = await p.run(`return document.querySelector('#status').textContent`);
      if (cls.includes('bad')) throw new Error(`"${text}" failed: ${said}`);
      return said;
    },
    fill: (selector, value) => p.run(`const el=document.querySelector(${q(selector)}); if(!el) throw new Error('no field: '+${q(selector)}); el.value=${q(value)}; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));`),
    text: (selector) => p.run(`return document.querySelector(${q(selector)})?.textContent ?? ''`),
  };
  await p.go(path);
  return p;
}

let failed = 0;
const check = (what, ok) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

async function becomeViewer(name) {
  const p = await page('/viewer');
  await p.press('New demo wallet');
  await p.fill('form.stack input:not([type=password])', name);
  await p.fill('form.stack input[type=password]', 'correct horse battery');
  const said = await p.press('Make a viewing key and enroll it');
  const id = Number(said.match(/viewer (\d+)/)[1]);
  console.log(`  ${name}: viewer ${id}`);
  return { p, id, name };
}

async function openAccount(viewerId) {
  const p = await page('/wallet');
  await p.press('New demo wallet');
  await p.until('viewer list', `document.querySelector('.viewers .viewer, .viewers p:not(.dim)')`);
  await p.fill('input[type=number]', String(viewerId));
  await p.press('Find');
  const said = await p.press(`Open my account under viewer ${viewerId}`);
  const address = await p.run(`return document.querySelector('#wallet .mono').title`);
  console.log(`  ${address.slice(0, 6)}: ${said}`);
  return { p, address };
}

const statementOf = async (viewer, address) => {
  await viewer.p.press('Refresh', `document.querySelector('.desk')`);
  const listed = await viewer.p.run(`return [...document.querySelectorAll('.accounts .mono')].map(e=>e.title)`);
  if (!listed.includes(address)) return { listed };
  await viewer.p.run(`[...document.querySelectorAll('.accounts li')].find(li=>li.querySelector('.mono').title===${q(address)}).querySelector('button').click()`);
  await viewer.p.until('statement', `document.querySelector('.statement .seal') && !document.body.classList.contains('working')`);
  return viewer.p.run(`return { listed: [...document.querySelectorAll('.accounts .mono')].map(e=>e.title), figures: [...document.querySelectorAll('.statement .figure .big')].map(e=>e.textContent), good: document.querySelector('.statement .seal').classList.contains('good'), rows: document.querySelectorAll('.statement tbody tr').length }`);
};

try {
  console.log('1. Two viewers make keys in their browsers and enroll them');
  const accountant = await becomeViewer('Northside Accounting');
  const bank = await becomeViewer('Harbour Bank');
  await accountant.p.shot('01-viewer-desk-empty');

  console.log('2. Alice opens an account under the accountant, Bob under the bank (a proof each, made in the page)');
  const alice = await openAccount(accountant.id);
  const bob = await openAccount(bank.id);

  check('the page has shared memory for the prover', await alice.p.run('return crossOriginIsolated'));
  console.log('3. Alice deposits 100 XLM and merges it');
  await alice.p.fill('.three form:nth-child(1) input', '100');
  await alice.p.press('Deposit');
  await alice.p.press('Merge');
  check('Alice sees 100 XLM spendable, checked against the chain', (await alice.p.text('.balances .figure .big')) === '100' && await alice.p.run(`return document.querySelector('.balances .seal').classList.contains('good')`));

  console.log('4. Alice pays Bob 37.5 XLM privately');
  await alice.p.fill('.three form:nth-child(2) input[name=to]', bob.address);
  await sleep(2500);
  check('the wallet tells Alice which viewer will see what Bob receives', (await alice.p.text('.three form:nth-child(2) .small')).includes('Harbour Bank'));
  await alice.p.fill('.three form:nth-child(2) input[name=amount]', '37.5');
  console.log('  ' + await alice.p.press('Send'));
  check('Alice has 62.5 XLM left', (await alice.p.text('.balances .figure .big')) === '62.5');
  await alice.p.shot('02-wallet-as-me');
  await alice.p.run(`[...document.querySelectorAll('.lens button')].find(b=>b.textContent==='Everyone').click()`);
  check('read as the public, the payment amount and every balance are veiled', await alice.p.run(`const sent=document.querySelector('.line.sent'); return !!sent.querySelector('.amount .veil') && !!sent.querySelector('.after .veil') && !sent.textContent.includes('37.5')`));
  await alice.p.shot('03-wallet-as-everyone');
  await alice.p.run(`[...document.querySelectorAll('.lens button')].find(b=>b.textContent==='Your viewer').click()`);
  await alice.p.shot('04-wallet-as-viewer');
  await alice.p.run(`[...document.querySelectorAll('.lens button')].find(b=>b.textContent==='You').click()`);

  console.log('5. Bob sees it with his own key, merges, and withdraws 10 XLM');
  await bob.p.press('Refresh', `document.querySelector('.balances')`);
  check('Bob sees 37.5 XLM incoming', (await bob.p.run(`return document.querySelectorAll('.balances .figure .big')[1].textContent`)) === '37.5');
  await bob.p.press('Merge');
  await bob.p.fill('.three form:nth-child(3) input', '10');
  await bob.p.press('Withdraw');
  check('Bob has 27.5 XLM spendable, checked against the chain', (await bob.p.text('.balances .figure .big')) === '27.5' && await bob.p.run(`return document.querySelector('.balances .seal').classList.contains('good')`));

  console.log('6. Each viewer reads only the account that chose them');
  const a = await statementOf(accountant, alice.address);
  check(`the accountant reads Alice's statement: ${a.figures?.[0]} spendable, checked against the chain`, a.figures?.[0] === '62.5 XLM' && a.good && a.rows === 4);
  check("Bob is not on the accountant's desk", !a.listed.includes(bob.address));
  await accountant.p.shot('05-viewer-statement');
  const b = await statementOf(bank, bob.address);
  check(`the bank reads Bob's statement: ${b.figures?.[0]} spendable, checked against the chain`, b.figures?.[0] === '27.5 XLM' && b.good);
  check("Alice is not on the bank's desk", !b.listed.includes(alice.address));

  console.log('7. A locked key reads nothing until the passphrase is given');
  await accountant.p.go('/viewer');
  check('after a reload the key is locked and no desk is shown', await accountant.p.run(`return !document.querySelector('.desk') && !!document.querySelector('.key input[type=password]')`));
  await accountant.p.fill('.key input[type=password]', 'wrong passphrase');
  const refused = await accountant.p.press('Unlock').then(() => false, (e) => e.message.includes('Wrong passphrase'));
  check('a wrong passphrase is refused', refused);
  await accountant.p.fill('.key input[type=password]', 'correct horse battery');
  await accountant.p.press('Unlock');
  check('the right one opens the desk again', await accountant.p.run(`return !!document.querySelector('.desk')`));

  console.log('8. Alice proves that one payment to a third party, with a zero-knowledge proof');
  const third = await page('/check');
  await third.fill('#stage input', 'Invoice 118');
  await third.press('Make a request');
  const request = await third.text('.requests .blob');
  await alice.p.run(`document.querySelector('.line.sent .meta button').click()`);
  await alice.p.fill('.proof textarea', request);
  await alice.p.press('Make the proof');
  const proof = await alice.p.run(`return document.querySelector('.proof textarea[readonly]').value`);
  await alice.p.shot('06-wallet-proof');
  await third.fill('#stage section:nth-child(2) textarea', proof);
  await third.press('Check the proof');
  const verdict = await third.text('.verdict .big');
  check(`the third party reads: ${verdict}`, verdict.includes('sent') && verdict.includes('37.5 XLM'));
  await third.shot('07-check-proven');
  await third.fill('#stage section:nth-child(2) textarea', proof);
  const replay = await third.press('Check the proof').then(() => false, () => true);
  check('the same proof is refused a second time', replay);

  console.log('9. Bob proves the same payment from the receiving side');
  await third.press('Make a request');
  const request2 = await third.text('.requests .blob');
  await bob.p.run(`document.querySelector('.line.received .meta button').click()`);
  await bob.p.fill('.proof textarea', request2);
  await bob.p.press('Make the proof');
  await third.fill('#stage section:nth-child(2) textarea', await bob.p.run(`return document.querySelector('.proof textarea[readonly]').value`));
  await third.press('Check the proof');
  const verdict2 = await third.text('.verdict .big');
  check(`the third party reads: ${verdict2}`, verdict2.includes('received') && verdict2.includes('37.5 XLM'));

  for (const [name, path, width] of [['08-home', '/', 1280], ['09-home-phone', '/', 390]]) { const h = await page(path, width); await sleep(1200); await h.shot(name); }
} catch (e) { failed++; console.log('FAIL', e.message); }
// The two refusals tested above are logged by the page on purpose; anything else is a real fault.
const faults = logs.filter((l) => !/Wrong passphrase|no open request/.test(l));
if (faults.length) { failed++; console.log(faults.slice(0, 12).join('\n')); }
console.log(failed ? `${failed} check(s) FAILED` : `PASS. Screenshots in ${SHOTS}`);
chrome.kill();
await sleep(300);
rmSync(profile, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
