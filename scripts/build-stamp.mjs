import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
const sha = process.env.FAIRSHARE_BUILD_SHA ?? head.stdout?.trim();
if (sha && !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) throw Error('Use a full commit SHA for FAIRSHARE_BUILD_SHA.');
await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
await writeFile(new URL('../dist/build-sha', import.meta.url), (sha || 'unversioned') + '\n');
