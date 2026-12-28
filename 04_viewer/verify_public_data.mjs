// Static builds must contain only the current, explicitly designated demo fixtures.
// Regenerate the public demo in a clean synthetic-data copy and review before updating fingerprints.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const DEMO_BLOBS = Object.freeze({
  'twin_data.json': 'ee8b845b0958ca3d0af479a2cb809c54cf391244',
  'exercises_data.json': 'ae02108c5a115f0a4eb3662dde2bb64a352af06a',
});

export function gitBlobSha(data) {
  return createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
}

export function verifyPublicData(dataDirectory, expected = DEMO_BLOBS) {
  const names = readdirSync(dataDirectory);
  if (!lstatSync(dataDirectory).isDirectory() || names.length !== Object.keys(expected).length ||
      names.some(name => !Object.hasOwn(expected, name))) {
    throw new Error('public/data 必须仅包含指定的公开演示文件；请先备份并核对旧构建文件。');
  }
  for (const [name, hash] of Object.entries(expected)) {
    const path = join(dataDirectory, name);
    if (!lstatSync(path).isFile()) throw new Error('公开演示不是普通文件：' + name);
    const data = readFileSync(path);
    // Text checkouts on Windows can have CRLF instead of LF.
    const lf = Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
    if (gitBlobSha(data) !== hash && gitBlobSha(lf) !== hash) {
      throw new Error('公开演示文件与指定版本不一致，为防止打包本地数据已停止：' + name);
    }
  }
}
