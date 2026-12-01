import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Keep the shipped destination fixed while routing the preflight to an isolated test server.
export async function sharing(directory, target) {
  const preload = join(directory, 'sharing-preload.mjs');
  await writeFile(preload, `
    const fetchOrigin = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      const address = new URL(url);
      if (address.origin !== 'http://127.0.0.1:34449') throw Error('Unexpected preflight origin');
      const testOrigin = ${JSON.stringify(target)};
      const headers = new Headers(options.headers);
      if (headers.has('Origin')) {
        if (headers.get('Origin') !== 'https://127.0.0.1:34449') throw Error('Unexpected forwarded origin');
        headers.set('Origin', testOrigin.replace('http:', 'https:'));
      }
      return fetchOrigin(new URL(address.pathname, testOrigin), { ...options, headers });
    };
  `);
  // npm needs the trial's home directory when the trial user has no passwd entry.
  const { PATH, HOME } = process.env;
  return (args = [], env = {}) => spawn('npm', ['run', 'share', '--', ...args], {
    env: { PATH, HOME, ...env, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  });
}
