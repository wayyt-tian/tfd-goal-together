'use strict';
const crypto = require('node:crypto');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const challengeOf = value => crypto.createHash('sha256').update(value).digest('base64url');

function createChuanglangIdentity({db, check, send, readBody, bootstrapFor, base, demo}) {
  const origin = process.env.CHUANGLANG_ORIGIN || '';
  const key = process.env.CHUANGLANG_IDENTITY_KEY || '';
  let validOrigin = false;
  try {const parsed = new URL(origin);validOrigin = parsed.origin === origin && ['http:','https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;}catch {}
  function service(request) {
    const supplied = Buffer.from(request.headers['x-chuanglang-key'] || '');
    const expected = Buffer.from(key);
    check(expected.length >= 32 && supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected), '身份服务校验失败。', 401);
  }
  function directory() {
    const departments = db.allDepartments();
    const users = db.allUsers();
    const pathOf = id => {
      const names = [], seen = new Set();
      while(id && !seen.has(id)) {
        seen.add(id);
        const department = departments.find(d => d.id === id);
        if(!department)break;
        names.unshift(department.name);id = department.parent_id;
      }
      return names.join('/') || '公司直属';
    };
    return {
      users: users.map(user => {
        const path = pathOf(user.department_id);
        const text = path + ' ' + user.title;
        const leader = departments.some(d => d.manager_id === user.id) || users.some(u => u.active && u.manager_id === user.id);
        let role = 'sales';
        if(user.role === 'owner' || leader && /销售|增长|商务|业务|市场|营销/.test(text))role = 'manager';
        else if(/履约|交付|客户成功|售后|客服|资产|AIGC|剪辑/.test(text))role = 'ops';
        else if(/营销|内容|市场|投放|广告|获客|新媒体|抖音|编导|策划/.test(text))role = 'marketing';
        return {id:user.id,goal_user_id:user.id,username:'member_'+user.id,phone_masked:user.phone?user.phone.slice(0,3)+'****'+user.phone.slice(7):'',name:user.name,title:user.title,department_id:user.department_id,dept_path:path,manager_id:user.manager_id,goal_role:user.role,auto_role:role,role_override:user.workbench_role,role:user.workbench_role||role,active:Boolean(user.active),available:Boolean(user.active && user.workbench_available),synced_at:Math.floor(Date.now()/1000)};
      }),
      departments:departments.map(d => ({id:d.id,name:d.name,parent_id:d.parent_id,manager_id:d.manager_id,path:pathOf(d.id),version:d.version})),
      upstream_goals:[],at:Math.floor(Date.now()/1000)
    };
  }
  return async function handle({request,response,pathname,method,session,user}) {
    if(!pathname.startsWith('/api/chuanglang/'))return false;
    check(!demo && validOrigin && Buffer.byteLength(key) >= 32, '共创台统一身份尚未配置。', 503);
    const redirectURI = origin + '/api/auth/callback';
    if(pathname === '/api/chuanglang/jump' && method === 'GET') {
      check(user,'请先登录。',401);send(response,200,{url:origin});return true;
    }
    if(pathname === '/api/chuanglang/authorize' && method === 'GET') {
      const params = new URL(request.url,'http://localhost').searchParams;
      check(params.get('redirect_uri') === redirectURI && /^[A-Za-z0-9_-]{43}$/.test(params.get('code_challenge') || '') && /^[A-Za-z0-9_-]{32,128}$/.test(params.get('state') || ''),'登录跳转参数无效。');
      if(!user) {
        send(response,303,{}, {Location:base+'/?signin_return='+encodeURIComponent(base+request.url)+'#/login'});return true;
      }
      await db.run('DELETE FROM chuanglang_codes WHERE expires<=?',Date.now());
      const code = crypto.randomBytes(32).toString('base64url');
      await db.run('INSERT INTO chuanglang_codes(code_hash,session_hash,challenge,redirect_uri,expires) VALUES (?,?,?,?,?)',hash(code),session.token_hash,params.get('code_challenge'),redirectURI,Date.now()+60000);
      const next = new URL(redirectURI);next.searchParams.set('code',code);next.searchParams.set('state',params.get('state'));
      send(response,303,{}, {Location:next.href});return true;
    }
    service(request);
    if(pathname === '/api/chuanglang/directory' && method === 'GET') {send(response,200,directory());return true;}
    if(pathname === '/api/chuanglang/token' && method === 'POST') {
      const body = await readBody(request);
      check(typeof body.code === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(body.code_verifier || '') && body.redirect_uri === redirectURI,'登录交换参数无效。');
      const code = await db.one('DELETE FROM chuanglang_codes WHERE code_hash=? AND expires>? RETURNING *',hash(body.code),Date.now());
      check(code && code.challenge === challengeOf(body.code_verifier) && code.redirect_uri === body.redirect_uri,'登录授权已失效，请重新登录。',401);
      const parent = await db.one('SELECT * FROM sessions WHERE token_hash=? AND expires>?',code.session_hash,Date.now());
      check(parent && db.userById(parent.user_id)?.active,'共创台登录已失效。',401);
      const token = crypto.randomBytes(32).toString('base64url');
      await db.run('INSERT INTO chuanglang_tokens(token_hash,session_hash) VALUES (?,?)',hash(token),parent.token_hash);
      send(response,200,{access_token:token,expires_at:Math.floor(parent.expires/1000)});return true;
    }
    const token = (request.headers.authorization || '').replace(/^Bearer /,'');
    check(/^[A-Za-z0-9_-]{43}$/.test(token),'共创台登录已失效。',401);
    const parent = await db.one('SELECT s.* FROM chuanglang_tokens t JOIN sessions s ON s.token_hash=t.session_hash WHERE t.token_hash=? AND s.expires>?',hash(token),Date.now());
    const member = parent && db.userById(parent.user_id);
    check(member?.active,'共创台登录已失效。',401);
    if(pathname === '/api/chuanglang/session' && method === 'GET') {
      const bootstrap = await bootstrapFor(member);
      const data = directory();
      data.user_id = member.id;
      data.upstream_goals = bootstrap.goals.filter(g => g.scope === 'company').map(g => ({id:g.id,title:g.title,scope:g.scope,kind:g.kind,unit:g.unit,target:Number(g.target)||0,value:Number(g.stat?.value)||0,completion:Number(g.stat?.completion)||0,owner_name:db.userById(g.ownerId)?.name||'',end_date:g.endDate}));
      send(response,200,data);return true;
    }
    if(pathname === '/api/chuanglang/logout' && method === 'POST') {
      await db.run('DELETE FROM sessions WHERE token_hash=?',parent.token_hash);
      send(response,200,{ok:true});return true;
    }
    check(false,'接口不存在。',404);
  };
}
module.exports = {createChuanglangIdentity};
