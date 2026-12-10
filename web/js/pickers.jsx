import { Ui, joinNodes, renderInto } from "./react-runtime.jsx";
// 120 人规模选人器与目标路径选择器：置顶协作相关与同部门成员，大组织按部门折叠并始终展示部门与职位后缀。
import { store, person, children, goalMatchesMonth, collaboratorIds } from "./store.js";
import { esc, icon, sheet, plainUnit, avatar, statusChip, challengeChip, $ } from "./ui.jsx";

// 局域网 http 访问时浏览器不提供 crypto.randomUUID，用 getRandomValues 兜底
export const uid = prefix => [prefix + '-', crypto.randomUUID ? crypto.randomUUID() : [Date.now().toString(36) + '-', joinNodes([...crypto.getRandomValues(new Uint8Array(10))].map(b => b.toString(16).padStart(2, '0')), '')]];

function personSubtitle(p) {
  return joinNodes([esc(p.dept || '公司直属'), p.title ? esc(p.title) : ''].filter(Boolean), ' · ');
}

function renderPersonButton(p, picked, relationTag = '') {
  const on = picked.has(p.id);
  return <Ui as="button" type={"button"} className={`pick-row${on ? ' on' : ''}`} data-person={p.id} aria-pressed={on}>{"\n    "}{avatar(p.id, 'sm')}{"\n    "}<Ui as="span" className={"grow"}>{"\n      "}<Ui as="b">{esc(p.name)}{p.id === store.me?.id ? '（我）' : ''}{relationTag ? <Ui as="em" className={"tag muted"}>{relationTag}</Ui> : ''}</Ui>{"\n      "}<Ui as="small">{personSubtitle(p)}</Ui>{"\n    "}</Ui>{"\n    "}<Ui as="span" className={"tick"}>{icon('check')}</Ui>{"\n  "}</Ui>;
}

export function pickPeople({
  title = '选择成员',
  multiple = false,
  selected = [],
  only = null,
  exclude = [],
  hint = '',
  goalId = null
} = {}) {
  return new Promise(resolve => {
    const picked = new Set(selected);
    let result = null;
    const pool = [...store.people.values()].filter(p => p.active && (!only || only.has(p.id)) && !exclude.includes(p.id));
    const depts = [...new Set(pool.map(p => p.dept))];
    const myDeptId = store.me?.departmentId ?? null;
    const myDeptName = person(store.me?.id)?.dept || '';
    const collabs = collaboratorIds(goalId);
    const openDepts = new Set([myDeptName]);

    const relationOf = p => {
      if (p.id === store.me?.id) return '本人';
      if (collabs.has(p.id)) return '常协作';
      if (myDeptId !== null && p.departmentId === myDeptId) return '同部门';
      if (p.id === store.me?.managerId) return '直属上级';
      return '';
    };

    const listHtml = (query, dept) => {
      const q = query.trim().toLocaleLowerCase();
      const list = pool.filter(p => (!dept || p.dept === dept) && (!q || `${p.name} ${p.title} ${p.dept}`.toLocaleLowerCase().includes(q)));
      if (!list.length) return <Ui as="p" className={"muted center pad"}>{"没有找到“"}{esc(query.trim())}{"”，换个关键词试试（可搜姓名、职位或部门）。"}</Ui>;

      const sections = [];
      const recommended = !q && !dept
        ? list.filter(p => collabs.has(p.id) || (myDeptId !== null && p.departmentId === myDeptId) || picked.has(p.id)).slice(0, 8)
        : [];
      const recommendedSet = new Set(recommended.map(p => p.id));

      if (recommended.length && pool.length > 10) {
        sections.push(<Ui as="div" className={"pick-group pick-recommended"}>{"\n          "}<Ui as="h4">{icon('sparkles')}{"协作与本部门优先 "}<Ui as="small">{recommended.length}</Ui></Ui>{"\n          "}{joinNodes(recommended.map(p => renderPersonButton(p, picked, relationOf(p))), '')}{"\n        "}</Ui>);
      }

      const groups = new Map();
      for (const p of list) {
        if (recommended.length && pool.length > 10 && recommendedSet.has(p.id)) continue;
        if (!groups.has(p.dept)) groups.set(p.dept, []);
        groups.get(p.dept).push(p);
      }

      const collapsible = !q && !dept && pool.length > 24 && groups.size > 3;
      for (const [name, members] of groups) {
        const hasPicked = members.some(m => picked.has(m.id));
        if (collapsible) {
          const isOpen = openDepts.has(name) || hasPicked;
          sections.push(<Ui as="details" className={"pick-group collapsible"} data-pick-dept={esc(name)} open={isOpen}>{"\n            "}<Ui as="summary"><Ui as="span">{esc(name)}</Ui><Ui as="small">{members.length}{" 人"}</Ui>{hasPicked ? <Ui as="em" className={"tag"}>{"已选"}</Ui> : ''}{icon('chevron-down', 'caret')}</Ui>{"\n            "}<Ui as="div" className={"pick-group-body"}>{joinNodes(members.map(p => renderPersonButton(p, picked, relationOf(p))), '')}</Ui>{"\n          "}</Ui>);
        } else {
          sections.push(<Ui as="div" className={"pick-group"}>{"\n            "}<Ui as="h4">{esc(name)}{" "}<Ui as="small">{members.length}</Ui></Ui>{"\n            "}{joinNodes(members.map(p => renderPersonButton(p, picked, relationOf(p))), '')}{"\n          "}</Ui>);
        }
      }
      return joinNodes(sections, '');
    };

    sheet({
      title,
      subtitle: hint || (multiple ? '置顶常协作与同部门同事；点一下选中，再点一下取消' : '置顶常协作与同部门同事，点一下即可选定'),
      body: <><Ui as="div" className={"pick-tools"}><Ui as="label" className={"search"}>{icon('search')}<Ui as="input" type={"search"} placeholder={"搜姓名、职位或部门"} data-q={""} aria-label={"搜索成员"} /></Ui>{"\n        "}<Ui as="select" data-dept={""} aria-label={"按部门筛选"}><Ui as="option" value={""}>{"全部部门（"}{pool.length}{" 人）"}</Ui>{joinNodes(depts.map(d => <Ui as="option" value={esc(d)}>{esc(d)}</Ui>), '')}</Ui></Ui>{"\n        "}<Ui as="div" className={"pick-list"} data-list={""}>{listHtml('', '')}</Ui></>,
      footer: multiple ? <><Ui as="span" className={"muted"} data-count={""}>{"已选 "}{picked.size}{" 人"}</Ui><Ui as="button" type={"button"} className={"btn primary"} data-done={""}>{"确定"}</Ui></> : '',
      onMount: (dialog, close) => {
        const refresh = () => {
          for (const det of dialog.querySelectorAll('details[data-pick-dept]')) {
            if (det.open) openDepts.add(det.dataset.pickDept);
            else openDepts.delete(det.dataset.pickDept);
          }
          renderInto($('[data-list]', dialog), listHtml($('[data-q]', dialog).value, $('[data-dept]', dialog).value));
        };
        $('[data-q]', dialog).addEventListener('input', refresh);
        $('[data-dept]', dialog).addEventListener('change', refresh);
        dialog.addEventListener('click', event => {
          const row = event.target.closest('[data-person]');
          if (row) {
            const id = Number(row.dataset.person);
            if (!multiple) {
              result = [id];
              close('ok');
              return;
            }
            picked.has(id) ? picked.delete(id) : picked.add(id);
            for (const btn of dialog.querySelectorAll(`[data-person="${id}"]`)) {
              btn.classList.toggle('on', picked.has(id));
              btn.setAttribute('aria-pressed', picked.has(id));
            }
            $('[data-count]', dialog).textContent = `已选 ${picked.size} 人`;
          }
          if (event.target.closest('[data-done]')) {
            result = [...picked];
            close('ok');
          }
        });
        setTimeout(() => $('[data-q]', dialog).focus(), 50);
      },
      onClose: () => resolve(result)
    });
  });
}

