import { modeBase } from './api.js';
import { validMonth } from './period.js';

export function resultsHash(id, { from, to, role = 'all' } = {}) {
  if (!/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id))) return '';
  if (!validMonth(from) || !validMonth(to) || from > to || !['all', 'owned', 'joined'].includes(role)) return '';
  const query = new URLSearchParams({ from, to });
  if (role !== 'all') query.set('role', role);
  return `#/p/${id}/results?${query}`;
}

export function resultsUrl(id, filters) {
  const hash = resultsHash(id, filters);
  return hash ? new URL(modeBase + '/' + hash, location.origin).href : '';
}

export function currentResultsHash() {
  const match = location.hash.match(/^#\/p\/([1-9]\d*)\/results\?(.+)$/);
  return match ? resultsHash(match[1], Object.fromEntries(new URLSearchParams(match[2]))) : '';
}
