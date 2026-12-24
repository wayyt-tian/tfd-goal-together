export function leaveMode(mode) {
  const dirty = document.querySelector('dialog[open]') || [...document.querySelectorAll('input:not([type=search]),textarea')].some(el=>el.value!==el.defaultValue);
  if (dirty && !confirm('还有尚未保存的内容，切换后不会保留。确定切换吗？')) return;
  location.assign('/'+mode+'/');
}
