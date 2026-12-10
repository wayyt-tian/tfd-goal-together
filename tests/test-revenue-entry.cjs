'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startServer, ok, run } = require('./test-helpers.cjs');

(async () => {
  const key = crypto.randomBytes(32).toString('hex');
  const signed = await startServer({ env: { CHUANGLANG_SSO_KEY: key } });
  const plain = await startServer();
  async function initialize(server) {
    ok(await server.call('owner', 'POST', '/api/setup', {
      name: '虚构创收接入负责人', phone: '13900009771', lastFour: '7711'
    }));
  }
  try {
    await run('创收共创台入口', [
      ['未登录不能取得跳转票据', async () => {
        assert.equal((await signed.rawCall('anonymous', 'GET', '/api/chuanglang/jump')).status, 401);
      }],
      ['未配置共享密钥时只返回已确认的工作台地址', async () => {
        await initialize(plain);
        assert.deepEqual(ok(await plain.call('owner', 'GET', '/api/chuanglang/jump')), {
          url: 'https://gtm.tywldx.ltd', sso: false
        });
      }],
      ['正式会话的签名与90秒有效期可核验且没有密码哈希', async () => {
        await initialize(signed);
        const before = Math.floor(Date.now() / 1000);
        const response = ok(await signed.call('owner', 'GET', '/api/chuanglang/jump'));
        assert.equal(response.sso, true);
        const url = new URL(response.url);
        assert.equal(url.origin, 'https://gtm.tywldx.ltd');
        assert.equal(url.pathname, '/api/sso/callback');
        const [raw, signature] = url.searchParams.get('ticket').split('.');
        assert.equal(signature, crypto.createHmac('sha256', key).update(raw).digest('hex'));
        const ticket = JSON.parse(Buffer.from(raw, 'base64url').toString());
        assert.ok(ticket.iat >= before && ticket.iat <= Math.floor(Date.now() / 1000));
        assert.equal(ticket.exp - ticket.iat, 90);
        assert.equal(ticket.phone, '13900009771');
        assert.equal(ticket.goal_user_id, ticket.directory.me.id);
        assert.equal(JSON.stringify(ticket).includes('password_hash'), false);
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
