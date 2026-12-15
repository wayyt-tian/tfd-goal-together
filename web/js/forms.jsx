import { Ui, joinNodes, renderInto } from "./react-runtime.jsx";
import { MentionInput, readMentionDraft } from "./mentions.jsx";
// 所有“动手”的操作单。原则：先问最少的问题，其余收在“更多设置”里；能推断的都替用户填好。
import { store, goal as getGoal, person, children, ancestors, mutate, isAdmin, teamSet, departmentName, setCheer, periodGoals, goalMatchesMonth } from "./store.js";
import { monthBounds, shiftMonth, progressDate, spansMonths } from './period.js';
import { post } from "./api.js";
import { esc, icon, sheet, toast, busy, fieldError, num, pct, plainUnit, avatar, statusChip, challengeChip, celebrate, confirmSheet, $, $$ } from "./ui.jsx";
import { uid, pickPeople, pickGoal } from "./pickers.jsx";
import { askCandidatesForGoal } from "./inline-checkin.jsx";

export { uid, pickPeople, pickGoal };

const navigate = hash => {
  if (location.hash !== hash) location.hash = hash;
};
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function ranges() {
  const [y, m, d] = store.today.split('-').map(Number);
  const today = new Date(y, m - 1, d);
  const monday = new Date(today);
  monday.setDate(d - (today.getDay() + 6) % 7);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const [periodYear, periodMonth] = store.month.split('-').map(Number);
  const q = Math.floor((periodMonth - 1) / 3);
  const month = monthBounds(store.month);
  const nextMonth = shiftMonth(store.month, 1);
  const next = nextMonth && monthBounds(nextMonth);
  const current = store.month === store.today.slice(0, 7);
  return {
    week: ['本周', ymd(monday), ymd(sunday)],
    month: [current ? '本月' : '所选月份', ...month],
    ...(next ? { next: [current ? '下个月' : '所选月的下月', ...next] } : {}),
    ...(next ? { pair: ['跨两个月', month[0], next[1]] } : {}),
    quarter: [current ? '本季度' : '所在季度', `${String(periodYear).padStart(4, '0')}-${String(q * 3 + 1).padStart(2, '0')}-01`, monthBounds(`${String(periodYear).padStart(4, '0')}-${String(q * 3 + 3).padStart(2, '0')}`)[1]]
  };
}
function personPill(id, {
  action = 'pick-owner',
  label = '换人'
} = {}) {
  const p = person(id);
  return <Ui as="span" className={"pill person-pill"}>{avatar(id, 'xs')}<Ui as="span">{esc(p.name)}{id === store.me.id ? '（我）' : ''}</Ui><Ui as="button" type={"button"} className={"link"} {...{
      [`data-${action}`]: true
    }}>{label}</Ui></Ui>;
}
function peopleChips(ids, attr = 'remove-member') {
  return joinNodes(ids.map(id => <Ui as="span" className={"pill"}>{avatar(id, 'xs')}<Ui as="span">{esc(person(id).name)}</Ui><Ui as="button" type={"button"} className={"icon-btn xs"} {...{
      [`data-${attr}`]: id
    }} aria-label={`移除 ${esc(person(id).name)}`}>{icon('x')}</Ui></Ui>), '');
}
function goalLine(g) {
  if (!g) return '';
  return <Ui as="span" className={"goal-line"}>{icon(g.kind === 'action' ? 'square-check-big' : 'target')}<Ui as="span">{esc(g.title)}</Ui></Ui>;
}
function showError(form, error) {
  fieldError(form, error.message || String(error));
}

