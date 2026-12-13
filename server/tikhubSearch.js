const CURRENT_PATH = '/api/v1/xiaohongshu/app_v2/search_notes';
const retiredPaths = new Set(['/api/v1/xiaohongshu/app/search_notes', '/api/v1/xiaohongshu/web_v2/fetch_search_notes']);

export function buildTikhubSearchUrl(configuredPath, keyword, page, sort, noteType, noteTime) {
  const path = !configuredPath || retiredPaths.has(configuredPath) ? CURRENT_PATH : configuredPath;
  const params = new URLSearchParams({ keyword, page: String(page || 1) });
  if (path !== CURRENT_PATH || sort !== 'general') params.set('sort_type', sort);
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

// Some responses wrap the result as JSON text. A service error is not an empty search.
export function extractTikhubSearchNotes(payload) {
  let body = payload?.data;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { throw new Error('TikHub: invalid search response'); }
  }
  const data = body?.data ?? body;
  const list = [data, data?.items, data?.notes, data?.note_list, data?.feeds, body?.items].find(Array.isArray);
  if (!list || body?.success === false || data?.success === false) throw new Error('TikHub: missing note list');
  const notes = [];
  for (const item of list) {
    const note = item?.note ?? item?.note_card ?? item;
    const id = note?.note_id || note?.id || (item?.note_card && item?.id);
    if (!id || !(note.title || note.display_title || note.desc)) continue;
    const stats = note.interact_info || {};
    const timestamp = Number(note.time || note.timestamp);
    const time = new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp);
    const tags = Array.isArray(note.corner_tag_info) ? [...note.corner_tag_info] : [];
    if (!tags.some(tag => tag.type === 'publish_time') && timestamp > 0 && Number.isFinite(time.getTime())) {
      tags.push({type: 'publish_time', text: time.toISOString()});
    }
    notes.push({...note, id, title: note.title || note.display_title || '',
      xsec_token: note.xsec_token || item.xsec_token, corner_tag_info: tags,
      images_list: Array.isArray(note.images_list) ? note.images_list : [],
      liked_count: note.liked_count ?? stats.liked_count,
      collected_count: note.collected_count ?? stats.collected_count,
      comments_count: note.comments_count ?? stats.comment_count,
      shared_count: note.shared_count ?? stats.shared_count});
  }
  if (list.length && !notes.length) throw new Error('TikHub: no recognizable notes');
  return notes;
}
