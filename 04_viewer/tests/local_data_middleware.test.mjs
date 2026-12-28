import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import test from 'node:test';
import { localDataMiddleware } from '../local_data_middleware.mjs';

test('local dev middleware serves only explicit existing resources', async () => {
  const local = mkdtempSync(join(tmpdir(),'local-data-'));
  const middleware = localDataMiddleware(local);
  const server = createServer((req,res)=>middleware(req,res,()=>res.end('demo')));
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    for (const name of ['twin_data.json','exercises_data.json']) {
      const url = base + '/data/' + name + '?t=1';
      assert.equal(await (await fetch(url)).text(),'demo');
      writeFileSync(join(local,name),'SYNTHETIC_LOCAL_MARKER');
      const response = await fetch(url);
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.equal(await response.text(),'SYNTHETIC_LOCAL_MARKER');
    }
    assert.equal(await (await fetch(base+'/data/other.json')).text(),'demo');
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(local,{recursive:true,force:true});
  }
});
