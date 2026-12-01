import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = mkdtempSync(join(tmpdir(), 'fairshare-trial-'));
try {
  const wrapper = process.env.FAIRSHARE_NSS_WRAPPER || '/usr/local/lib/fairshare-nss-wrapper.so';
  const passwd = join(directory, 'passwd');
  writeFileSync(passwd, '');
  const env = {
    ...process.env,
    FAIRSHARE_NSS_WRAPPER: wrapper,
    LD_PRELOAD: wrapper,
    NSS_WRAPPER_PASSWD: passwd,
    NSS_WRAPPER_GROUP: '/etc/group'
  };
  const lookup = execFileSync(process.execPath, ['-e', `
    try {
      require('node:os').userInfo();
    } catch (error) {
      process.stdout.write(error.info?.syscall + ':' + error.info?.code);
    }
  `], { env, encoding: 'utf8' });
  assert.equal(lookup, 'uv_os_get_passwd:ENOENT', 'The fixture must hide the current Unix user');
  execFileSync('npm', ['run', 'test:affected', '--', 'tests/*.test.ts'], { env, stdio: 'inherit' });
} finally {
  rmSync(directory, { recursive: true, force: true });
}
