import { spawn } from 'node:child_process';

const origin = 'http://127.0.0.1:34449';

async function checkFairshare() {
  const health = await fetch(origin + '/healthz', {
    redirect: 'error', signal: AbortSignal.timeout(3000)
  }).catch(() => null);
  if (!health?.ok || !health.headers.has('X-Fairshare-Commit')) {
    throw Error('Start Fairshare on ' + origin + ' before sharing.');
  }

  // An invalid login checks HTTPS origin handling without creating a session.
  const login = await fetch(origin + '/api/login', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3000),
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-Proto': 'https',
      Origin: origin.replace('http:', 'https:')
    },
    body: '{}'
  }).catch(() => null);
  if (login?.status !== 400 || !login.headers.has('X-Fairshare-Commit')) {
    throw Error('Restart Fairshare with FAIRSHARE_TRUST_LOCAL_PROXY=1 before sharing.');
  }
}

async function share(args) {
  if (args.length > 1 || (args.length === 1 && args[0] !== origin)) {
    throw Error('Use ' + origin + ' as the Fairshare origin.');
  }
  await checkFairshare();

  // Use the app's empty config and avoid cloudflared environment overrides.
  const tunnel = spawn('cloudflared',
    ['tunnel', '--config', 'scripts/cloudflared-quick.yml', '--no-autoupdate', '--url', origin],
    { env: { PATH: process.env.PATH }, stdio: 'inherit' });
  let stopping = false;
  const stop = () => {
    stopping = true;
    tunnel.kill('SIGTERM');
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return new Promise((resolve, reject) => {
    tunnel.once('error', error => reject(error.code === 'ENOENT'
      ? Error('Install cloudflared and try again.') : error));
    tunnel.once('close', (code, signal) => {
      if (stopping) resolve();
      else reject(Error('cloudflared stopped (' + (signal ?? 'exit ' + code) + '). Check its output and restart sharing.'));
    });
  }).finally(() => {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  });
}

try {
  await share(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
