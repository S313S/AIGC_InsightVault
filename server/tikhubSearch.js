const CURRENT_PATH = '/api/v1/xiaohongshu/app_v2/search_notes';
const retiredPaths = new Set(['/api/v1/xiaohongshu/app/search_notes', '/api/v1/xiaohongshu/web_v2/fetch_search_notes']);

export function buildTikhubSearchUrl(configuredPath, keyword, page, sort, noteType, noteTime) {
  const path = !configuredPath || retiredPaths.has(configuredPath) ? CURRENT_PATH : configuredPath;
  const params = new URLSearchParams({ keyword, page: String(page || 1), sort_type: sort });
  if (path !== CURRENT_PATH || noteType !== '不限') params.set(path === CURRENT_PATH ? 'note_type' : 'filter_note_type', noteType);
  if (path !== CURRENT_PATH || noteTime !== '不限') params.set(path === CURRENT_PATH ? 'time_filter' : 'filter_note_time', noteTime);
  return `https://api.tikhub.io${path}?${params}`;
}

export function tikhubSearchError(status, payload) {
  // TikHub wraps upstream errors in detail. Do not forward its request metadata.
  const detail = payload?.detail;
  const messages = [detail?.message_zh, detail?.message, typeof detail === 'string' && detail,
    payload?.message_zh, payload?.message, payload?.data?.message];
  const message = messages.find(value => typeof value === 'string' && value.trim());
  const safe = message?.replace(/https?:\/\/\S+|\S+@\S+|[A-Za-z0-9_-]{24,}/gi, '[已省略]')
    .replace(/(Bearer|token|api[_ -]?key|secret|password)\s*[:=]\s*\S+/gi, '$1=[已省略]')
    .replace(/[\r\n]+/g, ' ').slice(0, 360);
  return Object.assign(new Error(`TikHub HTTP ${status}：${safe || '服务商未提供错误描述'}`), { status });
}
