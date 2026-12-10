export function setPageQuery(values, replace = false) {
  const [path = '#/', search = ''] = location.hash.split('?');
  const params = new URLSearchParams(search);
  for(const [key,value] of Object.entries(values)) {
    if(value === '' || value === null || value === undefined)params.delete(key);
    else params.set(key,String(value));
  }
  const next = (path || '#/') + (params.size?'?'+params:'');
  if(next === location.hash)return;
  if(replace)history.replaceState(null,'',next);
  else location.hash = next;
}
