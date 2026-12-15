// 月周期以业务日期为准，按目标起止日期与所选月是否重叠判断。
export const validMonth = value => typeof value === 'string' && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);

export function monthBounds(month) {
  if (!validMonth(month)) return null;
  const [year, number] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return [`${month}-01`, `${month}-${String(days).padStart(2, '0')}`];
}

export function overlapsMonth(goal, month) {
  const range = monthBounds(month);
  return Boolean(goal && range && goal.startDate <= range[1] && goal.endDate >= range[0]);
}

export function shiftMonth(month, offset) {
  if (!validMonth(month)) return null;
  const [year, number] = month.split('-').map(Number);
  const index = year * 12 + number - 1 + offset;
  const nextYear = Math.floor(index / 12);
  if (nextYear < 1 || nextYear > 9999) return null;
  return `${String(nextYear).padStart(4, '0')}-${String(index % 12 + 1).padStart(2, '0')}`;
}

export function spansMonths(goal) {
  return Boolean(goal && goal.startDate.slice(0, 7) !== goal.endDate.slice(0, 7));
}

export function monthName(month) {
  return validMonth(month) ? month.slice(0, 4) + '年' + Number(month.slice(5)) + '月' : '';
}

export function progressDate(goal, month, today) {
  if (today < goal.startDate) return null;
  const end = today < goal.endDate ? today : goal.endDate;
  const bounds = monthBounds(month);
  return bounds && goal.startDate <= bounds[1] && end >= bounds[0] && bounds[1] < end ? bounds[1] : end;
}
