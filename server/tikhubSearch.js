const CURRENT_PATH = '/api/v1/xiaohongshu/app_v2/search_notes';
const retiredPaths = new Set(['/api/v1/xiaohongshu/app/search_notes', '/api/v1/xiaohongshu/web_v2/fetch_search_notes']);

export function buildTikhubSearchUrl(configuredPath, keyword, page, sort, noteType, noteTime) {
  const path = !configuredPath || retiredPaths.has(configuredPath) ? CURRENT_PATH : configuredPath;
  const params = new URLSearchParams({ keyword, page: String(page || 1), sort_type: sort });
  params.set(path === CURRENT_PATH ? 'note_type' : 'filter_note_type', noteType);
  params.set(path === CURRENT_PATH ? 'time_filter' : 'filter_note_time', noteTime);
  return `https://api.tikhub.io${path}?${params}`;
}
