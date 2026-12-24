import { Ui, joinNodes, renderInto } from "../react-runtime.jsx";
import { ModeLinks } from "../modes.jsx";
import { currentResultsHash } from "../results-link.js";
import { get, post } from "../api.js";
import { esc, icon } from "../ui.jsx";
import "../../css/xmas-auth.css";

const BRAND_FLAKES = [
  { x: '8%', s: '5px', o: '.65', d: '12s', delay: '-2s' },
  { x: '18%', s: '7px', o: '.5', d: '15s', delay: '-6s' },
  { x: '31%', s: '4px', o: '.78', d: '10s', delay: '-1s' },
  { x: '46%', s: '6px', o: '.55', d: '14s', delay: '-9s' },
  { x: '58%', s: '4px', o: '.7', d: '11s', delay: '-4s' },
  { x: '69%', s: '8px', o: '.42', d: '17s', delay: '-11s' },
  { x: '81%', s: '5px', o: '.72', d: '13s', delay: '-3s' },
  { x: '92%', s: '6px', o: '.6', d: '16s', delay: '-8s' }
];

const MAIN_FLAKES = [
  { x: '12%', s: '5px', o: '.5', d: '15s', delay: '-4s', alt: false },
  { x: '27%', s: '6px', o: '.38', d: '19s', delay: '-10s', alt: true },
  { x: '44%', s: '4px', o: '.45', d: '14s', delay: '-2s', alt: false },
  { x: '63%', s: '6px', o: '.35', d: '18s', delay: '-7s', alt: true },
  { x: '78%', s: '5px', o: '.48', d: '16s', delay: '-12s', alt: false },
  { x: '91%', s: '4px', o: '.4', d: '13s', delay: '-5s', alt: true }
];

function SnowLayer({ flakes, light = false }) {
  return <Ui as="div" className={light ? "xmas-snow xmas-snow-light" : "xmas-snow"} aria-hidden="true">
    {joinNodes(flakes.map((f, i) => <Ui as="span" key={i} className={f.alt ? "xmas-flake alt" : "xmas-flake"} style={{ '--x': f.x, '--s': f.s, '--o': f.o, '--d': f.d, '--delay': f.delay }} />), '')}
  </Ui>;
}

function GarlandLights() {
  return <Ui as="div" className="xmas-garland" aria-hidden="true">
    <svg className="xmas-garland-svg" viewBox="0 0 480 54" preserveAspectRatio="none">
      <path d="M-8,8 Q60,36 120,12 T240,14 T360,12 T488,10" fill="none" stroke="rgba(18,46,34,.85)" strokeWidth="2.4" />
      <circle className="xmas-bulb b1" cx="32" cy="19" r="5" fill="#FFE082" />
      <circle className="xmas-bulb b2" cx="76" cy="24" r="5" fill="#FF6B6E" />
      <circle className="xmas-bulb b3" cx="122" cy="15" r="4.5" fill="#FF8C42" />
      <circle className="xmas-bulb b4" cx="176" cy="10" r="5" fill="#7AE0B0" />
      <circle className="xmas-bulb b5" cx="236" cy="17" r="5.5" fill="#FFE082" />
      <circle className="xmas-bulb b2" cx="294" cy="22" r="5" fill="#FF6B6E" />
      <circle className="xmas-bulb b3" cx="352" cy="14" r="4.5" fill="#7AE0B0" />
      <circle className="xmas-bulb b4" cx="406" cy="18" r="5" fill="#FF8C42" />
      <circle className="xmas-bulb b1" cx="452" cy="15" r="4.5" fill="#FFE082" />
    </svg>
  </Ui>;
}

function HollySprig() {
  return <svg className="xmas-holly" viewBox="0 0 32 28" aria-hidden="true">
    <path d="M16 14 C10 10, 4 12, 2 18 C7 18, 12 18, 16 14 Z" fill="#1E6F4B" />
    <path d="M16 14 C19 7, 25 5, 30 9 C27 14, 22 16, 16 14 Z" fill="#155739" />
    <circle cx="16" cy="14" r="3.6" fill="#D93B3F" />
    <circle cx="12.6" cy="17.2" r="2.8" fill="#C22A2E" />
    <circle cx="19.2" cy="17" r="2.8" fill="#E04B4F" />
    <circle cx="15" cy="12.8" r="1" fill="rgba(255,255,255,.65)" />
  </svg>;
}

