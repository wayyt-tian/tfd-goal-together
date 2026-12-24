import { Ui, joinNodes, renderInto } from "../react-runtime.jsx";
import { currentResultsHash } from "../results-link.js";
import { get, post } from "../api.js";
import { esc, icon } from "../ui.jsx";
import "../../css/auth.css";
import lake from "../../images/winter-lake.webp";
import lakeSmall from "../../images/winter-lake-small.webp";

function frame(inner) {
  return <div className="auth">
    <picture className="auth-scene">
      <source media="(max-width: 820px)" srcSet={lakeSmall} />
      <img src={lake} alt="" fetchPriority="high" />
    </picture>
    <aside className="auth-brand">
      <div className="auth-date">2027 · 元旦</div>
      <h2>温暖相伴，共启新程</h2>
      <p>忙得团团转时，一句“我来吧”。<br />到了饭点，一声“走，吃饭去”。<br />这些小小的惦记，暖了我们一整年。</p>
      <p>愿岁末有热汤，也有笑声。<br />明年的路，我们还一起走。</p>
    </aside>
    <main className="auth-main" id="main">
      <div className="auth-panel">
        <img className="auth-logo" src="/assets/brand/guoqi-logo.webp" alt="锅气家族" width="170" height="43" />
        {inner}
      </div>
    </main>
  </div>;
}

function bindForm(root, url, onAuthed, collect) {
  const form = root.querySelector('form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('[type=submit]');
    const box = form.querySelector('.form-error');
    box.hidden = true;
    button.disabled = true;
    button.classList.add('is-busy');
    try {
      onAuthed(await post(url, collect(form)));
    } catch (error) {
      renderInto(box, [icon('info'), esc(error.message)]);
      box.hidden = false;
      button.disabled = false;
      button.classList.remove('is-busy');
    }
  });
}

const field = (name, label, attrs = {}) => <Ui as="label" className="field"><Ui as="span">{label}</Ui><Ui as="input" name={name} {...attrs} /></Ui>;