// ---------- 新建目标 ----------
export function openNewGoal({
  parentId = null,
  ownerId = store.me.id,
  scope = null,
  kind = null
} = {}) {
  const r = ranges();
  const parent = parentId ? getGoal(parentId) : null;
  const state = {
    where: parent ? 'child' : scope === 'company' && isAdmin() ? 'company' : scope === 'personal' ? 'personal' : periodGoals().some(g => g.perms.child) ? 'child' : 'personal',
    parentId: parent?.id || null,
    kind: kind || (parent?.kind === 'action' ? 'action' : 'measure'),
    alignMode: 'rollup',
    challengeLevel: parent?.challengeLevel || 'committed',
    ownerId: isAdmin() || teamSet().has(ownerId) ? ownerId : store.me.id,
    memberIds: [],
    alignId: null,
    unit: parent?.unit || '万元',
    startDate: parent?.startDate || r.month[1],
    endDate: parent?.endDate || r.month[2]
  };
  const whereOptions = [['child', 'git-fork', '挂在一个目标下面', '分担上级数字，或做过程支撑'], ['personal', 'sprout', ownerId === store.me.id ? '我的自主目标' : '为团队成员发起', '可挂靠组织目标，不计入公司汇总'], ...(isAdmin() ? [['company', 'crown', '公司北极星目标', '最上层的公司目标，从这里往下拆']] : [])];
  const body = () => {
    const p = state.parentId ? getGoal(state.parentId) : null;
    const align = state.alignId ? getGoal(state.alignId) : null;
    const sameUnit = state.where === 'child' && p && p.kind === 'measure' && state.kind === 'measure' && p.unit === state.unit;
    const effectiveAlignMode = state.where === 'child' && p && p.kind === 'measure' && !sameUnit ? 'driver' : state.alignMode;
    return <>{"\n    "}<Ui as="label" className={"field"}><Ui as="span">{"想达成什么？"}</Ui><Ui as="input" name={"title"} maxLength={"60"} required={true} placeholder={"例如：抖音商城成交额、上线选品助手、大促蓄水加购率"} value={esc($('[name=title]', current?.dialog)?.value || '')} autoFocus={true} /></Ui>{"\n    "}<Ui as="div" className={"field"}><Ui as="span">{"放在哪里"}</Ui><Ui as="div" className={"choice-row"}>{joinNodes(whereOptions.map(([key, ic, label, hint]) => <>{"\n      "}<Ui as="button" type={"button"} className={`choice${state.where === key ? ' on' : ''}`} data-where={key} aria-pressed={state.where === key}>{icon(ic)}<Ui as="b">{label}</Ui><Ui as="small">{hint}</Ui></Ui></>), '')}</Ui>{"\n      "}{state.where === 'child' ? <Ui as="div" className={"picked"}>{p ? <>{goalLine(p)}<Ui as="button" type={"button"} className={"link"} data-pick-parent={""}>{"换一个"}</Ui></> : <Ui as="button" type={"button"} className={"btn soft"} data-pick-parent={""}>{icon('git-fork')}{"选择上一级目标"}</Ui>}</Ui> : ''}{"\n      "}{state.where === 'personal' ? <Ui as="div" className={"picked"}>{align ? <><Ui as="span" className={"muted"}>{"挂靠到"}</Ui>{goalLine(align)}<Ui as="button" type={"button"} className={"link"} data-pick-align={""}>{"换一个"}</Ui><Ui as="button" type={"button"} className={"link"} data-clear-align={""}>{"不挂靠"}</Ui></> : <Ui as="button" type={"button"} className={"btn soft"} data-pick-align={""}>{icon('link-2')}{"挂靠到一个组织目标（可选）"}</Ui>}</Ui> : ''}{"\n    "}</Ui>{"\n    "}<Ui as="div" className={"field"}><Ui as="span">{"怎么算完成"}</Ui><Ui as="div" className={"choice-row two"}>{"\n      "}<Ui as="button" type={"button"} className={`choice${state.kind === 'measure' ? ' on' : ''}`} data-kind={"measure"} aria-pressed={state.kind === 'measure'}>{icon('target')}<Ui as="b">{"有一个数字"}</Ui><Ui as="small">{"例如 120 万元、5000 人"}</Ui></Ui>{"\n      "}<Ui as="button" type={"button"} className={`choice${state.kind === 'action' ? ' on' : ''}`} data-kind={"action"} aria-pressed={state.kind === 'action'}>{icon('square-check-big')}<Ui as="b">{"做完就行"}</Ui><Ui as="small">{"例如 上线工具、完成改版"}</Ui></Ui></Ui>{"\n      "}{state.kind === 'measure' ? <><Ui as="div" className={"inline-fields"}><Ui as="label" className={"field slim"}><Ui as="span">{"目标值"}</Ui><Ui as="input" name={"target"} type={"number"} inputMode={"decimal"} min={"0"} step={"any"} placeholder={"120"} value={esc($('[name=target]', current?.dialog)?.value || '')} /></Ui>{"\n        "}<Ui as="label" className={"field slim"}><Ui as="span">{"单位"}</Ui><Ui as="input" name={"unit"} maxLength={"8"} value={esc(state.unit)} list={"unit-list"} /><Ui as="datalist" id={"unit-list"}><Ui as="option">{"万元"}</Ui><Ui as="option">{"个"}</Ui><Ui as="option">{"场"}</Ui><Ui as="option">{"人"}</Ui><Ui as="option">{"%"}</Ui><Ui as="option">{"篇"}</Ui><Ui as="option">{"单"}</Ui></Ui></Ui></Ui></> : ''}{"\n      "}{sameUnit ? <Ui as="div" className={"align-mode-box"}><Ui as="span" className={"sub-field-label"}>{"进度怎么和上级目标算？"}</Ui><Ui as="div" className={"chips align-chips"}><Ui as="button" type={"button"} className={`chip-btn${effectiveAlignMode === 'rollup' ? ' on' : ''}`} data-align-mode={"rollup"} aria-pressed={effectiveAlignMode === 'rollup'}>{icon('arrow-up-right')}{"计入上级总额"}</Ui><Ui as="button" type={"button"} className={`chip-btn${effectiveAlignMode === 'driver' ? ' on' : ''}`} data-align-mode={"driver"} aria-pressed={effectiveAlignMode === 'driver'}>{icon('compass')}{"支撑指标（不累加进上级）"}</Ui></Ui><Ui as="small" className={"muted"}>{effectiveAlignMode === 'rollup' ? `记进展时会自动加进「${esc(p.title)}」的总数里。` : `只单独看这项自己的完成率，数字不会加进「${esc(p.title)}」。`}</Ui></Ui> : state.where === 'child' && p && p.kind === 'measure' ? <Ui as="p" className={"hint"}>{icon('compass')}{state.kind === 'action' ? `作为关键动作推进，完成后单独显示，不影响「${esc(p.title)}」的${esc(p.unit)}总数。` : `单位与上级（${esc(p.unit)}）不同，将作为「支撑指标」单独看完成率，不加进上级总额。`}</Ui> : ''}{"\n    "}</Ui>{"\n    "}<Ui as="div" className={"field"}><Ui as="span">{"目标属性"}</Ui><Ui as="div" className={"chips"}>{"\n      "}<Ui as="button" type={"button"} className={`chip-btn${state.challengeLevel === 'committed' ? ' on' : ''}`} data-challenge={"committed"} aria-pressed={state.challengeLevel === 'committed'}>{icon('flag')}{"底线承诺（稳健必达）"}</Ui>{"\n      "}<Ui as="button" type={"button"} className={`chip-btn${state.challengeLevel === 'stretch' ? ' on' : ''}`} data-challenge={"stretch"} aria-pressed={state.challengeLevel === 'stretch'}>{icon('zap')}{"挑战突破（冲刺高目标）"}</Ui>{"\n    "}</Ui></Ui>{"\n    "}<Ui as="div" className={"field"}><Ui as="span">{"谁负责"}</Ui>{personPill(state.ownerId)}</Ui>{"\n    "}<Ui as="details" className={"more"} open={!!state.memberIds.length}><Ui as="summary">{icon('chevron-down')}<span data-range-display="">{state.startDate} 至 {state.endDate}</span> · 调整周期、协作与说明</Ui>{"\n      "}<Ui as="label" className={"field"}><Ui as="span">{"护栏要求（可选）"}</Ui><Ui as="input" name={"guardrail"} maxLength={"120"} placeholder={"例如：净投产比 ≥ 2.8，签收退货率 ≤ 12%"} value={esc($('[name=guardrail]', current?.dialog)?.value || '')} /></Ui>{"\n      "}<Ui as="div" className={"field"}><Ui as="span">{"一起做的人"}</Ui><Ui as="div" className={"pills"}>{peopleChips(state.memberIds)}<Ui as="button" type={"button"} className={"btn soft sm"} data-add-members={""}>{icon('user-plus')}{"邀请协作者"}</Ui></Ui></Ui>{"\n      "}<Ui as="div" className={"field"}><Ui as="span">目标周期</Ui><small className="muted">跨月完成可直接延长结束日期，进展持续累计。每月重新计数可在主目标详情复用到新月份。</small><Ui as="div" className={"chips"}>{joinNodes(Object.entries(r).map(([key, [label, s, e]]) => <Ui as="button" type={"button"} className={`chip-btn${state.startDate === s && state.endDate === e ? ' on' : ''}`} data-range={key}>{label}</Ui>), '')}</Ui>{"\n        "}<Ui as="div" className={"inline-fields"}><Ui as="label" className={"field slim"}><Ui as="span">{"开始"}</Ui><Ui as="input" type={"date"} name={"startDate"} value={state.startDate} /></Ui><Ui as="label" className={"field slim"}><Ui as="span">{"结束"}</Ui><Ui as="input" type={"date"} name={"endDate"} value={state.endDate} /></Ui></Ui></Ui>{"\n      "}<Ui as="label" className={"field"}><Ui as="span">{"说明（可选）"}</Ui><Ui as="textarea" name={"note"} rows={"2"} maxLength={"500"} placeholder={"口径、关键路径或想法，一两句话就好"}>{esc($('[name=note]', current?.dialog)?.value || '')}</Ui></Ui>{"\n    "}</Ui></>;
  };
  let current = null;
  const rerender = () => {
    const open = $('details.more', current.dialog)?.open;
    renderInto($('.sheet-body', current.dialog), body());
    if (open) $('details.more', current.dialog).open = true;
  };
  current = sheet({
    title: parent ? `在「${esc(parent.title)}」下面加一项` : '新建一个目标',
    subtitle: state.ownerId === store.me.id ? '创建后，相关同事会实时看到' : '为' + person(state.ownerId).name + '发起，负责人可以在「我的」查看',
    body: body(),
    footer: <><Ui as="button" type={"button"} className={"btn ghost"} data-close={""}>{"取消"}</Ui><Ui as="button" type={"submit"} className={"btn primary"} data-submit={""}>{icon('sparkles')}{"创建"}</Ui></>,
    onMount: (dialog, close) => {
      dialog.addEventListener('input', event => {
        if (['startDate','endDate'].includes(event.target.name)) {
          state[event.target.name] = event.target.value;
          const rangeLabel = $('[data-range-display]', dialog);
          rangeLabel.textContent = state.startDate + ' 至 ' + state.endDate;
          for (const chip of $$('[data-range]', dialog)) {
            const [, start, end] = r[chip.dataset.range];
            chip.classList.toggle('on', state.startDate === start && state.endDate === end);
          }
        }
        if (event.target.name === 'unit') {
          const val = event.target.value.trim();
          if (val !== state.unit) {
            state.unit = val;
            const p = state.parentId ? getGoal(state.parentId) : null;
            if (p && p.kind === 'measure') {
              const titleVal = $('[name=title]', dialog)?.value || '';
              const targetVal = $('[name=target]', dialog)?.value || '';
              rerender();
              if ($('[name=title]', dialog)) $('[name=title]', dialog).value = titleVal;
              if ($('[name=target]', dialog)) $('[name=target]', dialog).value = targetVal;
              $('[name=unit]', dialog)?.focus();
            }
          }
        }
      });
      dialog.addEventListener('click', async event => {
        const t = event.target;
        const capture = () => {
          state.unit = $('[name=unit]', dialog)?.value || state.unit;
          state.startDate = $('[name=startDate]', dialog)?.value || state.startDate;
          state.endDate = $('[name=endDate]', dialog)?.value || state.endDate;
        };
        if (t.closest('[data-where]')) {
          capture();
          state.where = t.closest('[data-where]').dataset.where;
          if (state.where !== 'personal') state.alignId = null;
          if (state.where === 'personal' && !isAdmin() && state.ownerId !== store.me.id && !teamSet().has(state.ownerId)) state.ownerId = store.me.id;
          rerender();
        } else if (t.closest('[data-kind]')) {
          capture();
          state.kind = t.closest('[data-kind]').dataset.kind;
          rerender();
        } else if (t.closest('[data-align-mode]')) {
          capture();
          state.alignMode = t.closest('[data-align-mode]').dataset.alignMode;
          rerender();
        } else if (t.closest('[data-challenge]')) {
          capture();
          state.challengeLevel = t.closest('[data-challenge]').dataset.challenge;
          rerender();
        } else if (t.closest('[data-pick-parent]')) {
          capture();
          const id = await pickGoal({});
          if (id) {
            const p = getGoal(id);
            state.parentId = id;
            state.startDate = p.startDate;
            state.endDate = p.endDate;
            if (p.kind === 'measure') state.unit = p.unit;
          }
          rerender();
        } else if (t.closest('[data-pick-align]')) {
          capture();
          const id = await pickGoal({
            title: '挂靠到哪个组织目标？',
            test: x => x.scope === 'company',
            hint: '挂靠后，这个目标会出现在组织目标的“挂靠的自主目标”里'
          });
          if (id) state.alignId = id;
          rerender();
        } else if (t.closest('[data-clear-align]')) {
          capture();
          state.alignId = null;
          rerender();
        } else if (t.closest('[data-pick-owner]')) {
          capture();
          const only = state.where === 'personal' && !isAdmin() ? new Set([store.me.id, ...teamSet()]) : null;
          const ids = await pickPeople({
            title: '谁来负责？',
            only,
            goalId: state.parentId,
            hint: state.where === 'personal' ? '自主目标可以给自己，或给你团队里的同事' : '负责人会在“我的”页面看到它'
          });
          if (ids) {
            state.ownerId = ids[0];
            state.memberIds = state.memberIds.filter(id => id !== state.ownerId);
          }
          rerender();
        } else if (t.closest('[data-add-members]')) {
          capture();
          const ids = await pickPeople({
            title: '邀请谁一起做？',
            multiple: true,
            selected: state.memberIds,
            exclude: [state.ownerId],
            goalId: state.parentId
          });
          if (ids) state.memberIds = ids;
          rerender();
        } else if (t.closest('[data-remove-member]')) {
          capture();
          state.memberIds = state.memberIds.filter(id => id !== Number(t.closest('[data-remove-member]').dataset.removeMember));
          rerender();
        } else if (t.closest('[data-range]')) {
          const [, s, e] = r[t.closest('[data-range]').dataset.range];
          capture();
          state.startDate = s;
          state.endDate = e;
          rerender();
        }
      });
      dialog.querySelector('form').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget,
          button = $('[data-submit]', dialog);
        const title = $('[name=title]', dialog).value.trim();
        if (!$('[name=startDate]', dialog).value || !$('[name=endDate]', dialog).value) return fieldError(form, '请填写完整的目标周期。');
        if (!title) return fieldError(form, '先给目标起个名字吧。');
        if (state.where === 'child' && !state.parentId) return fieldError(form, '请选择要挂在哪个目标下面。');
        const p = state.where === 'child' && state.parentId ? getGoal(state.parentId) : null;
        const unitVal = state.kind === 'measure' ? $('[name=unit]', dialog).value.trim() : '';
        const sameUnit = p && p.kind === 'measure' && state.kind === 'measure' && p.unit === unitVal;
        const payload = {
          id: uid('g').join(''),
          title,
          kind: state.kind,
          challengeLevel: state.challengeLevel,
          guardrail: $('[name=guardrail]', dialog)?.value || '',
          ownerId: state.ownerId,
          memberIds: state.memberIds,
          note: $('[name=note]', dialog)?.value || '',
          startDate: $('[name=startDate]', dialog)?.value || state.startDate,
          endDate: $('[name=endDate]', dialog)?.value || state.endDate
        };
        if (state.kind === 'measure') {
          const target = $('[name=target]', dialog).value;
          if (target === '') return fieldError(form, '有数字的目标需要填一个目标值。');
          payload.target = Number(target);
          payload.unit = unitVal;
        }
        if (state.where === 'child') {
          payload.parentId = state.parentId;
          payload.alignMode = p && p.kind === 'measure' && !sameUnit ? 'driver' : state.alignMode;
        } else {
          payload.scope = state.where === 'company' ? 'company' : 'personal';
          if (state.alignId) payload.alignId = state.alignId;
        }
        busy(button);
        try {
          const result = await mutate('POST', '/api/goals', payload);
          close('ok');
          toast('建好了，相关同事会实时看到');
          navigate('#/g/' + (state.where === 'child' && parent ? parent.id : result.id));
        } catch (error) {
          showError(form, error);
          busy(button, false);
        }
      });
    }
  });
}

