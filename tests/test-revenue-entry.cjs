'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, ok, run } = require('./test-helpers.cjs');

(async () => {
  const key = crypto.randomBytes(32).toString('hex');
  const signed = await startServer({ env: { CHUANGLANG_IDENTITY_KEY: key, CHUANGLANG_ORIGIN: 'https://gtm.tywldx.ltd' } });
  const plain = await startServer();
  async function initialize(server) {
    ok(await server.call('owner', 'POST', '/api/setup', {
      name: '虚构创浪屿接入负责人', phone: '13900009771', lastFour: '7711'
    }));
  }
  try {
    await run('创浪屿入口', [
      ['未登录不能取得工作台入口', async () => {
        assert.equal((await signed.rawCall('anonymous', 'GET', '/api/chuanglang/jump')).status, 401);
      }],
      ['未配置统一身份时明确返回不可用', async () => {
        await initialize(plain);
        assert.equal((await plain.call('owner', 'GET', '/api/chuanglang/jump')).status, 503);
      }],
      ['入口不携带用户快照或签名票据', async () => {
        await initialize(signed);
        assert.equal((await signed.call('owner','GET','/api/chuanglang/jump')).status,403);
        ok(await signed.call('owner','PUT','/api/users/1',{workbenchRole:'manager'}));
        assert.deepEqual(ok(await signed.call('owner', 'GET', '/api/chuanglang/jump')), {url:'https://gtm.tywldx.ltd'});
      }],
      ['退出登录后不能继续取得票据', async () => {
        ok(await signed.call('owner', 'POST', '/api/logout', {}));
        assert.equal((await signed.call('owner', 'GET', '/api/chuanglang/jump')).status, 401);
      }]
    ]);
  } finally {
    await signed.stop();
    await plain.stop();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
