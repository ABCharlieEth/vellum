// Builds the browser app into public/app and copies the prover files it loads at run time.
// The prover (bb.js) is copied as it ships and never bundled: it starts its own workers
// from files that sit next to it.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'public', 'app');
const mod = (...p) => join(ROOT, 'node_modules', ...p);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

await build({
  entryPoints: [join(ROOT, 'web', 'main.js')],
  outdir: OUT,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  sourcemap: false,
  external: ['@aztec/bb.js'],
  define: { global: 'globalThis' },
  logLevel: 'warning',
});

// The witness solver looks for its two wasm files next to the bundle.
cpSync(mod('@noir-lang', 'acvm_js', 'web', 'acvm_js_bg.wasm'), join(OUT, 'acvm_js_bg.wasm'));
cpSync(mod('@noir-lang', 'noirc_abi', 'web', 'noirc_abi_wasm_bg.wasm'), join(OUT, 'noirc_abi_wasm_bg.wasm'));
cpSync(mod('@aztec', 'bb.js', 'dest', 'browser'), join(OUT, 'bb'), { recursive: true });

// Compiled circuits, fetched one at a time when a proof of that kind is first made.
const circuits = mod('stellar-confidential-token-sdk', 'circuits');
mkdirSync(join(OUT, 'circuits'), { recursive: true });
for (const name of ['register', 'transfer', 'withdraw']) cpSync(join(circuits, `${name}.json`), join(OUT, 'circuits', `${name}.json`));
for (const name of ['disclose_recipient', 'disclose_sender']) {
  cpSync(join(circuits, 'disclosure', `${name}.json`), join(OUT, 'circuits', `${name}.json`));
  cpSync(join(circuits, 'disclosure', `${name}.vk.json`), join(OUT, 'circuits', `${name}.vk.json`));
}
// The contract addresses the app reads at start.
cpSync(join(ROOT, 'deployments.json'), join(OUT, 'deployments.json'));
console.log('built public/app');