// ---------- 记一笔（支持双轨信心与阻塞求援） ----------
const SIGNALS = [
  ['ok', 'high', 'smile', '有把握（顺利）'],
  ['watch', 'medium', 'hourglass', '需盯紧（稍慢）'],
  ['help', 'low', 'life-buoy', '遇阻碍（需要支持）']
];
export function openCheckin(goalId, {
  comment = false,
  replyTo = null
} = {}) {
  const g = getGoal(goalId);
  if (!g) return;
  const canValue = g.perms.checkin && !comment;
  const defaultDate = progressDate(g, store.month, store.today);
  const chooseDate = defaultDate && defaultDate.slice(0, 7) !== store.month;
  const showDate = chooseDate || spansMonths(g) || defaultDate !== store.today;
  const recordId = uid('c').join('');
  const isLeafAction = g.kind === 'action' && !children(g.id).length;
  const hasMeasureKids = children(g.id).some(c => c.kind === 'measure' && c.unit === g.unit && c.alignMode !== 'driver');
  const helpers = askCandidatesForGoal(g);
  let signal = null;
  let confidence = null;
  const preview = value => {
    if (g.kind !== 'measure' || value === '' || Number.isNaN(Number(value))) return '';
    const total = (g.stat.value || 0) + Number(value);
    const done = g.target > 0 && total >= g.target && (g.stat.value || 0) < g.target;
    return <Ui as="div" className={`preview${done ? ' done' : ''}`}>{icon(done ? 'party-popper' : 'trending-up')}{"记完后："}{num(g.stat.value)}{" → "}<Ui as="b">{num(total)}</Ui>{" "}{esc(g.unit)}{g.target > 0 ? <>{" · 完成 "}<Ui as="b">{pct(total / g.target)}</Ui></> : ''}{done ? ' · 达成啦！' : ''}</Ui>;
  };
  const body = canValue ? <>{"\n    "}<Ui as="div" className={"goal-mini"}>{statusChip(g.stat)}{challengeChip(g, { small: true })}<Ui as="span">{g.kind === 'measure' ? <>{"现在 "}<Ui as="b">{num(g.stat.value)}</Ui>{" / "}{num(g.target)}{" "}{esc(g.unit)}</> : g.doneAt ? '已经标记完成' : children(g.id).length ? `${g.stat.leaf.done} / ${g.stat.leaf.total} 项完成` : '做完就行'}</Ui></Ui>{"\n    "}{g.kind === 'measure' ? <><Ui as="label" className={"field big"}><Ui as="span">{"这次新增多少？"}</Ui><Ui as="div" className={"num-input"}><Ui as="input" name={"value"} type={"number"} inputMode={"decimal"} step={"any"} disabled={!defaultDate} placeholder={defaultDate ? "0" : "尚未开始"} autoFocus={true} /><Ui as="em">{esc(g.unit)}</Ui></Ui>{"\n      "}<Ui as="small" className={"muted"}>{"填这次新增的量，系统帮你累加"}{hasMeasureKids ? '；下面成员的同单位进展会自动汇总，不用重复填' : ''}{"。冲减或退款可以填负数。"}</Ui></Ui><Ui as="div" data-preview={""} /></> : ''}{"\n    "}{isLeafAction && !g.doneAt ? <Ui as="label" className={"toggle-card"}><Ui as="input" type={"checkbox"} name={"done"} /><Ui as="span">{icon('circle-check')}<Ui as="b">{"已经做完了"}</Ui><Ui as="small">{"勾选后标记完成，会出现在动态里"}</Ui></Ui></Ui> : ''}{"\n    "}<Ui as="label" className={"field"}><Ui as="span">{"一句话说说（可选）"}</Ui><MentionInput goalId={g.id} rows={2} placeholder={g.kind === 'measure' ? '例如：双 11 返场直播转化不错，输入 @ 提醒同事' : '例如：联调完成，输入 @ 提醒同事'} /></Ui>{"\n    "}<Ui as="div" className={"field"}><Ui as="span">{"周度信心与风险披露（可不选）"}</Ui><Ui as="div" className={"chips signal"}>{joinNodes(SIGNALS.map(([sigKey, confKey, ic, label]) => <Ui as="button" type={"button"} className={`chip-btn sig-${sigKey}`} data-signal={sigKey} data-confidence={confKey} aria-pressed={"false"}>{icon(ic)}{label}</Ui>), '')}</Ui>{"\n      "}<Ui as="small" className={"muted"}>{"蓄水期进度未释放但节奏正常可选“有把握”；遇到卡点选“遇阻碍”，自动置顶提醒上级与求助同事。"}</Ui></Ui>{"\n    "}<Ui as="div" className={"blocker-fields"} data-blocker-box={""} hidden={true}>{"\n      "}<Ui as="label" className={"field slim"}><Ui as="span">{"当前卡点（选填）"}</Ui><Ui as="input" name={"blocker"} maxLength={"200"} placeholder={"例如：主推品断货、排期冲突、需跨部门资源支持"} /></Ui>{"\n      "}{helpers.length ? <Ui as="label" className={"field slim"}><Ui as="span">{"请求谁协助（选填）"}</Ui><Ui as="select" name={"askUserId"}><Ui as="option" value={""}>{"默认通知目标负责人 / 直属上级"}</Ui>{joinNodes(helpers.map(h => <Ui as="option" value={h.id}>{esc(h.label)}</Ui>), '')}</Ui></Ui> : ''}{"\n    "}</Ui>{"\n    "}{defaultDate ? <Ui as="details" className="more" open={showDate}><Ui as="summary">{icon('calendar')}{chooseDate ? '所选月份暂无可填报日期，补记时请选择实际发生日' : showDate ? '按实际发生日期归入对应月份' : '日期：今天（补记以前的可以改）'}</Ui><Ui as="label" className="field slim"><Ui as="span">这笔进展发生在</Ui><Ui as="input" type="date" name="date" value={chooseDate ? "" : defaultDate} min={g.startDate} max={store.today < g.endDate ? store.today : g.endDate} /></Ui></Ui> : <p className="hint">目标从 {g.startDate} 开始，届时可记录进展。现在可以留言沟通。</p>}</> : <><Ui as="p" className={"muted"}>{g.perms.checkin ? '' : '进展数字由负责人和协作者更新。'}{"给大家留一句话吧——鼓励、建议或者能提供的支持。"}</Ui>{"\n    "}<Ui as="label" className={"field"}><Ui as="span">{"留言"}</Ui><MentionInput goalId={g.id} rows={3} placeholder={"写一句话，输入 @ 提醒同事"} autoFocus /></Ui></>;
  sheet({
    title: canValue ? '记一笔' : '说一句',
    subtitle: esc(g.title),
    body,
    footer: <><Ui as="button" type={"button"} className={"btn ghost"} data-close={""}>{"取消"}</Ui><Ui as="button" type={"submit"} className={"btn primary"} data-submit={""}>{icon('send')}{canValue ? '记下来' : '发送'}</Ui></>,
    onMount: (dialog, close) => {
      const value = $('[name=value]', dialog);
      const blockerBox = $('[data-blocker-box]', dialog);
      value?.addEventListener('input', () => {
        renderInto($('[data-preview]', dialog), preview(value.value));
      });
      dialog.addEventListener('click', event => {
        const b = event.target.closest('[data-signal]');
        if (!b) return;
        const same = signal === b.dataset.signal;
        signal = same ? null : b.dataset.signal;
        confidence = same ? null : b.dataset.confidence;
        $$('[data-signal]', dialog).forEach(x => {
          x.classList.toggle('on', x.dataset.signal === signal);
          x.setAttribute('aria-pressed', x.dataset.signal === signal);
        });
        if (blockerBox) blockerBox.hidden = signal !== 'help';
      });
      dialog.querySelector('form').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget,
          button = $('[data-submit]', dialog);
        const { note, mentions } = readMentionDraft(form);
        const done = $('[name=done]', dialog)?.checked;
        const raw = value?.value ?? '';
        const blockerVal = signal === 'help' ? $('[name=blocker]', dialog)?.value.trim() || '' : '';
        const askVal = signal === 'help' && $('[name=askUserId]', dialog)?.value ? Number($('[name=askUserId]', dialog).value) : null;
        if (!note && raw === '' && !signal && !done) return fieldError(form, canValue ? '填一个数字、写一句话，或者选一个信心状态都可以。' : '写一句话再发送吧。');
        const date = raw !== '' || signal ? $('[name=date]', dialog)?.value : store.today;
        if (!date) return fieldError(form, defaultDate ? '请选择进展实际发生的日期。' : '目标尚未开始，可以先留言沟通。');
        if (raw !== '' && Number(raw) < 0 && !note) return fieldError(form, '冲减或退款请写一句原因，方便以后核对。');
        busy(button);
        try {
          if (done) await mutate('POST', `/api/goals/${g.id}/done`, {
            done: true,
            note: mentions.length ? '' : note
          });
          if (raw !== '' || signal || blockerVal || askVal || note && (!done || mentions.length)) await mutate('POST', `/api/goals/${g.id}/checkins`, {
            id: recordId,
            value: raw === '' ? null : Number(raw),
            note,
            mentions,
            replyTo,
            signal,
            confidence,
            blocker: blockerVal,
            askUserId: askVal,
            date
          });
          close('ok');
          const fresh = getGoal(g.id);
          if (fresh?.stat?.status === 'done' && g.stat.status !== 'done') celebrate(`「${esc(g.title)}」达成啦！`);else toast(canValue ? '记好了，进度与信心状态已同步' : '留言已发送');
        } catch (error) {
          showError(form, error);
          busy(button, false);
        }
      });
    }
  });
}