function SparkleStar({ className }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <path fill="currentColor" d="M12 1.5l2.3 7.7L22 12l-7.7 2.8L12 22.5l-2.3-7.7L2 12l7.7-2.8z" />
  </svg>;
}

function FloorScene() {
  return <Ui as="div" className="xmas-floor-art" aria-hidden="true">
    <svg viewBox="0 0 480 62" preserveAspectRatio="none">
      <path d="M0,44 Q90,26 190,42 T390,34 T480,44 L480,62 L0,62 Z" fill="rgba(255,251,245,.16)" />
      <path d="M0,52 Q120,38 250,50 T480,48 L480,62 L0,62 Z" fill="rgba(255,251,245,.26)" />
      <polygon points="34,46 48,14 62,46" fill="#0F3E2B" opacity=".9" />
      <polygon points="28,50 48,26 68,50" fill="#134A34" opacity=".9" />
      <rect x="382" y="34" width="28" height="22" rx="3" fill="#C93338" />
      <rect x="394" y="34" width="4" height="22" fill="#FFE082" />
      <rect x="382" y="43" width="28" height="4" fill="#FFE082" />
      <path d="M396 34 C390 26, 384 30, 392 34 M396 34 C402 26, 408 30, 400 34" fill="none" stroke="#FFE082" strokeWidth="2" />
      <rect x="415" y="40" width="22" height="16" rx="2.5" fill="#FF6A2E" />
      <rect x="424" y="40" width="4" height="16" fill="#FFF3DC" />
      <rect x="415" y="46" width="22" height="3.5" fill="#FFF3DC" />
      <rect x="358" y="42" width="19" height="14" rx="2.5" fill="#E8B84B" />
      <rect x="366" y="42" width="3.5" height="14" fill="#165039" />
    </svg>
  </Ui>;
}

function MainFloorScene() {
  return <Ui as="div" className="xmas-main-floor" aria-hidden="true">
    <svg viewBox="0 0 960 58" preserveAspectRatio="none">
      <path d="M0,38 Q220,18 460,36 T960,30 L960,58 L0,58 Z" fill="rgba(21,78,55,.06)" />
      <path d="M0,46 Q300,32 600,46 T960,42 L960,58 L0,58 Z" fill="rgba(21,78,55,.09)" />
    </svg>
  </Ui>;
}

function frame(session, inner, {
  image = 'ip-full',
  title = '圣诞快乐，一起把目标做成',
  text = '岁末把每一份小进展都装进礼物盒，目标从公司一路拆到每个人，实时汇总、暖心同行。'
} = {}) {
  return <Ui as="div" className="auth xmas-auth">
    <Ui as="aside" className="auth-brand xmas-brand">
      <GarlandLights />
      <SnowLayer flakes={BRAND_FLAKES} />
      <Ui as="div" className="xmas-brand-top">
        <Ui as="span" className="auth-logo xmas-logo">
          <Ui as="img" src="/assets/brand/guoqi-logo.webp" alt="锅气家族" width="170" height="43" />
          <HollySprig />
        </Ui>
        <Ui as="span" className="xmas-badge">
          <Ui as="span" className="xmas-badge-dot" aria-hidden="true" />
          {"2026 圣诞快乐"}
        </Ui>
      </Ui>
      <Ui as="div" className="xmas-ip-stage">
        <Ui as="span" className="xmas-halo" aria-hidden="true" />
        <Ui as="span" className="xmas-wreath-ring" aria-hidden="true" />
        <Ui as="span" className="xmas-bauble left" aria-hidden="true" />
        <Ui as="span" className="xmas-bauble right" aria-hidden="true" />
        <SparkleStar className="xmas-star s1" />
        <SparkleStar className="xmas-star s2" />
        <SparkleStar className="xmas-star s3" />
        <SparkleStar className="xmas-star s4" />
        <Ui as="div" className="auth-ip xmas-ip">
          <Ui as="img" src={`/assets/brand/${image}.webp`} alt="" width="260" height="264" />
        </Ui>
      </Ui>
      <Ui as="h2">{title}</Ui>
      <Ui as="p">{text}</Ui>
      <Ui as="ul" className="auth-points xmas-points">
        <Ui as="li">{icon('goal')}{"看得见：我和哪些公司目标有关"}</Ui>
        <Ui as="li">{icon('zap')}{"记得快：30 秒记一笔，自动汇总"}</Ui>
        <Ui as="li">{icon('sparkles')}{"长得出：好点子随手建成新路径"}</Ui>
      </Ui>
      <FloorScene />
    </Ui>
    <Ui as="main" className="auth-main xmas-main" id="main">
      <SnowLayer flakes={MAIN_FLAKES} light />
      <MainFloorScene />
      <ModeLinks session={session} />
      {inner}
    </Ui>
  </Ui>;
}