export async function renderAuth(app, session, onAuthed) {
  const returnHint = currentResultsHash() && <p className="hint" data-results-login="">{icon('lock')}{session.demo ? '选择身份' : '登录'}后返回分享的成果页，仅显示你有权查看的内容。</p>;
  if (session.demo && !location.hash.startsWith('#/activate') && !location.hash.startsWith('#/join')) {
    let personas = [],
      live = false;
    try {
      ({
        personas,
        live
      } = await get('/api/demo/personas'));
    } catch {}
    if (personas.length) {
      renderInto(app, frame(<Ui as="div" className="auth-card wide">
        <Ui as="p" className="eyebrow">{icon('sparkles')}{"演示模式 · 所有人物和数字都是虚构的"}</Ui>
        <Ui as="h1">{"选择演示身份"}</Ui>
        {returnHint}
        <Ui as="p" className="muted">可随时切换身份，查看不同岗位的工作台。{live && '每 30 秒模拟一次更新。'}</Ui>
        <Ui as="div" className="personas">{joinNodes(personas.map(p => <Ui as="button" type="button" className="persona" data-user={p.userId}>
          <Ui as="span" className="persona-tag">{esc(p.label)}</Ui><Ui as="b">{esc(p.name)}</Ui><Ui as="small">{esc(p.title || '')}{p.title && p.dept ? ' · ' : ''}{esc(p.dept || '')}</Ui><Ui as="span" className="persona-sum">{esc(p.summary)}</Ui>{icon('arrow-right', 'go')}</Ui>), '')}</Ui>
        <Ui as="p" className="form-error" role="alert" hidden={true} />
      </Ui>));
      app.querySelector('.personas').addEventListener('click', async event => {
        const button = event.target.closest('[data-user]');
        if (!button) return;
        button.classList.add('is-busy');
        try {
          onAuthed(await post('/api/demo/login', {
            userId: Number(button.dataset.user)
          }));
        } catch (error) {
          const box = app.querySelector('.form-error');
          renderInto(box, [icon('info'), esc(error.message)]);
          box.hidden = false;
          button.classList.remove('is-busy');
        }
      });
      return;
    }
  }
  if (location.hash.startsWith('#/activate')) {
    const token = new URLSearchParams(location.hash.split('?')[1] || '').get('token');
    renderInto(app, frame(<Ui as="form" className="auth-card" noValidate>
      <Ui as="h1">设置你的密码</Ui>
      <Ui as="p" className="muted">链接生成后 30 分钟内有效，仅可使用一次。</Ui>
      <Ui as="div" className="auth-body">
        {field('password', '新密码', { type: 'password', autoComplete: 'new-password', minLength: 10, maxLength: 128 })}
        {field('confirmPassword', '再次输入密码', { type: 'password', autoComplete: 'new-password', maxLength: 128 })}
        <Ui as="p" className="muted small">密码长度为 10 至 128 个字符。</Ui>
        <Ui as="p" className="form-error" role="alert" hidden />
      </Ui>
      <Ui as="button" type="submit" className="btn primary block">设置密码</Ui>
      <Ui as="a" className="btn ghost block" href={location.pathname}>返回登录</Ui>
    </Ui>));
    bindForm(app, '/api/account/activate', () => { location.assign(location.pathname); }, f => {
      if (f.password.value !== f.confirmPassword.value) throw new Error('两次输入的密码不一致。');
      return { token, password: f.password.value };
    });
    return;
  }
  if (location.hash.startsWith('#/join')) {
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    const token = params.get('t') || params.get('token') || '';
    renderInto(app, frame(<Ui as="form" className="auth-card" data-join-form="" noValidate>
      <Ui as="h1">加入锅气家族</Ui>
      <Ui as="p" className="muted">请使用团队群里的入驻码、本人姓名和手机号完成核验。</Ui>
      <Ui as="div" className="auth-body">
        {field('code', '6 位入驻码', { inputMode: 'numeric', maxLength: 6, placeholder: '请输入群内 6 位数字', autoComplete: 'one-time-code', autoFocus: true })}
        {field('name', '你的姓名', { maxLength: 30, placeholder: '与花名册一致的本人姓名', autoComplete: 'name' })}
        {field('phone', '手机号（11 位，作为登录账号）', { inputMode: 'tel', maxLength: 20, placeholder: '本人 11 位大陆手机号', autoComplete: 'tel' })}
        {field('password', '设置登录密码', { type: 'password', minLength: 10, maxLength: 128, placeholder: '10 至 128 个字符', autoComplete: 'new-password' })}
        {field('confirmPassword', '再次输入密码', { type: 'password', maxLength: 128, autoComplete: 'new-password' })}
        <Ui as="p" className="form-error" role="alert" hidden />
      </Ui>
      <Ui as="button" type="submit" className="btn primary block">核验并入驻</Ui>
      <Ui as="a" className="btn ghost block" href={location.pathname}>已有账号？返回登录</Ui>
    </Ui>));
    bindForm(app, '/api/account/join', result => {
      if (result?.pendingApproval) {
        renderInto(app, frame(<Ui as="div" className="auth-card" data-join-pending="">
          <Ui as="h1">入驻申请已提交</Ui>
          <Ui as="p" className="muted">团队确认后，可用刚才填写的手机号和密码登录。审核人员无法查看你的密码。</Ui>
          <Ui as="a" className="btn primary block" href={location.pathname}>返回登录页</Ui>
        </Ui>));
        return;
      }
      onAuthed(result);
    }, f => {
      if (f.password.value !== f.confirmPassword.value) throw new Error('两次输入的密码不一致。');
      return {
        token,
        code: f.code.value.trim(),
        name: f.name.value.trim(),
        phone: f.phone.value.trim(),
        password: f.password.value
      };
    });
    return;
  }
  if (!session.configured) {
    renderInto(app, frame(<Ui as="form" className="auth-card" noValidate>
      <Ui as="h1">设置公司负责人账号</Ui>
      <Ui as="p" className="muted">设置后可邀请同事加入。正式环境与演示数据相互独立。</Ui>
      <Ui as="div" className="auth-body">
        {field('name', '你的姓名', { maxLength: 30, autoComplete: 'name' })}
        {field('phone', '手机号（登录账号）', { inputMode: 'tel', maxLength: 20, autoComplete: 'tel' })}
        {field('password', '登录密码', { type: 'password', minLength: 10, maxLength: 128, autoComplete: 'new-password' })}
        {field('confirmPassword', '再次输入密码', { type: 'password', maxLength: 128, autoComplete: 'new-password' })}
        {field('setupToken', '初始化凭证', { autoComplete: 'off', maxLength: 64 })}
        <Ui as="p" className="muted small">请向服务器管理员获取本机初始化凭证。密码为 10 至 128 个字符。</Ui>
        <Ui as="p" className="form-error" role="alert" hidden />
      </Ui>
      <Ui as="button" type="submit" className="btn primary block">开始使用</Ui>
    </Ui>));
    bindForm(app, '/api/setup', onAuthed, f => {
      if (f.password.value !== f.confirmPassword.value) throw new Error('两次输入的密码不一致。');
      return { name: f.name.value.trim(), phone: f.phone.value.trim(), password: f.password.value, setupToken: f.setupToken.value.trim() };
    });
    return;
  }
  renderInto(app, frame(<Ui as="form" className="auth-card" noValidate>
    <Ui as="h1">目标共创台</Ui>
    {returnHint}
    <Ui as="div" className="auth-body">
      {field('phone', '手机号', { inputMode: 'tel', autoComplete: 'username', maxLength: 20, placeholder: '请输入手机号', autoFocus: true })}
      {field('password', '密码', { type: 'password', autoComplete: 'current-password', maxLength: 128, placeholder: '请输入密码' })}
      <Ui as="p" className="form-error" role="alert" hidden />
    </Ui>
    <Ui as="button" type="submit" className="btn primary block">登录</Ui>
    <Ui as="p" className="auth-help">首次使用，请打开团队群里的入驻链接。<br />忘记密码，请联系账号负责人获取重置链接。</Ui>
  </Ui>));
  bindForm(app, '/api/login', onAuthed, f => ({ phone: f.phone.value.trim(), password: f.password.value }));
}