// ---------- 拆给成员 ----------
export function openSplit(goalId) {
  const g = getGoal(goalId);
  if (!g) return;
  const measure = g.kind === 'measure';
  const existing = new Set(children(g.id).map(c => c.ownerId));
  let rows = [];
  let splitChallenge = g.challengeLevel || 'committed';
  const assigned = () => (g.stat.assigned || 0) + rows.reduce((s, r) => s + (Number(r.target) || 0), 0);
  const summary = () => {
    if (!measure) return <Ui as="p" className={"muted"}>{"每位成员会得到一项“做完就行”的子目标。"}</Ui>;
    const total = assigned(),
      gap = (g.target || 0) - total;
    if (!rows.length) return gap > 1e-9 ? <Ui as="div" className={"split-sum left"}>{icon('hourglass')}{"还有 "}<Ui as="b">{num(gap)}</Ui>{" "}{esc(g.unit)}{" 没分出去，选好成员后可以一键平均分。"}</Ui> : <Ui as="div" className={"split-sum even"}>{icon('circle-check')}{"目标已经全部拆出去了。再拆给成员也可以，合计会超过目标，相当于给团队留了冲刺空间。"}</Ui>;
    return <Ui as="div" className={`split-sum ${gap < -1e-9 ? 'over' : gap > 1e-9 ? 'left' : 'even'}`}>{icon(gap < -1e-9 ? 'info' : gap > 1e-9 ? 'hourglass' : 'circle-check')}{"\n      合计已分配 "}<Ui as="b">{num(total)}</Ui>{" / "}{num(g.target)}{" "}{esc(g.unit)}{"，"}{gap > 1e-9 ? <>{"还有 "}<Ui as="b">{num(gap)}</Ui>{" "}{esc(g.unit)}{" 没分出去"}</> : gap < -1e-9 ? <>{"多分了 "}<Ui as="b">{num(-gap)}</Ui>{" "}{esc(g.unit)}{"（可以，相当于给团队留了冲刺空间）"}</> : '刚好分完'}</Ui>;
  };
  const rowHtml = () => rows.length ? joinNodes(rows.map((r, i) => <Ui as="div" className={"split-row"} data-row={i}>{avatar(r.ownerId, 'sm')}<Ui as="b" className={"grow"}>{esc(person(r.ownerId).name)}{existing.has(r.ownerId) ? <Ui as="small" className={"muted"}>{"（已负责一项，会再加一项）"}</Ui> : ''}</Ui>{"\n      "}{measure ? <Ui as="label" className={"num-input sm"}><Ui as="input" type={"number"} inputMode={"decimal"} step={"any"} min={"0"} data-target={i} value={r.target} aria-label={`${esc(person(r.ownerId).name)} 的份额`} /><Ui as="em">{esc(g.unit)}</Ui></Ui> : ''}{"\n      "}<Ui as="input" className={"title-input"} data-title={i} maxLength={"60"} placeholder={`名称（默认：${esc(person(r.ownerId).name)} · ${esc(g.title)}）`} value={esc(r.title)} aria-label={"子目标名称"} />{"\n      "}<Ui as="button" type={"button"} className={"icon-btn"} data-drop={i} aria-label={"移除"}>{icon('x')}</Ui></Ui>), '') : <Ui as="p" className={"muted center pad"}>{icon('users')}<Ui as="br" />{"先选择要拆给哪些成员"}</Ui>;
  const body = () => <><Ui as="div" className={"goal-mini"}>{icon('git-fork')}<Ui as="span">{"从「"}{esc(g.title)}{"」拆出"}{measure ? `，目标 ${num(g.target)} ${esc(g.unit)}${g.stat.childCount ? `，已有 ${g.stat.childCount} 条路径分走 ${num(g.stat.assigned || 0)}` : ''}` : ''}</Ui></Ui>{"\n    "}<Ui as="div" data-rows={""}>{rowHtml()}</Ui>{"\n    "}<Ui as="div" className={"split-tools"}><Ui as="button" type={"button"} className={"btn soft"} data-add={""}>{icon('user-plus')}{"选择成员"}</Ui>{measure && rows.length ? <Ui as="button" type={"button"} className={"btn ghost"} data-even={""}>{icon('split')}{"把剩余平均分"}</Ui> : ''}{rows.length ? <Ui as="button" type={"button"} className={`chip-btn${splitChallenge === 'stretch' ? ' on' : ''}`} data-split-stretch={""} aria-pressed={splitChallenge === 'stretch'}>{icon('zap')}{splitChallenge === 'stretch' ? '挑战突破目标' : '设为挑战突破'}</Ui> : ''}</Ui>{"\n    "}<Ui as="div" data-sum={""}>{summary()}</Ui></>;
  sheet({
    title: '拆给成员',
    subtitle: '每人一项，进展会自动汇总回来',
    wide: true,
    body: body(),
    footer: <><Ui as="button" type={"button"} className={"btn ghost"} data-close={""}>{"取消"}</Ui><Ui as="button" type={"submit"} className={"btn primary"} data-submit={""}>{icon('git-fork')}{"确认拆解"}</Ui></>,
    onMount: (dialog, close) => {
      const redraw = () => {
        renderInto($('.sheet-body', dialog), body());
      };
      dialog.addEventListener('input', e => {
        if (e.target.dataset.target !== undefined) {
          rows[Number(e.target.dataset.target)].target = e.target.value;
          renderInto($('[data-sum]', dialog), summary());
        }
        if (e.target.dataset.title !== undefined) rows[Number(e.target.dataset.title)].title = e.target.value;
      });
      dialog.addEventListener('click', async e => {
        if (e.target.closest('[data-add]')) {
          const ids = await pickPeople({
            title: '拆给哪些成员？',
            multiple: true,
            selected: rows.map(r => r.ownerId),
            goalId: g.id
          });
          if (ids) {
            const keep = rows.filter(r => ids.includes(r.ownerId));
            rows = [...keep, ...ids.filter(id => !keep.some(r => r.ownerId === id)).map(id => ({
              ownerId: id,
              target: '',
              title: ''
            }))];
            redraw();
          }
        }
        if (e.target.closest('[data-split-stretch]')) {
          splitChallenge = splitChallenge === 'stretch' ? 'committed' : 'stretch';
          redraw();
        }
        const drop = e.target.closest('[data-drop]');
        if (drop) {
          rows.splice(Number(drop.dataset.drop), 1);
          redraw();
        }
        if (e.target.closest('[data-even]')) {
          const blank = rows.filter(r => r.target === '' || Number(r.target) === 0);
          const left = (g.target || 0) - (g.stat.assigned || 0) - rows.filter(r => !blank.includes(r)).reduce((s, r) => s + Number(r.target || 0), 0);
          const each = Math.max(0, Math.floor(left / Math.max(1, blank.length) * 100) / 100);
          blank.forEach(r => {
            r.target = String(each);
          });
          redraw();
        }
      });
      dialog.querySelector('form').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget,
          button = $('[data-submit]', dialog);
        if (!rows.length) return fieldError(form, '先选择要拆给哪些成员。');
        if (measure && rows.some(r => r.target === '')) return fieldError(form, '给每位成员填一个份额（可以是 0）。');
        busy(button);
        try {
          await mutate('POST', `/api/goals/${g.id}/split`, {
            items: rows.map(r => ({
              ownerId: r.ownerId,
              target: measure ? Number(r.target) : undefined,
              title: r.title,
              challengeLevel: splitChallenge,
              allowSecond: existing.has(r.ownerId)
            }))
          });
          close('ok');
          toast(`已拆给 ${rows.length} 位成员，他们会马上在“我的”里看到`);
        } catch (error) {
          showError(form, error);
          busy(button, false);
        }
      });
    }
  });
}