function CardDivider() {
  return <Ui as="div" className="xmas-card-divider" aria-hidden="true">
    <svg viewBox="0 0 24 24">
      <path fill="currentColor" d="M12 2l2.1 7.2L21 12l-6.9 2.8L12 22l-2.1-7.2L3 12l6.9-2.8z" />
    </svg>
  </Ui>;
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
  const returnHint = currentResultsHash() && <p className="hint" data-results-login="">{icon('lock')}{session.demo ? '选择身份' : '登录'}后将返回分享的目标成果页，只显示当前账号有权查看的内容。</p>;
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
      renderInto(app, frame(session, <Ui as="div" className="auth-card xmas-card wide">
        <Ui as="p" className="eyebrow">{icon('sparkles')}{"演示模式 · 所有人物和数字都是虚构的"}</Ui>
        <Ui as="h1">{"选一个身份，看看不同的人看到什么"}</Ui>
        {returnHint}
        <Ui as="p" className="muted">{"这家虚构公司有 63 位同事、5 个公司目标"}{live ? '；系统会每隔半分钟模拟一位同事更新进展，你可以观察页面实时“呼吸”' : ''}{"。"}</Ui>
        <Ui as="div" className="personas">{joinNodes(personas.map(p => <Ui as="button" type="button" className="persona" data-user={p.userId}>
          <Ui as="span" className="persona-tag">{esc(p.label)}</Ui><Ui as="b">{esc(p.name)}</Ui><Ui as="small">{esc(p.title || '')}{p.title && p.dept ? ' · ' : ''}{esc(p.dept || '')}</Ui><Ui as="span" className="persona-sum">{esc(p.summary)}</Ui>{icon('arrow-right', 'go')}</Ui>), '')}</Ui>
        <Ui as="p" className="form-error" role="alert" hidden={true} />
      </Ui>, {
        image: 'ip-happy',
        title: '圣诞快乐，欢迎体验目标共创台'
      }));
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
    renderInto(app, frame(session, <Ui as="form" className="auth-card xmas-card" noValidate>
      <Ui as="span" className="xmas-eyebrow"><Ui as="span" className="xmas-dot-red" aria-hidden="true" />{"圣诞暖心季 · 账号激活"}</Ui>
      <Ui as="h1">设置你的密码</Ui>
      <Ui as="p" className="muted">链接仅能使用一次，生成后 30 分钟内有效。</Ui>
      <Ui as="div" className="auth-body">
        {field('password', '新密码', { type: 'password', autoComplete: 'new-password', minLength: 10, maxLength: 128 })}
        {field('confirmPassword', '再次输入密码', { type: 'password', autoComplete: 'new-password', maxLength: 128 })}
        <Ui as="p" className="muted small">密码长度为 10 至 128 个字符。</Ui>
        <Ui as="p" className="form-error" role="alert" hidden />
      </Ui>
      <Ui as="button" type="submit" className="btn primary xmas-submit block">设置密码</Ui>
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
    renderInto(app, frame(session, <Ui as="form" className="auth-card xmas-card" data-join-form="" noValidate>
      <Ui as="span" className="xmas-eyebrow"><Ui as="span" className="xmas-dot-red" aria-hidden="true" />{"圣诞暖心季 · 团队入驻"}</Ui>
      <Ui as="h1">加入目标共创台</Ui>
      <Ui as="p" className="muted">填写团队群内的 6 位入驻码与本人信息，核验通过后即可进入工作台。</Ui>
      <Ui as="div" className="auth-body">
        {field('code', '6 位入驻码', { inputMode: 'numeric', maxLength: 6, placeholder: '请输入群内 6 位数字', autoComplete: 'one-time-code', autoFocus: true })}
        {field('name', '你的姓名', { maxLength: 30, placeholder: '与花名册一致的本人姓名', autoComplete: 'name' })}
        {field('phone', '手机号（11 位，作为登录账号）', { inputMode: 'tel', maxLength: 20, placeholder: '本人 11 位大陆手机号', autoComplete: 'tel' })}
        {field('password', '设置登录密码', { type: 'password', minLength: 10, maxLength: 128, placeholder: '10 至 128 个字符', autoComplete: 'new-password' })}
        {field('confirmPassword', '再次输入密码', { type: 'password', maxLength: 128, autoComplete: 'new-password' })}
        <Ui as="p" className="form-error" role="alert" hidden />
      </Ui>
      <Ui as="button" type="submit" className="btn primary xmas-submit block">核验并入驻</Ui>
      <Ui as="a" className="btn ghost block" href={location.pathname}>已有账号？返回登录</Ui>
    </Ui>));
    bindForm(app, '/api/account/join', result => {
      if (result?.pendingApproval) {
        renderInto(app, frame(session, <Ui as="div" className="auth-card xmas-card" data-join-pending="">
          <Ui as="span" className="xmas-eyebrow"><Ui as="span" className="xmas-dot-red" aria-hidden="true" />{"申请已收到"}</Ui>
          <Ui as="h1">入驻申请已提交</Ui>
          <Ui as="p" className="muted">等待管理员确认后，使用刚才填写的手机号和密码即可登录，无需重新设置。你的登录密码不会向管理员展示。</Ui>
          <Ui as="a" className="btn primary xmas-submit block" href={location.pathname}>返回登录页</Ui>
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
    renderInto(app, frame(session, <Ui as="form" className="auth-card xmas-card" noValidate>
      <Ui as="span" className="xmas-eyebrow"><Ui as="span" className="xmas-dot-red" aria-hidden="true" />{"圣诞特别版 · 首次配置"}</Ui>
      <Ui as="h1">设置公司负责人账号</Ui>
      <Ui as="p" className="muted">首次配置后，在设置里建立组织、开通成员账号并创建公司目标。正式数据从空白开始。</Ui>
      <Ui as="div" className="auth-body">
        {field('name', '你的姓名', { maxLength: 30, autoComplete: 'name' })}
        {field('phone', '手机号（登录账号）', { inputMode: 'tel', maxLength: 20, autoComplete: 'tel' })}
        {field('password', '登录密码', { type: 'password', minLength: 10, maxLength: 128, autoComplete: 'new-password' })}
        {field('confirmPassword', '再次输入密码', { type: 'password', maxLength: 128, autoComplete: 'new-password' })}
        {field('setupToken', '初始化凭证', { autoComplete: 'off', maxLength: 64 })}
        <Ui as="p" className="muted small">请向服务器管理员获取本机初始化凭证。密码为 10 至 128 个字符。</Ui>
        <Ui as="p" className="form-error" role="alert" hidden />
      </Ui>
      <Ui as="button" type="submit" className="btn primary xmas-submit block">开始使用</Ui>
    </Ui>));
    bindForm(app, '/api/setup', onAuthed, f => {
      if (f.password.value !== f.confirmPassword.value) throw new Error('两次输入的密码不一致。');
      return { name: f.name.value.trim(), phone: f.phone.value.trim(), password: f.password.value, setupToken: f.setupToken.value.trim() };
    });
    return;
  }
  renderInto(app, frame(session, <Ui as="form" className="auth-card xmas-card" noValidate>
    <Ui as="span" className="xmas-eyebrow"><Ui as="span" className="xmas-dot-red" aria-hidden="true" />{"圣诞特别版 · 暖心开跑"}</Ui>
    <Ui as="h1">登录目标共创台</Ui>
    <Ui as="p" className="muted">使用管理员为你开通的手机号和密码。</Ui>
    {returnHint}
    <Ui as="div" className="auth-body">
      {field('phone', '手机号', { inputMode: 'tel', autoComplete: 'username', maxLength: 20, autoFocus: true })}
      {field('password', '密码', { type: 'password', autoComplete: 'current-password', maxLength: 128 })}
      <Ui as="p" className="form-error" role="alert" hidden />
    </Ui>
    <Ui as="button" type="submit" className="btn primary xmas-submit block">登录</Ui>
    <CardDivider />
    <Ui as="p" className="muted small center">首次入驻可使用团队群内的统一入驻链接；忘记密码请联系管理员获取重置链接。</Ui>
  </Ui>));
  bindForm(app, '/api/login', onAuthed, f => ({ phone: f.phone.value.trim(), password: f.password.value }));
}
