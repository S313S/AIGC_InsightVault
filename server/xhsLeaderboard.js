import { getXiaohongshuNoteId, getXiaohongshuXsecToken, normalizeXiaohongshuSourceUrl } from '../shared/xiaohongshuUrls.js';

function metric(raw) {
  const value = String(raw ?? '').replace(/[,，+]/g, '').trim();
  const count = parseFloat(value);
  if (!Number.isFinite(count) || count < 0) return 0;
  return Math.round(count * (/万|w$/i.test(value) ? 10000 : /千|k$/i.test(value) ? 1000 : 1));
}

function published(raw) {
  if (!raw) return '';
  const text = String(raw).trim();
  // PGY reports local wall-clock times without an offset.
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(text)) return text.replace(' ', 'T') + '+08:00';
  if (!/^\d{10,13}$/.test(text)) return text;
  const time = Number(text) * (text.length === 10 ? 1000 : 1);
  return new Date(time).toISOString();
}

export function parseLeaderboard(payload) {
  const envelope = payload?.data;
  const data = envelope?.data;
  if (payload?.code !== 200 || envelope?.success === false) throw new Error('蒲公英榜单请求失败');
  if (data === null) return [];
  if (!Array.isArray(data?.noteList)) throw new Error('蒲公英未返回笔记列表');
  const output = new Map();
  for (const item of data.noteList) {
    const n = item?.noteInfo;
    if (!n?.title?.trim()) continue;
    const noteId = getXiaohongshuNoteId(n.noteLink);
    const token = getXiaohongshuXsecToken(n.noteLink);
    if (!token || !/^[a-f\d]{24}$/i.test(noteId) || output.has(noteId) ||
        (n.noteId && n.noteId !== noteId)) continue;
    const cover = Array.isArray(n.noteImages) ? n.noteImages[0] : n.noteImages;
    const image = typeof cover === 'string' ? cover : cover?.imageUrl || cover?.url;
    const coverImage = /^https?:\/\//i.test(image || '') ? image : '';
    output.set(noteId, {
      platform: 'Xiaohongshu', noteId, title: n.title.trim(), desc: n.desc || '',
      author: item.userInfo?.nickName || item.bloggerInfo?.nickname || item.userInfo?.nickname || item.nickname || '',
      authorAvatar: item.userInfo?.avatar || '', coverImage, images: coverImage ? [coverImage] : [],
      publishTime: published(n.notePublishTime), xsecToken: token,
      sourceUrl: normalizeXiaohongshuSourceUrl(n.noteLink),
      tags: ['蒲公英热门榜'], provider: 'tikhub_pgy',
      metrics: {likes:metric(n.likeNum), bookmarks:metric(n.favNum), comments:metric(n.cmtNum), shares:metric(n.shareNum)},
    });
  }
  if (data.noteList.length && !output.size) throw new Error('蒲公英没有带有效来源凭据的笔记');
  return [...output.values()];
}

const endpoint = 'https://api.tikhub.io/api/v1/xiaohongshu/pgy/get_content_square';

function matchesTopic(post, keyword) {
  const text = (post.title + ' ' + post.desc).normalize('NFKC').toLowerCase();
  const compact = text.replace(/[\s#_-]+/g, '');
  const word = keyword.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  if (/抵制\s*ai|反对\s*ai|鉴\s*ai|被质疑用\s*ai|不要拿我的画/i.test(text)) return false;
  if (word === 'ai') return /(?:^|[^a-z])ai(?:gc|art|生成|[^a-z]|$)|人工智能|openai/i.test(text);
  if (word === 'ai绘图' || word === 'ai绘画') {
    return /(?:ai|人工智能|midjourney|stable diffusion|即梦)/i.test(text) && /绘画|绘图|生图|画图|文生图|插画/.test(text);
  }
  return compact.includes(word);
}

// One instance per scheduled run. Keep rejected promises as well: a timeout may be billed.
export function createLeaderboardFallback({
  scheduled, token, days, limit, timeoutMs, trace, fetchImpl = fetch, now = Date.now,
}) {
  const requests = new Map();
  const query = async keyword => {
    const start = now();
    const log = { platform: 'xiaohongshu', provider: 'tikhub_pgy', queryMode: 'leaderboard',
      keyword, attempt: 1, resultCount: 0, hasResults: false };
    trace.push(log);
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({biz_type:1, page_num:1, page_size:34, search_word:keyword,
          date_range:7, order_by:'premium_like_num'}),
      });
      log.httpStatus = response.status;
      if (!response.ok) throw new Error();
      const payload = await response.json();
      const posts = parseLeaderboard(payload);
      log.rawCount = payload.data.data?.noteList?.length || 0;
      const recent = posts.filter(post => {
        const age = now() - Date.parse(post.publishTime);
        return age >= 0 && age <= days * 86400000;
      });
      log.recentCount = recent.length;
      const results = recent.filter(post => matchesTopic(post, keyword)).slice(0, limit);
      log.resultCount = results.length;
      log.hasResults = results.length > 0;
      return results;
    } catch (err) {
      log.error = err?.name === 'TimeoutError' ? 'timeout' : 'leaderboard_failed';
      throw new Error('蒲公英备用查询失败：' + (log.httpStatus || log.error));
    } finally {
      log.durationMs = now() - start;
    }
  };
  return (keyword, primaryError) => {
    const key = keyword.trim().normalize('NFKC').toLowerCase();
    if (!primaryError || !scheduled || !token || !key) throw primaryError || new Error('未触发备用查询');
    if (!requests.has(key)) requests.set(key, query(keyword.trim()));
    return requests.get(key);
  };
}