export function pickGoal({
  title = '放在哪个目标下面？',
  test = g => g.perms.child,
  hint = '只列出所选月份内你可以继续往下拆的目标'
} = {}) {
  return new Promise(resolve => {
    let result = null;
    const roots = [...store.goals.values()].filter(g => !g.parentId).sort((a, b) => (a.scope === b.scope ? 0 : a.scope === 'company' ? -1 : 1) || a.sort - b.sort || a.createdAt.localeCompare(b.createdAt));
    const rows = [];
    const walk = (g, depth) => {
      rows.push({ g, depth });
      for (const c of children(g.id)) walk(c, depth + 1);
    };
    roots.forEach(r => walk(r, 0));
    const render = q => {
      const needle = q.toLocaleLowerCase();
      const list = rows.filter(({ g }) => goalMatchesMonth(g) && test(g) && (!needle || `${g.title} ${person(g.ownerId).name}`.toLocaleLowerCase().includes(needle)));
      if (!list.length) return <Ui as="p" className={"muted center pad"}>{"所选月份没有可选目标，可以返回页面切换月份。"}</Ui>;
      return joinNodes(list.map(({ g, depth }) => <Ui as="button" type={"button"} className={"pick-row goal"} data-goal={g.id} style={{ "--d": needle ? 0 : Math.min(depth, 4) }}>{"\n        "}{icon(g.kind === 'action' ? 'square-check-big' : 'target')}{"\n        "}<Ui as="span" className={"grow"}><Ui as="b">{esc(g.title)}</Ui><Ui as="small">{esc(person(g.ownerId).name)}{" 负责"}{g.kind === 'measure' ? ' · ' + plainUnit(g.target, g.unit) : ''}</Ui></Ui>{"\n        "}{challengeChip(g, { small: true })}{statusChip(g.stat, { small: true })}</Ui>), '');
    };
    sheet({
      title,
      subtitle: hint,
      body: <><Ui as="label" className={"search"}>{icon('search')}<Ui as="input" type={"search"} placeholder={"搜目标名称或负责人"} data-q={""} aria-label={"搜索目标"} /></Ui><Ui as="div" className={"pick-list"} data-list={""}>{render('')}</Ui></>,
      onMount: (dialog, close) => {
        $('[data-q]', dialog).addEventListener('input', e => {
          renderInto($('[data-list]', dialog), render(e.target.value.trim()));
        });
        dialog.addEventListener('click', e => {
          const row = e.target.closest('[data-goal]');
          if (row) {
            result = row.dataset.goal;
            close('ok');
          }
        });
      },
      onClose: () => resolve(result)
    });
  });
}