// ---------- 编辑 ----------
export function openEdit(goalId) {
  const g = getGoal(goalId);
  if (!g) return;
  const parent = g.parentId ? getGoal(g.parentId) : null;
  const state = {
    ownerId: g.ownerId,
    memberIds: [...g.memberIds],
    alignId: g.alignId,
    alignMode: g.alignMode || 'rollup',
    challengeLevel: g.challengeLevel || 'committed'
  };
  const isPersonalRoot = g.scope === 'personal' && !g.parentId;
  const body = () => {
    const align = state.alignId ? getGoal(state.alignId) : null;
    const unitVal = $('[name=unit]', cur?.dialog)?.value ?? g.unit;
    const sameUnit = parent && parent.kind === 'measure' && g.kind === 'measure' && parent.unit === unitVal;
    return <>{"\n    "}<Ui as="label" className={"field"}><Ui as="span">{"名称"}</Ui><Ui as="input" name={"title"} maxLength={"60"} value={esc($('[name=title]', cur?.dialog)?.value ?? g.title)} /></Ui>{"\n    "}{g.perms.core ? <Ui as="div" className={"field"}><Ui as="span">{"所属上级路径"}</Ui><Ui as="div" className={"picked move-entry-bar"}>{parent ? goalLine(parent) : <Ui as="span" className={"goal-line"}>{icon(g.scope === 'company' ? 'crown' : 'sprout')}<Ui as="span">{g.scope === 'company' ? '公司顶层目标' : '独立自主目标'}</Ui></Ui>}<Ui as="button" type={"button"} className={"link"} data-open-move={""}>{icon('folder-tree')}{"调整路径"}</Ui></Ui></Ui> : ''}{"\n    "}{g.kind === 'measure' ? <><Ui as="div" className={"inline-fields"}><Ui as="label" className={"field slim"}><Ui as="span">{"目标值"}</Ui><Ui as="input" name={"target"} type={"number"} step={"any"} min={"0"} value={$('[name=target]', cur?.dialog)?.value ?? g.target} disabled={!g.perms.core} /></Ui>{"\n      "}<Ui as="label" className={"field slim"}><Ui as="span">{"单位"}</Ui><Ui as="input" name={"unit"} maxLength={"8"} value={esc(unitVal)} disabled={!g.perms.core} /></Ui></Ui>{"\n      "}{g.perms.core ? '' : <Ui as="p" className={"hint"}>{icon('lock')}{"目标值和单位由分配这个目标的人调整；有想法可以在进展里说明。"}</Ui>}</> : ''}{"\n    "}{sameUnit ? <Ui as="div" className={"field"}><Ui as="span">{"进度怎么和上级目标算？"}</Ui><Ui as="div" className={"chips"}><Ui as="button" type={"button"} className={`chip-btn${state.alignMode === 'rollup' ? ' on' : ''}`} data-align-mode={"rollup"} aria-pressed={state.alignMode === 'rollup'}>{icon('arrow-up-right')}{"计入上级总额"}</Ui><Ui as="button" type={"button"} className={`chip-btn${state.alignMode === 'driver' ? ' on' : ''}`} data-align-mode={"driver"} aria-pressed={state.alignMode === 'driver'}>{icon('compass')}{"支撑指标（不累加进上级）"}</Ui></Ui><Ui as="small" className={"muted"}>{state.alignMode === 'rollup' ? `进展数字会自动加进「${esc(parent.title)}」的总数。` : `只单独看这项自己的完成率，数字不会加进「${esc(parent.title)}」。`}</Ui></Ui> : ''}{"\n    "}<Ui as="div" className={"field"}><Ui as="span">{"目标属性"}</Ui><Ui as="div" className={"chips"}><Ui as="button" type={"button"} className={`chip-btn${state.challengeLevel === 'committed' ? ' on' : ''}`} data-challenge={"committed"} aria-pressed={state.challengeLevel === 'committed'}>{icon('flag')}{"底线承诺"}</Ui><Ui as="button" type={"button"} className={`chip-btn${state.challengeLevel === 'stretch' ? ' on' : ''}`} data-challenge={"stretch"} aria-pressed={state.challengeLevel === 'stretch'}>{icon('zap')}{"挑战突破"}</Ui></Ui></Ui>{"\n    "}<Ui as="label" className={"field"}><Ui as="span">{"护栏要求（可选）"}</Ui><Ui as="input" name={"guardrail"} maxLength={"120"} placeholder={"例如：净投产比 ≥ 2.8，签收退货率 ≤ 12%"} value={esc($('[name=guardrail]', cur?.dialog)?.value ?? g.guardrail ?? '')} /></Ui>{"\n    "}<Ui as="div" className={"field"}><Ui as="span">{"负责人"}</Ui>{g.perms.core ? personPill(state.ownerId) : <Ui as="span" className={"pill"}>{avatar(state.ownerId, 'xs')}{esc(person(state.ownerId).name)}</Ui>}</Ui>{"\n    "}<Ui as="div" className={"field"}><Ui as="span">{"一起做的人"}</Ui><Ui as="div" className={"pills"}>{peopleChips(state.memberIds)}<Ui as="button" type={"button"} className={"btn soft sm"} data-add-members={""}>{icon('user-plus')}{"邀请协作者"}</Ui></Ui></Ui>{"\n    "}<Ui as="div" className={"inline-fields"}><Ui as="label" className={"field slim"}><Ui as="span">{"开始"}</Ui><Ui as="input" type={"date"} name={"startDate"} value={$('[name=startDate]', cur?.dialog)?.value ?? g.startDate} /></Ui><Ui as="label" className={"field slim"}><Ui as="span">{"结束"}</Ui><Ui as="input" type={"date"} name={"endDate"} value={$('[name=endDate]', cur?.dialog)?.value ?? g.endDate} /></Ui></Ui>{"\n    "}<p className="muted small">调整日期会保留原进展和累计值，下级目标的周期保持不变。</p>{isPersonalRoot ? <Ui as="div" className={"field"}><Ui as="span">{"挂靠的组织目标"}</Ui><Ui as="div" className={"picked"}>{align ? <>{goalLine(align)}<Ui as="button" type={"button"} className={"link"} data-pick-align={""}>{"换一个"}</Ui><Ui as="button" type={"button"} className={"link"} data-clear-align={""}>{"不挂靠"}</Ui></> : <Ui as="button" type={"button"} className={"btn soft"} data-pick-align={""}>{icon('link-2')}{"挂靠到一个组织目标"}</Ui>}</Ui></Ui> : ''}{"\n    "}<Ui as="label" className={"field"}><Ui as="span">{"说明"}</Ui><Ui as="textarea" name={"note"} rows={"3"} maxLength={"500"}>{esc($('[name=note]', cur?.dialog)?.value ?? g.note)}</Ui></Ui>{"\n    "}{g.perms.archive ? <Ui as="div" className={"danger-zone"}><Ui as="button" type={"button"} className={"btn ghost danger"} data-archive={""}>{icon('archive')}{"归档这个目标"}{children(g.id).length ? '（连同下面的拆解）' : ''}</Ui><Ui as="small" className={"muted"}>{"归档后不再出现在地图里，进展记录会保留，管理员可以恢复。"}</Ui></Ui> : ''}</>;
  };
  let cur = null;
  cur = sheet({
    title: '编辑目标',
    subtitle: esc(g.title),
    body: body(),
    footer: <><Ui as="button" type={"button"} className={"btn ghost"} data-close={""}>{"取消"}</Ui><Ui as="button" type={"submit"} className={"btn primary"} data-submit={""}>{icon('check')}{"保存"}</Ui></>,
    onMount: (dialog, close) => {
      const redraw = () => {
        renderInto($('.sheet-body', dialog), body());
      };
      const editSnapshot = () => JSON.stringify({
        fields: [...dialog.querySelectorAll('input[name], textarea[name]')].map(el => [el.name, el.value]),
        state
      });
      const initialEditSnapshot = editSnapshot();
      dialog.addEventListener('click', async e => {
        if (e.target.closest('[data-open-move]')) {
          if (editSnapshot() !== initialEditSnapshot) {
            showError(dialog.querySelector('form'), new Error('请先保存当前编辑，再调整所属路径；未保存内容已保留。'));
            $('.form-error', dialog)?.scrollIntoView({ block: 'nearest' });
            return;
          }
          close('move');
          setTimeout(() => openMoveGoal(g.id), 40);
          return;
        }
        if (e.target.closest('[data-align-mode]')) {
          state.alignMode = e.target.closest('[data-align-mode]').dataset.alignMode;
          redraw();
        }
        if (e.target.closest('[data-challenge]')) {
          state.challengeLevel = e.target.closest('[data-challenge]').dataset.challenge;
          redraw();
        }
        if (e.target.closest('[data-pick-owner]')) {
          const ids = await pickPeople({
            title: '换一位负责人',
            goalId: g.id
          });
          if (ids) {
            state.ownerId = ids[0];
            state.memberIds = state.memberIds.filter(id => id !== ids[0]);
          }
          redraw();
        }
        if (e.target.closest('[data-add-members]')) {
          const ids = await pickPeople({
            title: '邀请谁一起做？',
            multiple: true,
            selected: state.memberIds,
            exclude: [state.ownerId],
            goalId: g.id
          });
          if (ids) state.memberIds = ids;
          redraw();
        }
        const rm = e.target.closest('[data-remove-member]');
        if (rm) {
          state.memberIds = state.memberIds.filter(id => id !== Number(rm.dataset.removeMember));
          redraw();
        }
        if (e.target.closest('[data-pick-align]')) {
          const id = await pickGoal({
            title: '挂靠到哪个组织目标？',
            test: x => x.id !== g.id && x.scope === 'company',
            hint: '挂靠只是表明方向，不计入组织目标的数字'
          });
          if (id) state.alignId = id;
          redraw();
        }
        if (e.target.closest('[data-clear-align]')) {
          state.alignId = null;
          redraw();
        }
        if (e.target.closest('[data-archive]')) {
          const n = children(g.id).length;
          const ok = await confirmSheet({
            title: '归档这个目标？',
            text: `「${esc(g.title)}」${n ? `和下面的拆解` : ''}会从地图中移走，进展记录全部保留，可以由管理员恢复。`,
            ok: '归档',
            tone: 'danger'
          });
          if (!ok) return;
          try {
            await mutate('POST', `/api/goals/${g.id}/archive`, {
              version: getGoal(g.id).version
            });
            close('ok');
            toast('已归档');
            navigate(g.parentId ? '#/g/' + g.parentId : '#/map');
          } catch (error) {
            toast(esc(error.message), 'error');
          }
        }
      });
      dialog.querySelector('form').addEventListener('submit', async event => {
        event.preventDefault();
        const form = event.currentTarget,
          button = $('[data-submit]', dialog);
        const unitVal = g.kind === 'measure' ? ($('[name=unit]', dialog)?.value ?? g.unit) : '';
        const sameUnit = parent && parent.kind === 'measure' && g.kind === 'measure' && parent.unit === unitVal;
        const payload = {
          version: g.version,
          title: $('[name=title]', dialog).value,
          guardrail: $('[name=guardrail]', dialog)?.value || '',
          challengeLevel: state.challengeLevel,
          note: $('[name=note]', dialog).value,
          startDate: $('[name=startDate]', dialog).value,
          endDate: $('[name=endDate]', dialog).value,
          memberIds: state.memberIds
        };
        if (parent && parent.kind === 'measure') {
          payload.alignMode = sameUnit ? state.alignMode : 'driver';
        }
        if (g.perms.core) {
          if (g.kind === 'measure' && !$('[name=target]', dialog).value) return fieldError(form, '请填写目标值。');
          payload.ownerId = state.ownerId;
          if (g.kind === 'measure') {
            payload.target = Number($('[name=target]', dialog).value);
            payload.unit = unitVal;
          }
        }
        if (isPersonalRoot && g.alignId !== state.alignId) payload.alignId = state.alignId;
        busy(button);
        try {
          await mutate('PATCH', `/api/goals/${g.id}`, payload);
          close('ok');
          toast('已保存，大家看到的是最新版本');
        } catch (error) {
          showError(form, error);
          busy(button, false);
        }
      });
    }
  });
}
// ---------- 调整目标所属上级路径 ----------
const MAX_GOAL_DEPTH = 6;
function collectSubtreeIds(rootId, out = new Set()) {
  out.add(rootId);
  for (const child of children(rootId)) collectSubtreeIds(child.id, out);
  return out;
}
function calcSubtreeHeight(goalId) {
  const kids = children(goalId);
  return kids.length ? 1 + Math.max(...kids.map(k => calcSubtreeHeight(k.id))) : 1;
}
export function openMoveGoal(goalId) {
  const g = getGoal(goalId);
  if (!g || !g.perms?.core) return;
  const currentParent = g.parentId ? getGoal(g.parentId) : null;
  const blockedIds = collectSubtreeIds(g.id);
  const gHeight = calcSubtreeHeight(g.id);
  const depthOf = node => ancestors(node).length + 1;
  const canBeParent = cand => cand && cand.perms?.child && !blockedIds.has(cand.id) && cand.id !== g.parentId && depthOf(cand) + gHeight <= MAX_GOAL_DEPTH;

  const grandParent = currentParent?.parentId ? getGoal(currentParent.parentId) : null;
  const siblings = currentParent ? children(currentParent.id).filter(sib => sib.id !== g.id && canBeParent(sib)) : [];
  const canDetachPersonal = Boolean(g.parentId) && (isAdmin() || g.ownerId === store.me.id || teamSet().has(g.ownerId));
  const canDetachCompany = Boolean(g.parentId) && isAdmin();

  const roots = [...store.goals.values()].filter(x => !x.parentId).sort((a, b) => (a.scope === b.scope ? 0 : a.scope === 'company' ? -1 : 1) || a.sort - b.sort || a.createdAt.localeCompare(b.createdAt));
  const allRows = [];
  const walk = (node, depth) => {
    allRows.push({ node, depth });
    for (const c of children(node.id)) walk(c, depth + 1);
  };
  roots.forEach(r => walk(r, 0));

  const state = {
    targetMode: null,
    targetParentId: null,
    targetScope: 'personal',
    alignMode: g.alignMode || 'rollup',
    query: ''
  };

  const renderGoalOption = (cand, { depth = 0, tag = '' } = {}) => {
    const on = state.targetMode === 'parent' && state.targetParentId === cand.id;
    return <Ui as="button" type={"button"} className={`pick-row goal${on ? ' on' : ''}`} data-move-parent={esc(cand.id)} aria-pressed={on} style={{ "--d": Math.min(depth, 4) }}>{"\n      "}{icon(cand.kind === 'action' ? 'square-check-big' : 'target')}{"\n      "}<Ui as="span" className={"grow"}><Ui as="b">{esc(cand.title)}{tag ? <Ui as="em" className={"tag"}>{tag}</Ui> : ''}</Ui><Ui as="small">{esc(person(cand.ownerId).name)}{" 负责"}{cand.kind === 'measure' ? ' · ' + plainUnit(cand.target, cand.unit) : ''}</Ui></Ui>{"\n      "}{statusChip(cand.stat, { small: true })}<Ui as="span" className={"tick"}>{icon('check')}</Ui></Ui>;
  };

  const listHtml = () => {
    const needle = state.query.trim().toLocaleLowerCase();
    if (needle) {
      const matched = allRows.filter(({ node }) => canBeParent(node) && `${node.title} ${person(node.ownerId).name}`.toLocaleLowerCase().includes(needle));
      if (!matched.length) return <Ui as="p" className={"muted center pad"}>{"没有找到可归入的匹配目标，试试其他名称或负责人。"}</Ui>;
      return joinNodes(matched.map(({ node }) => renderGoalOption(node, { depth: 0, tag: siblings.some(s => s.id === node.id) ? '同层' : '' })), '');
    }
    const quickIds = new Set();
    const sections = [];
    if (grandParent && canBeParent(grandParent) || siblings.length) {
      const quickItems = [];
      if (grandParent && canBeParent(grandParent)) {
        quickIds.add(grandParent.id);
        quickItems.push(renderGoalOption(grandParent, { depth: 0, tag: '上移一层' }));
      }
      for (const sib of siblings) {
        quickIds.add(sib.id);
        quickItems.push(renderGoalOption(sib, { depth: 0, tag: '同层归入' }));
      }
      sections.push(<Ui as="div" className={"pick-group pick-recommended"} data-move-quick={""}>{"\n        "}<Ui as="h4">{icon('folder-tree')}{"快捷调整（同层归入 / 上移一层）"}</Ui>{"\n        "}{joinNodes(quickItems, '')}{"\n      "}</Ui>);
    }
    const otherRows = allRows.filter(({ node }) => goalMatchesMonth(node) && canBeParent(node) && !quickIds.has(node.id));
    if (otherRows.length) {
      sections.push(<Ui as="div" className={"pick-group"}>{"\n        "}<Ui as="h4">{quickIds.size ? '其他可选上级目标' : '选择要归入的上级目标'}</Ui>{"\n        "}{joinNodes(otherRows.map(({ node, depth }) => renderGoalOption(node, { depth })), '')}{"\n      "}</Ui>);
    }
    if (canDetachPersonal || canDetachCompany) {
      const rootItems = [];
      if (canDetachPersonal) {
        const onP = state.targetMode === 'root' && state.targetScope === 'personal';
        rootItems.push(<Ui as="button" type={"button"} className={`pick-row${onP ? ' on' : ''}`} data-move-root={"personal"} aria-pressed={onP}>{icon('sprout')}<Ui as="span" className={"grow"}><Ui as="b">{"转为独立自主目标"}</Ui><Ui as="small">{"脱离当前上级，不计入公司目标汇总"}</Ui></Ui><Ui as="span" className={"tick"}>{icon('check')}</Ui></Ui>);
      }
      if (canDetachCompany) {
        const onC = state.targetMode === 'root' && state.targetScope === 'company';
        rootItems.push(<Ui as="button" type={"button"} className={`pick-row${onC ? ' on' : ''}`} data-move-root={"company"} aria-pressed={onC}>{icon('crown')}<Ui as="span" className={"grow"}><Ui as="b">{"提为公司顶层目标"}</Ui><Ui as="small">{"作为最上层的公司北极星目标展示"}</Ui></Ui><Ui as="span" className={"tick"}>{icon('check')}</Ui></Ui>);
      }
      sections.push(<Ui as="div" className={"pick-group"}>{"\n        "}<Ui as="h4">{"设为顶层目标"}</Ui>{"\n        "}{joinNodes(rootItems, '')}{"\n      "}</Ui>);
    }
    if (!sections.length) return <Ui as="p" className={"muted center pad"}>{"当前月份没有其他可归入的上级目标（可能已达 6 层上限或无拆解权限）。"}</Ui>;
    return joinNodes(sections, '');
  };

  const previewHtml = () => {
    if (!state.targetMode) return '';
    if (state.targetMode === 'root') {
      return <Ui as="div" className={"move-preview"} data-move-preview={""}>{"\n        "}<Ui as="div" className={"move-preview-path"}>{icon('route')}<Ui as="span">{"调整后路径："}<Ui as="b">{state.targetScope === 'company' ? '公司顶层目标' : '独立自主目标'}</Ui>{" › "}{esc(g.title)}</Ui></Ui>{"\n        "}<Ui as="small" className={"muted"}>{"原上级统计会自动重算，负责人、历史进展和下级目标保留，并按新路径的权限展示。"}</Ui>{"\n      "}</Ui>;
    }
    const tp = getGoal(state.targetParentId);
    if (!tp) return '';
    const chain = [...ancestors(tp), tp].map(x => esc(x.title)).join(' › ');
    const sameUnit = tp.kind === 'measure' && g.kind === 'measure' && tp.unit === g.unit;
    return <Ui as="div" className={"move-preview"} data-move-preview={""}>{"\n      "}<Ui as="div" className={"move-preview-path"}>{icon('route')}<Ui as="span">{"调整后路径："}{chain}{" › "}<Ui as="b">{esc(g.title)}</Ui></Ui></Ui><Ui as="small" className={"muted"}>{"本目标、下级和历史进展将按新路径的权限展示。"}</Ui>{"\n      "}{sameUnit ? <Ui as="div" className={"move-align-row"}><Ui as="span" className={"sub-field-label"}>{`进度怎么和「${esc(tp.title)}」算？`}</Ui><Ui as="div" className={"chips align-chips"}><Ui as="button" type={"button"} className={`chip-btn xs${state.alignMode === 'rollup' ? ' on' : ''}`} data-move-align={"rollup"} aria-pressed={state.alignMode === 'rollup'}>{icon('arrow-up-right')}{"计入上级总额"}</Ui><Ui as="button" type={"button"} className={`chip-btn xs${state.alignMode === 'driver' ? ' on' : ''}`} data-move-align={"driver"} aria-pressed={state.alignMode === 'driver'}>{icon('compass')}{"支撑指标（不累加进上级）"}</Ui></Ui></Ui> : tp.kind === 'measure' ? <Ui as="small" className={"muted"}>{`将作为「${esc(tp.title)}」下的${g.kind === 'action' ? '关键动作' : '支撑指标'}推进，单独看完成状态，不影响其 ${esc(tp.unit)} 总额。`}</Ui> : <Ui as="small" className={"muted"}>{"调整后，原上级与新上级的拆解统计将实时重算。"}</Ui>}{"\n    "}</Ui>;
  };

  const curPathText = currentParent ? [...ancestors(g).map(x => esc(x.title))].join(' › ') : g.scope === 'company' ? '公司顶层目标' : '独立自主目标';

  sheet({
    title: '调整所属路径',
    subtitle: `「${esc(g.title)}」· 负责人、历史进展与下级拆解完整保留`,
    body: <>{"\n      "}<Ui as="div" className={"goal-mini move-cur"}>{icon('corner-down-right')}<Ui as="span">{"当前上级："}<Ui as="b">{curPathText}</Ui>{gHeight > 1 ? `（含下级共 ${gHeight} 层）` : ''}</Ui></Ui>{"\n      "}<Ui as="label" className={"search"}>{icon('search')}<Ui as="input" type={"search"} placeholder={"搜目标名称或负责人"} data-move-q={""} aria-label={"搜索新的上级目标"} /></Ui>{"\n      "}<Ui as="div" className={"pick-list move-list"} data-move-list={""}>{listHtml()}</Ui>{"\n      "}<Ui as="div" data-move-preview-box={""}>{previewHtml()}</Ui>{"\n    "}</>,
    footer: <><Ui as="button" type={"button"} className={"btn ghost"} data-close={""}>{"取消"}</Ui><Ui as="button" type={"submit"} className={"btn primary"} data-submit={""} disabled={true}>{icon('check')}{"确认调整"}</Ui></>,
    onMount: (dialog, close) => {
      const syncUi = () => {
        renderInto($('[data-move-list]', dialog), listHtml());
        renderInto($('[data-move-preview-box]', dialog), previewHtml());
        const submitBtn = $('[data-submit]', dialog);
        if (submitBtn) submitBtn.disabled = !state.targetMode;
      };
      $('[data-move-q]', dialog).addEventListener('input', e => {
        state.query = e.target.value;
        renderInto($('[data-move-list]', dialog), listHtml());
      });
      dialog.addEventListener('click', e => {
        const pBtn = e.target.closest('[data-move-parent]');
        if (pBtn) {
          const nextId = pBtn.dataset.moveParent;
          const tp = getGoal(nextId);
          state.targetMode = 'parent';
          state.targetParentId = nextId;
          if (tp && tp.kind === 'measure' && g.kind === 'measure' && tp.unit === g.unit) {
            const wasSameUnit = currentParent && currentParent.kind === 'measure' && currentParent.unit === g.unit;
            state.alignMode = wasSameUnit ? (g.alignMode || 'rollup') : 'rollup';
          }
          syncUi();
          return;
        }
        const rBtn = e.target.closest('[data-move-root]');
        if (rBtn) {
          state.targetMode = 'root';
          state.targetParentId = null;
          state.targetScope = rBtn.dataset.moveRoot;
          syncUi();
          return;
        }
        const aBtn = e.target.closest('[data-move-align]');
        if (aBtn) {
          state.alignMode = aBtn.dataset.moveAlign;
          renderInto($('[data-move-preview-box]', dialog), previewHtml());
        }
      });
      dialog.querySelector('form').addEventListener('submit', async event => {
        event.preventDefault();
        if (!state.targetMode) return;
        const form = event.currentTarget,
          button = $('[data-submit]', dialog),
          latest = getGoal(g.id) || g;
        const payload = {
          version: g.version,
          parentId: state.targetMode === 'parent' ? state.targetParentId : null
        };
        if (state.targetMode === 'parent') {
          const tp = getGoal(state.targetParentId);
          if (tp && tp.kind === 'measure') {
            payload.alignMode = latest.kind === 'measure' && latest.unit === tp.unit ? state.alignMode : 'driver';
          }
        } else {
          payload.scope = state.targetScope;
        }
        busy(button);
        try {
          await mutate('PATCH', `/api/goals/${latest.id}`, payload);
          const tp = state.targetMode === 'parent' ? getGoal(state.targetParentId) : null;
          close('ok');
          toast(tp ? `已归入「${esc(tp.title)}」下，上下级数据已实时重算` : '已调整为顶层目标');
        } catch (error) {
          showError(form, error.status === 409 ? new Error('该目标已更新，请关闭此窗口查看最新目标后，再重新选择路径；当前选择已保留。') : error);
          busy(button, false);
        }
      });
    }
  });
}

