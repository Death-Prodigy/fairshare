import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const assets = {};
const javascript = 'text/javascript; charset=utf-8';

async function add(path, file, mime = javascript, transform) {
  const original = await readFile(file);
  const bytes = transform ? Buffer.from(transform(original.toString('utf8'))) : original;
  assets[path] = [mime, bytes.toString('base64')];
}

await add('/index.html', 'public/index.html', 'text/html; charset=utf-8',
  html => html.replace('<html lang="en">', '<html lang="en" data-sites>'));
await add('/privacy', 'src/sites/privacy.html', 'text/html; charset=utf-8');
await add('/style.css', 'public/style.css', 'text/css; charset=utf-8');
const client = await build({ entryPoints: ['src/client.ts'], platform: 'browser', bundle: true, format: 'esm', write: false });
assets['/client.js'] = [javascript, Buffer.from(client.outputFiles[0].contents).toString('base64')];

const tesseract = dirname(require.resolve('tesseract.js/package.json'));
const core = dirname(require.resolve('tesseract.js-core/package.json'));
const language = dirname(require.resolve('@tesseract.js-data/eng'));
await Promise.all([
  add('/ocr/tesseract.esm.min.js', tesseract + '/dist/tesseract.esm.min.js'),
  add('/ocr/worker.min.js', tesseract + '/dist/worker.min.js'),
  add('/ocr/tesseract-core-lstm.wasm.js', core + '/tesseract-core-lstm.wasm.js'),
  add('/ocr/eng.traineddata.gz', language + '/4.0.0_best_int/eng.traineddata.gz', 'application/gzip'),
  add('/ocr/LICENSE.txt', tesseract + '/LICENSE.md', 'text/plain; charset=utf-8'),
  add('/ocr/tesseract.esm.min.js.LICENSE.txt', tesseract + '/dist/tesseract.min.js.LICENSE.txt', 'text/plain; charset=utf-8'),
  add('/ocr/worker.min.js.LICENSE.txt', tesseract + '/dist/worker.min.js.LICENSE.txt', 'text/plain; charset=utf-8'),
  add('/ocr/tesseract-core.LICENSE.txt', core + '/LICENSE', 'text/plain; charset=utf-8')
]);

await rm('dist/server/tesseract.wasm', { force: true });
await build({
  entryPoints: ['src/sites/index.ts'],
  outfile: 'dist/server/index.js',
  external: ['cloudflare:*'],
  platform: 'node',
  format: 'esm',
  target: 'es2023',
  bundle: true,
  minify: true,
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire('/index.js');" },
  define: {
    FAIRSHARE_ASSETS: JSON.stringify(assets),
    FAIRSHARE_COMMIT: JSON.stringify((await readFile('dist/build-sha', 'utf8')).trim())
  }
});

// The owning Sites session supplies its verified project ID before packaging.
const hosting = await readFile('.openai/hosting.json').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});
if (hosting) {
  await mkdir('dist/.openai', { recursive: true });
  await writeFile('dist/.openai/hosting.json', hosting);
}
