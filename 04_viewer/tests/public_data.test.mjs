import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gitBlobSha, verifyPublicData } from '../verify_public_data.mjs';

test('build guard accepts designated demo files and rejects local output', () => {
  const root = mkdtempSync(join(tmpdir(), 'demo-check-'));
  try {
    const publicData = join(root, 'public', 'data');
    mkdirSync(publicData, { recursive: true });
    const demo = Buffer.from('{"demo":true}\n');
    const expected = Object.fromEntries(['twin_data.json','exercises_data.json'].map(n=>[n,gitBlobSha(demo)]));
    for (const name of Object.keys(expected)) writeFileSync(join(publicData,name),demo);
    assert.doesNotThrow(() => verifyPublicData(publicData, expected));
    for (const name of Object.keys(expected)) {
      const file = join(publicData,name);
      writeFileSync(file, '{"demo":true}\r\n');
      assert.doesNotThrow(() => verifyPublicData(publicData, expected));
      writeFileSync(file, '{"fixture":"SYNTHETIC_LOCAL_MARKER"}');
      assert.throws(() => verifyPublicData(publicData, expected));
      writeFileSync(file, demo);
    }
    writeFileSync(join(publicData,'unwanted.png'),'fake');
    assert.throws(() => verifyPublicData(publicData, expected));
  } finally { rmSync(root, {recursive:true,force:true}); }
});
