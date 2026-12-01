import { access, writeFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join } from 'node:path';

// initdb needs a Unix user record even when the PostgreSQL role is explicit.
export async function ensureLocalIdentity(directory: string) {
  try {
    userInfo();
    return;
  } catch (error) {
    const failure = error as { info?: { code?: string; syscall?: string } };
    if (failure.info?.code !== 'ENOENT' || failure.info.syscall !== 'uv_os_get_passwd') throw error;
  }

  const wrapper = process.env.FAIRSHARE_NSS_WRAPPER || '/usr/local/lib/fairshare-nss-wrapper.so';
  await access(wrapper).catch(() => {
    throw Error('Run Fairshare as a Linux user with a passwd entry or set FAIRSHARE_DATABASE_URL.');
  });

  const passwd = join(directory, 'runtime-passwd');
  if (process.env.NSS_WRAPPER_PASSWD === passwd) throw Error('Could not resolve the Fairshare runtime user.');
  await writeFile(passwd, `fairshare:x:${process.getuid!()}:${process.getgid!()}::/tmp:/bin/false\n`, { mode: 0o600 });
  const preload = (process.env.LD_PRELOAD ?? '').split(/[ :]+/).filter(Boolean);
  process.execve!(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], {
    ...process.env,
    LD_PRELOAD: [...new Set([wrapper, ...preload])].join(':'),
    NSS_WRAPPER_PASSWD: passwd,
    NSS_WRAPPER_GROUP: '/etc/group'
  });
}
