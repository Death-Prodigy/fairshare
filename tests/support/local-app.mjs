import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

export async function healthy(url, exited = () => false, output = () => '') {
  const deadline = Date.now() + 15_000;
  for (let remaining = 15_000; remaining > 0; remaining = deadline - Date.now()) {
    if (exited()) throw Error(output());
    const signal = AbortSignal.timeout(Math.min(1000, remaining));
    if (await fetch(new URL('/healthz', url), { signal }).then(response => response.ok).catch(() => false)) return true;
    const pause = Math.min(100, deadline - Date.now());
    if (pause > 0) await setTimeout(pause);
  }
  return false;
}

export async function localApp(directory, { cwd = process.cwd(), env = {} } = {}) {
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  const url = 'http://127.0.0.1:' + port;
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'exit');
    child.kill('SIGTERM');
    await closed;
  }
  async function start() {
    const access = process.env.FAIRSHARE_NSS_WRAPPER ? Object.fromEntries(
      ['FAIRSHARE_NSS_WRAPPER', 'LD_PRELOAD', 'NSS_WRAPPER_PASSWD', 'NSS_WRAPPER_GROUP']
        .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])
    ) : {};
    child = spawn(process.execPath, ['dist/local.js'], {
      cwd, env: { ...access, PATH: process.env.PATH, LANG: 'C.UTF-8', TMPDIR: directory,
        PORT: String(port), FAIRSHARE_DB_PORT: '0', FAIRSHARE_DATA_DIR: join(directory, 'data'), ...env }
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    if (await healthy(url, () => child.exitCode !== null || child.signalCode !== null, () => output)) return;
    await stop();
    throw Error('Fairshare did not become healthy. ' + output);
  }
  return { url, start, stop };
}