export async function toggleJoin(goalId) {
  const g = getGoal(goalId);
  const leave = g.memberIds.includes(store.me.id);
  if (leave && !(await confirmSheet({
    title: '退出协作？',
    text: `退出后「${esc(g.title)}」不再出现在你的“我参与的”里。`,
    ok: '退出'
  }))) return;
  try {
    await mutate('POST', `/api/goals/${g.id}/join`, {
      leave
    });
    toast(leave ? '已退出协作' : '已加入，一起把它做成');
  } catch (error) {
    toast(esc(error.message), 'error');
  }
}
export async function reopen(goalId) {
  try {
    await mutate('POST', `/api/goals/${goalId}/done`, {
      done: false
    });
    toast('已重新打开');
  } catch (error) {
    toast(esc(error.message), 'error');
  }
}
export async function cheer(seq, button) {
  try {
    button?.classList.add('pop');
    setTimeout(() => button?.classList.remove('pop'), 450);
    const {
      result
    } = await post(`/api/events/${seq}/cheer`, {});
    setCheer(seq, {
      count: result.count,
      cheered: result.cheered
    });
  } catch (error) {
    toast(esc(error.message), 'error');
  }
}
export async function voidCheckin(id, restore = false) {
  if (!restore && !(await confirmSheet({
    title: '撤回这条记录？',
    text: '撤回后它不再计入进度，但会保留痕迹，随时可以恢复。',
    ok: '撤回'
  }))) return false;
  try {
    await mutate('POST', `/api/checkins/${id}/void`, {
      restore
    });
    toast(restore ? '已恢复' : '已撤回');
    return true;
  } catch (error) {
    toast(esc(error.message), 'error');
    return false;
  }
}
export { departmentName, ancestors };
