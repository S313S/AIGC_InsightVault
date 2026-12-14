import { createLeaderboardFallback } from '../server/xhsLeaderboard.js';
import { waitUntil } from '@vercel/functions';
import { prepareHomepage } from '../server/homepageSnapshot.js';
import { buildTikhubSearchUrl, extractTikhubSearchNotes, tikhubSearchError } from '../server/tikhubSearch.js';
// Vercel Cron: periodic social monitoring and trending ingestion

import { createClient } from '@supabase/supabase-js';
import { resolveContentTypeByPrompts } from '../shared/promptTagging.js';
import { isFallbackCoverUrl, normalizeLegacyFallbackCover } from '../shared/fallbackCovers.js';
import { buildXiaohongshuWebUrl } from '../shared/xiaohongshuUrls.js';
import { extractHashtagsFromText, pickSemanticCover } from '../shared/semanticCovers.js';
import { classifyMonitorRun } from '../shared/monitorRunHealth.js';
import {
  collectPrimarySourceEvidence,
  factPlatformKey,
  persistEvidenceRows,
  settleEvidencePersistence,
} from '../server/factSourceIntegration.js';
import { rebuildTopicRadar } from '../server/topicRadarPipeline.js';
import { cleanupOldTrendingSnapshots } from '../server/trendingSnapshotCleanup.js';

// Search keywords: high-volume terms covering all 3 categories (used for API searches)
const DEFAULT_MONITOR_KEYWORDS = [
  // Core AI terms
  'AI', 'AIGC', '人工智能', '大模型',
  // Image Gen - high-volume search terms
  'Midjourney', 'AI绘画', 'Stable Diffusion', 'AI绘图',
  // Video Gen - high-volume search terms
  '可灵', 'Sora', 'AI视频', 'Runway', '即梦',
  // Vibe Coding - high-volume search terms
  'Claude Code', 'Cursor', 'Vibe Coding', 'AI编程'
];
const DEFAULT_PLATFORMS = ['xiaohongshu', 'twitter'];
const DEFAULT_LIMIT = 10;
const DEFAULT_MIN_INTERACTION = 500;
const DEFAULT_TRUSTED_MIN_INTERACTION = 1000;
const RECENT_DAYS = 3;
const TWITTER_RECENT_DAYS = 7;
const MAX_TASKS_PER_RUN = 3;
const XHS_DELAY_MS = 1000;
const XHS_RETRIES = 2;
const TWITTER_REQUIRE_TERMS = ['Claude', 'GPT', 'LLM', 'OpenAI', 'Anthropic', 'Gemini'];
const MAX_RUNTIME_MS = 300000;
const RUNTIME_SAFETY_MARGIN_MS = 40000;
const SOFT_TIMEOUT_GUARD_MS = MAX_RUNTIME_MS - RUNTIME_SAFETY_MARGIN_MS;
const HIGH_ENGAGEMENT_QUALITY_BYPASS = 5000;
const QUALITY_FALLBACK_POSITIVE = [
  'tutorial', 'workflow', 'tips', 'how to', 'step by step', 'guide', 'setup', 'build',
  'prompt engineering', 'use case', 'demo', 'walkthrough', 'comparison', 'review',
  'best practices', 'toolchain', 'deep dive',
  'release', 'upgrade', 'launch',
  '教程', '实操', '工作流', '技巧', '分享', '经验', '玩法', '用法', '攻略', '测评',
  '对比', '上手', '指南', '保姆级', '干货', '实战', '案例',
  '发布', '升级', '重大更新'
];
const QUALITY_FALLBACK_BLACKLIST = [
  'hiring', 'giveaway', 'breaking news', 'subscribe', 'follow me',
  'sponsored', 'ad', 'promotion', 'discount', 'coupon',
  '招聘', '抽奖', '转发抽', '广告', '优惠', '打折', '求职', '招人'
];

// Expanded AI keyword pool for better coverage (from research on Twitter/X and Xiaohongshu trends)
const AI_KEYWORDS = [
  // === Core AI Terms ===
  'ai', 'a.i.', '人工智能', '大模型', 'llm', 'gpt', 'claude', 'openai', 'anthropic', 'gemini', 'deepseek',
  'chatbot', 'agent', 'prompt', '模型', '算法', '训练', '推理', '生成',

  // === Image Gen - Tools (EN) ===
  'midjourney', 'mj', 'stable diffusion', 'sd', 'sdxl', 'comfyui', 'flux', 'krea',
  'dall-e', 'dalle', 'leonardo', 'firefly', 'ideogram', 'playground',
  'lora', 'controlnet', 'nijijourney', 'synthography',
  // Image Gen - Hashtags (EN)
  'aiart', 'aiartcommunity', 'aiartist', 'generativeart', 'promptshare', 'aigeneratedart',
  // Image Gen - Chinese
  'ai绘画', 'ai绘图', 'ai生图', 'ai头像', 'ai壁纸', 'ai海报', '文生图', '图生图',
  'ai写真', 'ai换脸', '治愈系插画', '国潮插画', '妙鸭', '此刻', 'trik',

  // === Video Gen - Tools (EN) ===
  'runway', 'gen-3', 'gen3', 'sora', 'veo', 'veo3', 'pika', 'luma',
  'haiper', 'hailuo', 'minimax', 'ray2', 'stability video',
  // Video Gen - Hashtags (EN)
  'aivideo', 'videogeneration', 'textovideo',
  // Video Gen - Chinese
  'kling', '可灵', '即梦', '海螺', 'pixverse', '混元视频',
  'ai视频', 'ai生成视频', '文生视频', '图生视频', 'ai动画', 'ai短片', 'ai特效', '一键生成视频',

  // === Vibe Coding - Tools (EN) ===
  'cursor', 'claude code', 'vibe coding', 'copilot', 'codex', 'replit',
  'windsurf', 'aider', 'codeium', 'tabnine', 'v0', 'bolt', 'lovable', 'devin', 'continue', 'cody',
  // Vibe Coding - Hashtags (EN)
  'vibecoding', 'aicoding', 'aicode', 'codingwithai',
  // Vibe Coding - Chinese
  'marscode', '通义灵码', 'codegeex',
  'ai编程', 'ai写代码', 'ai开发', 'ai工程师', '一人公司', 'ai超级个体', '独立开发者', '零代码'
];

const isAIRelevant = (text) => {
  const t = (text || '').toLowerCase();
  return AI_KEYWORDS.some(k => t.includes(k));
};

const inferCategoryTag = (text) => {
  if (!isAIRelevant(text)) return '';
  const t = (text || '').toLowerCase();

  // === Image Gen Keywords (Complete) ===
  const imageKeywords = [
    // Core terms
    'image', 'img', 'photo', 'picture', '图', '图片', '绘画', '生图', '海报', '头像', '壁纸', '写真',
    // Tools (EN)
    'midjourney', 'mj', 'stable diffusion', 'sd', 'sdxl', 'comfyui', 'flux', 'krea',
    'dall-e', 'dalle', 'leonardo', 'firefly', 'ideogram', 'playground',
    // Techniques
    'lora', 'controlnet', 'prompt', '风格化', '修图', '上色', 'nijijourney', 'synthography',
    // Hashtags (EN)
    'aiart', 'aiartcommunity', 'aiartist', 'generativeart', 'promptshare', 'aigeneratedart',
    'midjourneyart', 'midjourneyai', 'stablediffusionart',
    // Chinese specific
    'ai绘画', 'ai绘图', 'ai生图', 'ai头像', 'ai壁纸', 'ai海报', '文生图', '图生图', 'ai写真', 'ai换脸',
    '治愈系插画', '国潮插画', '妙鸭', '此刻', 'trik', '莫兰迪色'
  ];

  // === Video Gen Keywords (Complete) ===
  const videoKeywords = [
    // Core terms
    'video', '视频', 'animation', '动画', '短片', '剪辑', '镜头', '特效',
    // Tools (EN)
    'runway', 'runwaygen3', 'runwayml', 'gen-3', 'gen3', 'sora', 'openaisora', 'veo', 'veo3',
    'pika', 'pikalabs', 'luma', 'lumadream', 'haiper', 'hailuo', 'minimax', 'ray2', 'stability video',
    // Hashtags (EN)
    'aivideo', 'videogeneration', 'textovideo', 'klingai',
    // Tools & Terms (CN)
    'kling', '可灵', '即梦', '海螺', 'pixverse', '混元视频',
    'ai视频', 'ai生成视频', '文生视频', '图生视频', 'ai动画', 'ai短片', 'ai特效', '一键生成视频'
  ];

  // === Vibe Coding Keywords (Complete) ===
  const vibeKeywords = [
    // Core terms
    'code', 'coding', '程序', '编程', '开发', '工程', 'repo', 'github', 'git',
    // Tools (EN)
    'cursor', 'cursorai', 'claude code', 'vibe coding', 'copilot', 'githubcopilot',
    'codex', 'openaicodex', 'replit', 'replitagent', 'windsurf', 'aider', 'codeium', 'tabnine',
    'v0', 'v0dev', 'bolt', 'lovable', 'devin', 'continue', 'cody',
    // Hashtags (EN)
    'vibecoding', 'aicoding', 'aicode', 'codingwithai',
    // Tools (CN)
    'marscode', '通义灵码', 'codegeex',
    // IDE & Environment
    'vscode', 'ide', 'terminal', 'cli',
    // Concepts
    'agent', 'workflow', '自动化', '前端', '后端', 'python', 'node', 'typescript', 'react', 'prompt engineering',
    // Chinese specific
    'ai编程', 'ai写代码', 'ai开发', 'ai工程师', '一人公司', 'ai超级个体', '独立开发者', '零代码'
  ];

  const hasAny = (arr) => arr.some((k) => t.includes(k));
  if (hasAny(imageKeywords)) return 'Image Gen';
  if (hasAny(videoKeywords)) return 'Video Gen';
  if (hasAny(vibeKeywords)) return 'Vibe Coding';
  return '';
};

const parsePublishTime = (dateStr) => {
  if (!dateStr) return null;
  const now = new Date();
  if (dateStr === '刚刚') return now;

  const minsMatch = dateStr.match(/(\d+)\s*分钟/);
  if (minsMatch) return new Date(now.getTime() - Number(minsMatch[1]) * 60 * 1000);

  const hoursMatch = dateStr.match(/(\d+)\s*小时/);
  if (hoursMatch) return new Date(now.getTime() - Number(hoursMatch[1]) * 60 * 60 * 1000);

  const daysMatch = dateStr.match(/(\d+)\s*天/);
  if (daysMatch) return new Date(now.getTime() - Number(daysMatch[1]) * 24 * 60 * 60 * 1000);

  const iso = new Date(dateStr);
  if (!Number.isNaN(iso.getTime())) return iso;

  const ymd = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) {
    return new Date(`${ymd[1]}-${ymd[2]}-${ymd[3]}T00:00:00`);
  }

  const md = dateStr.match(/^(\d{2})-(\d{2})$/);
  if (md) {
    const year = now.getFullYear();
    let dt = new Date(`${year}-${md[1]}-${md[2]}T00:00:00`);
    if (dt.getTime() - now.getTime() > 24 * 60 * 60 * 1000) {
      dt = new Date(`${year - 1}-${md[1]}-${md[2]}T00:00:00`);
    }
    return dt;
  }

  const mdCn = dateStr.match(/(\d{1,2})月(\d{1,2})日/);
  if (mdCn) {
    const year = now.getFullYear();
    let dt = new Date(`${year}-${String(mdCn[1]).padStart(2, '0')}-${String(mdCn[2]).padStart(2, '0')}T00:00:00`);
    if (dt.getTime() - now.getTime() > 24 * 60 * 60 * 1000) {
      dt = new Date(`${year - 1}-${String(mdCn[1]).padStart(2, '0')}-${String(mdCn[2]).padStart(2, '0')}T00:00:00`);
    }
    return dt;
  }

  return null;
};

const toNumber = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const isRecentEnough = (dateStr, windowDays = RECENT_DAYS) => {
  const dt = parsePublishTime(dateStr);
  if (!dt) return true;
  const now = new Date();
  const diffDays = (now.getTime() - dt.getTime()) / (24 * 60 * 60 * 1000);
  return diffDays <= windowDays;
};

const computeInteraction = (item) => {
  if (!item) return 0;
  if (item.platform === 'Twitter') {
    const raw = item.metricsRaw || {};
    const likes = toNumber(raw.like_count ?? item.metrics?.likes);
    const comments = toNumber(raw.reply_count ?? item.metrics?.comments);
    return likes + comments;
  }
  // Xiaohongshu + others: keep same metric rule (likes + comments)
  return toNumber(item.metrics?.likes) + toNumber(item.metrics?.comments);
};

const passesQualityFilter = (item, positiveKeywords, blacklistKeywords) => {
  const text = `${item?.title || ''} ${item?.desc || ''}`.toLowerCase();
  const blacklist = (blacklistKeywords || []).map(k => String(k || '').toLowerCase()).filter(Boolean);
  const positive = (positiveKeywords || []).map(k => String(k || '').toLowerCase()).filter(Boolean);

  const isBlacklisted = blacklist.some(kw => text.includes(kw));
  if (isBlacklisted) return false;

  if (item?._fromTrustedAccount) return true;

  if (positive.length === 0) return true;
  return positive.some(kw => text.includes(kw));
};

const buildTrendingRow = (result, snapshotTag, ownerId) => {
  const baseText = result.desc || result.title || '';
  const summary = baseText
    ? (baseText.length > 160 ? baseText.slice(0, 160) + '...' : baseText)
    : '暂无摘要';
  const extractedTags = (result.desc || '').match(/#[^\s#]+/g)?.map(t => t.slice(1)) || [];
  const sourceTags = Array.isArray(result.tags) ? result.tags.filter(Boolean) : [];
  const category = inferCategoryTag(baseText);
  const tags = category
    ? Array.from(new Set([category, ...sourceTags, ...extractedTags]))
    : Array.from(new Set([...sourceTags, ...extractedTags]));
  const tagsWithSnapshot = snapshotTag ? Array.from(new Set([...tags, snapshotTag])) : tags;

  return {
    owner_id: ownerId,
    is_public: true,
    title: result.title || (result.desc ? result.desc.slice(0, 40) : '') || '无标题',
    source_url: result.sourceUrl,
    platform: result.platform,
    author: result.author,
    date: result.publishTime || '',
    cover_image: normalizeLegacyFallbackCover(result.coverImage || (result.images && result.images[0]) || ''),
    metrics: result.metrics || { likes: 0, bookmarks: 0, comments: 0 },
    content_type: resolveContentTypeByPrompts([]),
    raw_content: result.desc || '',
    ai_analysis: {
      summary,
      usageScenarios: [],
      coreKnowledge: [],
      extractedPrompts: []
    },
    tags: tagsWithSnapshot,
    user_notes: '',
    collections: [],
    is_trending: true,
  };
};

const normalizeSourceUrl = (url) => {
  if (!url) return '';
  return url.split('?')[0].trim();
};

const isSnapshotTag = (tag) => typeof tag === 'string' && tag.startsWith('snapshot:');

const stripSnapshotTags = (tags) => (Array.isArray(tags) ? tags : []).filter(tag => !isSnapshotTag(tag));

const isFallbackCoverPath = (url) => isFallbackCoverUrl(url);
const isTwitterPlaceholderImage = (url) => {
  const value = String(url || '').trim();
  if (!value) return true;
  if (isFallbackCoverPath(value)) return false;

  const lowered = value.toLowerCase();
  return (
    lowered.includes('abs.twimg.com') ||
    lowered.includes('/sticky/default_profile_images/') ||
    lowered.includes('default_profile') ||
    lowered.includes('placeholder')
  );
};

const getSupabaseClient = () => {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
};

const getCronOwnerContext = async (supabase) => {
  const username = String(process.env.CRON_OWNER_USERNAME || 'xiaoci').trim().replace(/^@+/, '').toLowerCase();
  const { data, error } = await supabase
    .from('profiles')
    .select('id, username')
    .eq('username', username)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Failed to resolve cron owner');
  }
  if (!data?.id) {
    throw new Error(`Cron owner "${username}" not found in profiles`);
  }

  return { ownerId: data.id, username: data.username || username };
};

const API_BASE_XHS = 'https://api.justoneapi.com';
const DEFAULT_TIMEOUT_MS = 15000;

const buildXhsImageUrl = (fileid) => {
  if (!fileid) return '';
  return `https://sns-img-bd.xhscdn.com/${fileid}?imageView2/2/w/660/format/jpg/q/75`;
};

const convertToJpg = (url) => (url || '').replaceAll('format/heif', 'format/jpg');

const extractCoverUrl = (cover) => {
  if (!cover) return '';
  if (typeof cover === 'string') return convertToJpg(cover);
  if (cover.fileid) return buildXhsImageUrl(cover.fileid);
  const url = cover.url_size_large || cover.url || cover.url_default || cover.url_pre || cover.url_original;
  return convertToJpg(url || '');
};

const mapSearchResult = (note) => {
  const publishTimeTag = note.corner_tag_info?.find(tag => tag.type === 'publish_time');
  const coverFromNote = extractCoverUrl(note.cover);
  const coverIndex = Number.isFinite(Number(note.cover_image_index)) ? Number(note.cover_image_index) : 0;
  const coverImg = note.images_list?.[coverIndex] || note.images_list?.[0];
  const coverFromImages = coverImg?.fileid
    ? buildXhsImageUrl(coverImg.fileid)
    : convertToJpg(coverImg?.url_size_large || coverImg?.url || '');
  const coverImage = coverFromNote || coverFromImages;

  const images = (note.images_list || [])
    .map(img => {
      if (img.fileid) return buildXhsImageUrl(img.fileid);
      return convertToJpg(img.url_size_large || img.url);
    })
    .filter(Boolean);

  return {
    noteId: note.id,
    title: note.title || '',
    desc: note.desc || '',
    author: note.user?.nickname || '',
    authorAvatar: note.user?.images || '',
    coverImage,
    images,
    metrics: {
      likes: note.liked_count || 0,
      bookmarks: note.collected_count || 0,
      comments: note.comments_count || 0,
      shares: note.shared_count || 0,
    },
    publishTime: publishTimeTag?.text || '',
    xsecToken: note.xsec_token || '',
    platform: 'Xiaohongshu',
    sourceUrl: buildXiaohongshuWebUrl(note.id, note.xsec_token || '', 'pc_feed'),
  };
};

const mapTwitterSearchResult = (tweet, userById, mediaByKey) => {
  const user = userById.get(tweet.author_id) || {};
  const mediaKeys = tweet.attachments?.media_keys || [];
  const images = mediaKeys
    .map(key => mediaByKey.get(key))
    .filter(m => m && (m.type === 'photo' || m.type === 'animated_gif' || m.type === 'video'))
    .map(m => m.url || m.preview_image_url)
    .filter(url => Boolean(url) && !isTwitterPlaceholderImage(url));

  const sourceUrl = user.username
    ? `https://twitter.com/${user.username}/status/${tweet.id}`
    : `https://twitter.com/i/web/status/${tweet.id}`;
  const semanticCover = pickSemanticCover({
    text: tweet.text || '',
    seed: sourceUrl || tweet.id || user.username || ''
  });
  const coverImage = normalizeLegacyFallbackCover(images[0] || '');
  const hashtags = extractHashtagsFromText(tweet.text || '');
  const tags = Array.from(new Set([semanticCover.category, ...hashtags].filter(Boolean)));

  return {
    noteId: tweet.id,
    title: '',
    desc: tweet.text || '',
    author: user.username || user.name || '',
    authorAvatar: user.profile_image_url || '',
    coverImage,
    images,
    metrics: {
      likes: tweet.public_metrics?.like_count || 0,
      bookmarks: tweet.public_metrics?.bookmark_count || 0,
      comments: tweet.public_metrics?.reply_count || 0,
      shares: tweet.public_metrics?.retweet_count || 0,
      quotes: tweet.public_metrics?.quote_count || 0,
    },
    metricsRaw: tweet.public_metrics || {},
    publishTime: tweet.created_at || '',
    xsecToken: '',
    platform: 'Twitter',
    sourceUrl,
    coverImageSource: images[0] ? 'media' : 'none',
    tags,
  };
};

const fetchJson = async (url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const data = await response.json();
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
};

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const generateCoverImage = async (postText) => {
  const apiKey = process.env.DASHSCOPE_API_KEY;
  const appId = process.env.DASHSCOPE_APP_ID;
  if (!apiKey || !appId) return '';

  const endpoint = `https://dashscope.aliyuncs.com/api/v1/apps/${appId}/completion`;
  const truncatedText = postText.length > 500 ? postText.substring(0, 500) + '...' : postText;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      input: { prompt: truncatedText },
      parameters: {},
      debug: {}
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.code) {
    throw new Error(data.message || `Bailian API error: ${response.status}`);
  }
  const output = data.output;
  if (output?.images && output.images.length > 0) {
    return output.images[0].url || output.images[0];
  }
  if (output?.text) {
    const imgMatch = output.text.match(/!\[.*?\]\((https?:\/\/[^\)]+)\)/);
    if (imgMatch) return imgMatch[1];
    const urlMatch = output.text.match(/(https?:\/\/[^\s\)]+\.(png|jpg|jpeg|webp|gif))/i);
    if (urlMatch) return urlMatch[1];
  }
  return '';
};

const toTikhubSortType = (sort) => {
  const s = String(sort || '').trim();
  if (!s) return 'general';
  const map = {
    general: 'general',
    time_descending: 'time_descending',
    popularity_descending: 'popularity_descending',
    comment_descending: 'comment_descending',
    collect_descending: 'collect_descending'
  };
  return map[s] || 'general';
};

const toTikhubNoteType = (noteType) => {
  const s = String(noteType || '').trim();
  if (!s || s === '_0') return '不限';
  if (s === 'video' || s === '视频笔记' || s === '_1') return '视频笔记';
  if (s === 'normal' || s === '普通笔记' || s === '_2') return '普通笔记';
  return '不限';
};

const toTikhubNoteTime = (noteTime) => {
  const s = String(noteTime || '').trim();
  if (!s) return '不限';
  const map = {
    all: '不限',
    any: '不限',
    '24h': '一天内',
    '7d': '一周内',
    '6m': '半年内',
    '一天内': '一天内',
    '一周内': '一周内',
    '半年内': '半年内',
    '不限': '不限'
  };
  return map[s] || '不限';
};

const searchXiaohongshuViaJustOne = async (keyword, page, sort, noteType, noteTime, token, limit, timeoutMs = DEFAULT_TIMEOUT_MS) => {
  let url = `${API_BASE_XHS}/api/xiaohongshu/search-note/v2?token=${token}&keyword=${encodeURIComponent(keyword)}&page=${page}&sort=${sort}&noteType=${noteType}`;
  if (noteTime) {
    url += `&noteTime=${encodeURIComponent(noteTime)}`;
  }

  const { data } = await fetchJson(url, {}, timeoutMs);

  if (data.code !== 0) {
    throw new Error(data.message || `Search API error (code: ${data.code})`);
  }

  const items = data.data?.items || [];
  let notes = items
    .filter(item => item.model_type === 'note' && item.note)
    .map(item => mapSearchResult(item.note));

  if (limit && Number.isFinite(Number(limit))) {
    notes = notes.slice(0, Number(limit));
  }

  return notes;
};

const searchXiaohongshuViaTikhub = async (keyword, page, sort, noteType, noteTime, token, limit, timeoutMs = DEFAULT_TIMEOUT_MS) => {
  const endpoint = buildTikhubSearchUrl(
    process.env.TIKHUB_XHS_SEARCH_PATH, keyword, page, toTikhubSortType(sort),
    toTikhubNoteType(noteType), toTikhubNoteTime(noteTime)
  );

  const { response, data } = await fetchJson(endpoint, {
    headers: {
      Authorization: `Bearer ${token}`
    }
  }, timeoutMs);
  if (!response.ok || data?.code !== 200) {
    throw tikhubSearchError(response.status, data);
  }

  let notes = extractTikhubSearchNotes(data).map(mapSearchResult);
  if (limit && Number.isFinite(Number(limit))) {
    notes = notes.slice(0, Number(limit));
  }
  return notes;
};

const searchXiaohongshu = async (keyword, page, sort, noteType, noteTime, options) => {
  const {
    justOneToken,
    tikhubToken,
    limit,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    returnMeta = false
  } = options || {};
  const preferredProvider = String(process.env.XHS_SEARCH_PROVIDER || 'auto').toLowerCase();
  const providers = [];
  if (preferredProvider === 'tikhub') {
    if (tikhubToken) providers.push('tikhub');
    if (justOneToken) providers.push('justone');
  } else if (preferredProvider === 'justone') {
    if (justOneToken) providers.push('justone');
    if (tikhubToken) providers.push('tikhub');
  } else {
    if (tikhubToken) providers.push('tikhub');
    if (justOneToken) providers.push('justone');
  }

  const failures = [];
  for (const provider of providers) {
    try {
      if (provider === 'justone') {
        const results = await searchXiaohongshuViaJustOne(keyword, page, sort, noteType, noteTime, justOneToken, limit, timeoutMs);
        return returnMeta ? { results, provider } : results;
      }
      if (provider === 'tikhub') {
        const results = await searchXiaohongshuViaTikhub(keyword, page, sort, noteType, noteTime, tikhubToken, limit, timeoutMs);
        return returnMeta ? { results, provider } : results;
      }
    } catch (err) {
      const message = String(err?.message || '');
      const reason = /token invalid|unactivate|unauthori[sz]ed|invalid.*token|令牌无效/i.test(message)
        ? 'credential_rejected'
        : /余额|balance|credit|insufficient funds/i.test(message)
          ? 'insufficient_balance'
          : /timeout|abort/i.test(message) ? 'timeout' : 'request_failed';
      const status = Number.isInteger(err?.status) ? ` (HTTP ${err.status})` : '';
      failures.push(provider === 'tikhub' && message.startsWith('TikHub HTTP ')
        ? message : `${provider}: ${reason}${status}`);
    }
  }
  throw new Error(`Xiaohongshu providers failed (${failures.join(', ')})`);
};

const buildTwitterQuery = (keywords, opts) => {
  const safe = keywords
    .filter(Boolean)
    .map(k => `"${k.replace(/"/g, '')}"`);
  const orQuery = safe.length > 0 ? `(${safe.join(' OR ')})` : '';

  const requireTerms = opts?.requireTerms || [];
  const requireQuery = requireTerms.length > 0
    ? `(${requireTerms.map(t => `"${t.replace(/"/g, '')}"`).join(' OR ')})`
    : '';

  const pieces = [orQuery, requireQuery, 'has:media', '-is:retweet', '-is:reply'].filter(Boolean);
  return pieces.join(' ').trim();
};

const searchTwitterByQuery = async (query, limit, bearerToken, sortOrder = 'relevancy') => {
  const maxResults = Math.min(Math.max(Number(limit) || 20, 10), 100);
  const endpoint = `https://api.x.com/2/tweets/search/recent?query=${encodeURIComponent(query)}&max_results=${maxResults}&sort_order=${encodeURIComponent(sortOrder)}&tweet.fields=created_at,public_metrics,author_id,attachments&expansions=author_id,attachments.media_keys&user.fields=username,name,profile_image_url&media.fields=type,url,preview_image_url`;

  const { response, data } = await fetchJson(endpoint, {
    headers: {
      'Authorization': `Bearer ${bearerToken}`
    }
  });
  if (!response.ok || data.errors) {
    const message = data.errors?.[0]?.message || `X API error: ${response.status}`;
    throw new Error(message);
  }

  const tweets = data.data || [];
  const users = data.includes?.users || [];
  const media = data.includes?.media || [];

  const userById = new Map(users.map(u => [u.id, u]));
  const mediaByKey = new Map(media.map(m => [m.media_key, m]));

  return tweets.map(tweet => mapTwitterSearchResult(tweet, userById, mediaByKey));
};

const searchTwitter = async (keywordsOrKeyword, limit, bearerToken, queryOpts) => {
  const keywords = Array.isArray(keywordsOrKeyword) ? keywordsOrKeyword : [keywordsOrKeyword];
  const query = buildTwitterQuery(keywords, queryOpts);
  return searchTwitterByQuery(query, limit, bearerToken, 'relevancy');
};

const detectTriggerSource = (req) => {
  const vercelCron = String(req.headers?.['x-vercel-cron'] || '').toLowerCase();
  if (vercelCron === '1' || vercelCron === 'true') return 'vercel_cron';
  const ua = String(req.headers?.['user-agent'] || '').toLowerCase();
  if (ua.includes('vercel')) return 'vercel_cron';
  return 'manual';
};

const summarizeApiCalls = (trace) => {
  const rows = Array.isArray(trace) ? trace : [];
  const byPlatform = {};
  const byProvider = {};
  let callsWithResults = 0;

  for (const row of rows) {
    const platform = String(row?.platform || 'unknown');
    const provider = String(row?.provider || 'unknown');
    const resultCount = Number(row?.resultCount || 0);
    if (resultCount > 0) callsWithResults += 1;

    if (!byPlatform[platform]) byPlatform[platform] = { calls: 0, callsWithResults: 0, results: 0 };
    byPlatform[platform].calls += 1;
    byPlatform[platform].results += resultCount;
    if (resultCount > 0) byPlatform[platform].callsWithResults += 1;

    if (!byProvider[provider]) byProvider[provider] = { calls: 0, callsWithResults: 0, results: 0 };
    byProvider[provider].calls += 1;
    byProvider[provider].results += resultCount;
    if (resultCount > 0) byProvider[provider].callsWithResults += 1;
  }

  return {
    totalCalls: rows.length,
    callsWithResults,
    callsWithoutResults: rows.length - callsWithResults,
    byPlatform,
    byProvider
  };
};

const persistCronRunLog = async (supabase, payload) => {
  try {
    const { error } = await supabase
      .from('cron_run_logs')
      .insert(payload);
    if (error) {
      console.warn('[cron-monitor] failed to write cron_run_logs:', error.message || error);
    }
    if (payload.trigger_source === 'vercel_cron' || payload.success) {
      waitUntil(prepareHomepage().catch(() => console.warn('[cron-monitor] homepage refresh failed')));
    }
  } catch (err) {
    console.warn('[cron-monitor] failed to write cron_run_logs:', err?.message || err);
  }
};

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const host = req.headers?.host || 'localhost';
  const requestUrl = new URL(req.url || '/', `https://${host}`);
  const getQueryParam = (key) => requestUrl.searchParams.get(key);
  const legacyToken = getQueryParam('token');
  requestUrl.searchParams.delete('token');
  const requestQuery = Object.fromEntries(requestUrl.searchParams.entries());
  const triggerSource = detectTriggerSource(req);
  const runStartedAt = Date.now();
  const apiCallTrace = [];
  let runtimeGuardTriggered = false;
  let intendedPlatforms = DEFAULT_PLATFORMS;
  let platformStats = [];
  let platformErrors = [];
  let platformTotals = {
    twitter: { fetched: 0, output: 0, completed: false, completedCalls: 0 },
    xiaohongshu: { fetched: 0, output: 0, completed: false, completedCalls: 0 }
  };
  let funnel = {
    fetched: 0,
    afterMinInteraction: 0,
    afterRecent: 0,
    afterAI: 0,
    afterQuality: 0,
    candidates: 0
  };
  let platformFunnel = {
    twitter: { fetched: 0, afterMinInteraction: 0, afterRecent: 0, afterAI: 0, afterQuality: 0 },
    xiaohongshu: { fetched: 0, afterMinInteraction: 0, afterRecent: 0, afterAI: 0, afterQuality: 0 }
  };
  let keywordExecution = {};
  let effectivePayload = {};
  let fallbackCoverCount = 0;
  let snapshotCleanup = {
    candidateCount: 0,
    protectedCount: 0,
    deletedCount: 0,
    truncated: false,
    errors: []
  };
  let topicRadar = {
    status: 'skipped',
    reason: 'collection_not_completed',
    cardsRead: 0,
    cardsAccepted: 0,
    clusters: 0,
    topicsInserted: 0,
    topicsUpdated: 0,
    sourceLinksUpserted: 0,
    briefsGenerated: 0,
    briefsReused: 0,
    briefsFallback: 0,
    errors: []
  };
  let resultSummary = {
    inserted: 0,
    updatedExisting: 0,
    updatedTasks: 0,
    candidates: 0,
    tasksRun: 0
  };

  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret) {
    const token = req.headers['x-cron-secret'] || legacyToken;
    if (req.headers.authorization !== `Bearer ${cronSecret}` && token !== cronSecret) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }

  const supabase = getSupabaseClient();
  if (!supabase) {
    const error = 'Supabase service role not configured';
    const runHealth = classifyMonitorRun({
      intendedPlatforms,
      platformTotals,
      candidateCount: 0,
      platformErrors: [{ platform: 'system', error }],
      failed: true
    });
    return res.status(500).json({ error, topicRadar, runHealth });
  }

  let ownerId = null;
  let ownerUsername = String(process.env.CRON_OWNER_USERNAME || 'xiaoci').trim().replace(/^@+/, '').toLowerCase();

  try {
    const ownerContext = await getCronOwnerContext(supabase);
    ownerId = ownerContext.ownerId;
    ownerUsername = ownerContext.username;
    const isNearTimeout = () => (Date.now() - runStartedAt) >= SOFT_TIMEOUT_GUARD_MS;

    const overrideDays = Number(getQueryParam('days'));
    const overrideTwitterDays = Number(getQueryParam('twitter_days'));
    const overrideMin = Number(getQueryParam('min'));
    const overrideTrustedMin = Number(getQueryParam('trusted_min'));
    const overrideLimit = Number(getQueryParam('limit'));
    const overrideTasks = Number(getQueryParam('tasks'));
    const overrideParallel = String(getQueryParam('parallel') || '').toLowerCase();
    const overrideSplit = String(getQueryParam('split') || '').toLowerCase();
    const hasOverrideSplit = overrideSplit !== '';
    const overridePlatform = String(getQueryParam('platform') || '').toLowerCase();
    const overrideXhsTasks = Number(getQueryParam('xhs_tasks'));
    const overrideXhsTimeoutMs = Number(getQueryParam('xhs_timeout'));
    const overrideXhsRetries = Number(getQueryParam('xhs_retries'));
    const overrideXhsDelayMs = Number(getQueryParam('xhs_delay'));
    const rebuildRaw = String(getQueryParam('rebuild') || '').toLowerCase();
    const rebuildOnly = rebuildRaw === '1' || rebuildRaw === 'true';

    const effectiveRecentDays = Number.isFinite(overrideDays) && overrideDays > 0 ? overrideDays : RECENT_DAYS;
    const effectiveTwitterDays = Number.isFinite(overrideTwitterDays) && overrideTwitterDays > 0 ? overrideTwitterDays : TWITTER_RECENT_DAYS;
    let effectiveMinInteraction = Number.isFinite(overrideMin) && overrideMin >= 0 ? overrideMin : DEFAULT_MIN_INTERACTION;
    let effectiveTrustedMinInteraction = Number.isFinite(overrideTrustedMin) && overrideTrustedMin >= 0
      ? overrideTrustedMin
      : DEFAULT_TRUSTED_MIN_INTERACTION;
    const effectiveLimit = Number.isFinite(overrideLimit) && overrideLimit > 0 ? overrideLimit : DEFAULT_LIMIT;
    const effectiveMaxTasks = Number.isFinite(overrideTasks) && overrideTasks > 0 ? overrideTasks : MAX_TASKS_PER_RUN;
    const requestedXhsTasks = Number.isFinite(overrideXhsTasks) && overrideXhsTasks > 0
      ? Math.floor(overrideXhsTasks)
      : effectiveMaxTasks;
    const parallel = overrideParallel === '1' || overrideParallel === 'true';
    let effectiveSplit = overrideSplit === '1' || overrideSplit === 'true';
    const effectivePlatforms = overridePlatform === 'twitter'
      ? ['twitter']
      : overridePlatform === 'xiaohongshu' || overridePlatform === 'xhs'
        ? ['xiaohongshu']
        : DEFAULT_PLATFORMS;
    intendedPlatforms = effectivePlatforms;
    const justOneToken = process.env.JUSTONEAPI_TOKEN;
    const tikhubToken = process.env.TIKHUB_API_TOKEN;
    const xBearerToken = process.env.X_API_BEARER_TOKEN;

    if (rebuildOnly) {
      const runHealth = classifyMonitorRun({
        intendedPlatforms: [],
        platformTotals: {},
        candidateCount: 0,
        platformErrors: [],
        runtimeGuardTriggered: false,
        skipped: true,
        skipReason: 'rebuild_only'
      });
      const snapshotId = new Date().toISOString();
      const snapshotTag = `snapshot:${snapshotId}`;

      const { data: trendRows, error: trendError } = await supabase
        .from('knowledge_cards')
        .select('id, tags')
        .eq('owner_id', ownerId)
        .eq('is_trending', true);

      if (trendError) {
        throw new Error(trendError.message || 'Failed to load trending cards');
      }

      let updatedExisting = 0;
      for (const row of trendRows || []) {
        const tags = Array.isArray(row.tags) ? row.tags : [];
        const mergedTags = Array.from(new Set([...stripSnapshotTags(tags), snapshotTag]));
        const { error: updateError } = await supabase
          .from('knowledge_cards')
          .update({ tags: mergedTags, is_trending: true })
          .eq('owner_id', ownerId)
          .eq('id', row.id);
        if (updateError) {
          throw new Error(updateError.message || 'Failed to update trending snapshot tags');
        }
        updatedExisting += 1;
      }

      // Keep only the latest 5 snapshots (re-read to include the new snapshot tag)
      const { data: refreshedRows, error: refreshError } = await supabase
        .from('knowledge_cards')
        .select('id, tags')
        .eq('owner_id', ownerId)
        .eq('is_trending', true);

      if (refreshError) {
        throw new Error(refreshError.message || 'Failed to reload trending cards');
      }

      snapshotCleanup = {
        ...snapshotCleanup,
        skipped: true,
        reason: 'topic_projection_not_run'
      };

      return res.status(200).json({
        mode: 'rebuild',
        updatedExisting,
        totalTrending: (refreshedRows || []).length,
        snapshot: snapshotTag,
        owner: ownerContext.username,
        snapshotCleanup,
        topicRadar: { ...topicRadar, reason: 'rebuild_only' },
        runHealth
      });
    }

    if ((!justOneToken && !tikhubToken) && !xBearerToken) {
      throw new Error('No upstream API tokens configured');
    }

    const { data: settingRows, error: settingsError } = await supabase
      .from('monitor_settings')
      .select('key, value')
      .eq('owner_id', ownerId)
      .in('key', ['min_engagement', 'trusted_min_engagement', 'split_keywords', 'twitter_split_keywords', 'auto_update_enabled']);
    if (settingsError) {
      console.warn('[cron-monitor] failed to read monitor_settings:', settingsError.message || settingsError);
    }
    const settingsMap = new Map((settingRows || []).map((row) => [row.key, row.value]));
    const dbMinRaw = Number(settingsMap.get('min_engagement'));
    const dbTrustedMinRaw = Number(settingsMap.get('trusted_min_engagement'));
    const dbSplitRaw = String(settingsMap.get('split_keywords') || settingsMap.get('twitter_split_keywords') || '').toLowerCase();
    const dbAutoUpdateRaw = String(settingsMap.get('auto_update_enabled') || '').toLowerCase();
    const autoUpdateEnabled = dbAutoUpdateRaw === '1' || dbAutoUpdateRaw === 'true';
    if (!(Number.isFinite(overrideMin) && overrideMin >= 0)) {
      effectiveMinInteraction = Number.isFinite(dbMinRaw) && dbMinRaw >= 0
        ? dbMinRaw
        : DEFAULT_MIN_INTERACTION;
    }
    if (!(Number.isFinite(overrideTrustedMin) && overrideTrustedMin >= 0)) {
      effectiveTrustedMinInteraction = Number.isFinite(dbTrustedMinRaw) && dbTrustedMinRaw >= 0
        ? dbTrustedMinRaw
        : DEFAULT_TRUSTED_MIN_INTERACTION;
    }
    if (!hasOverrideSplit) {
      effectiveSplit = dbSplitRaw === '1' || dbSplitRaw === 'true';
    }

    if (triggerSource === 'vercel_cron' && !autoUpdateEnabled) {
      const runHealth = classifyMonitorRun({
        intendedPlatforms,
        platformTotals,
        candidateCount: 0,
        platformErrors: [],
        runtimeGuardTriggered: false,
        skipped: true,
        skipReason: 'auto_update_disabled'
      });
      effectivePayload = {
        auto_update_enabled: autoUpdateEnabled,
        split: effectiveSplit
      };
      resultSummary = {
        inserted: 0,
        updatedExisting: 0,
        updatedTasks: 0,
        candidates: 0,
        tasksRun: 0,
        skipped: true,
        skipReason: 'auto_update_disabled',
        topicRadar: { ...topicRadar, reason: 'auto_update_disabled' },
        runHealth
      };
      await persistCronRunLog(supabase, {
        owner_id: ownerId,
        trigger_source: triggerSource,
        request_method: req.method,
        request_url: requestUrl.toString(),
        query_params: requestQuery,
        effective_params: effectivePayload,
        keyword_execution: {},
        api_call_trace: [],
        api_calls_summary: summarizeApiCalls([]),
        funnel,
        platform_funnel: platformFunnel,
        platform_stats: [],
        platform_totals: platformTotals,
        platform_errors: [],
        result_summary: resultSummary,
        runtime_ms: Date.now() - runStartedAt,
        runtime_guard_triggered: false,
        success: true,
        error_message: null
      });
      return res.status(200).json({
        skipped: true,
        reason: 'auto_update_disabled',
        message: 'Auto update is disabled by monitor_settings.auto_update_enabled=false',
        topicRadar: { ...topicRadar, reason: 'auto_update_disabled' },
        runHealth
      });
    }

    const defaultXhsTimeoutMs = effectiveSplit ? 8000 : DEFAULT_TIMEOUT_MS;
    const defaultXhsRetries = effectiveSplit ? 1 : XHS_RETRIES;
    const defaultXhsDelayMs = effectiveSplit ? 250 : XHS_DELAY_MS;
    const effectiveXhsTimeoutMs = Number.isFinite(overrideXhsTimeoutMs) && overrideXhsTimeoutMs >= 1000
      ? Math.floor(overrideXhsTimeoutMs)
      : defaultXhsTimeoutMs;
    const effectiveXhsRetries = Number.isFinite(overrideXhsRetries) && overrideXhsRetries >= 0
      ? Math.floor(overrideXhsRetries)
      : defaultXhsRetries;
    const effectiveXhsDelayMs = Number.isFinite(overrideXhsDelayMs) && overrideXhsDelayMs >= 0
      ? Math.floor(overrideXhsDelayMs)
      : defaultXhsDelayMs;
    const effectiveXhsTasks = effectiveSplit
      ? DEFAULT_MONITOR_KEYWORDS.length
      : Math.min(DEFAULT_MONITOR_KEYWORDS.length, Math.max(1, requestedXhsTasks));

    const { data: keywordRows, error: keywordError } = await supabase
      .from('quality_keywords')
      .select('keyword, type')
      .eq('owner_id', ownerId);
    if (keywordError) {
      console.warn('[cron-monitor] failed to read quality_keywords:', keywordError.message || keywordError);
    }
    const positiveKeywords = (keywordRows || [])
      .filter(k => k?.type === 'positive' && k?.keyword)
      .map(k => String(k.keyword).trim())
      .filter(Boolean);
    const blacklistKeywords = (keywordRows || [])
      .filter(k => k?.type === 'blacklist' && k?.keyword)
      .map(k => String(k.keyword).trim())
      .filter(Boolean);
    const effectivePositiveKeywords = positiveKeywords.length > 0 ? positiveKeywords : QUALITY_FALLBACK_POSITIVE;
    const effectiveBlacklistKeywords = blacklistKeywords.length > 0 ? blacklistKeywords : QUALITY_FALLBACK_BLACKLIST;

    const { data: trustedRows, error: trustedError } = await supabase
      .from('trusted_accounts')
      .select('handle, platform')
      .eq('owner_id', ownerId)
      .eq('platform', 'twitter');
    if (trustedError) {
      console.warn('[cron-monitor] failed to read trusted_accounts:', trustedError.message || trustedError);
    }
    const trustedHandles = (trustedRows || [])
      .map(row => String(row?.handle || '').replace(/^@+/, '').trim().toLowerCase())
      .filter(Boolean);
    const trustedHandleSet = new Set(trustedHandles);

    const shouldRunXhs = effectivePlatforms.includes('xiaohongshu');
    const xhsKeywordPool = shouldRunXhs ? DEFAULT_MONITOR_KEYWORDS.slice(0, effectiveXhsTasks) : [];
    const keywordJobs = shouldRunXhs
      ? xhsKeywordPool.map(keyword => ({
        keyword,
        platforms: effectivePlatforms
      }))
      : [{
        keyword: DEFAULT_MONITOR_KEYWORDS[0],
        platforms: effectivePlatforms
      }];
    const tasksToRun = keywordJobs;
    const twitterKeywordPool = DEFAULT_MONITOR_KEYWORDS.slice(0, effectiveMaxTasks);
    const twitterSplitKeywordPool = [...DEFAULT_MONITOR_KEYWORDS];
    const twitterQueryOpts = {
      requireTerms: TWITTER_REQUIRE_TERMS
    };
    keywordExecution = {
      split: effectiveSplit,
      twitter: {
        mode: effectiveSplit ? 'per_keyword_api_calls' : 'single_or_query',
        keywords: effectiveSplit ? twitterSplitKeywordPool : twitterKeywordPool,
        keywordCount: effectiveSplit ? twitterSplitKeywordPool.length : twitterKeywordPool.length,
        queryOperator: effectiveSplit ? 'single keyword per call' : 'OR',
        requireTerms: TWITTER_REQUIRE_TERMS
      },
      xiaohongshu: {
        mode: 'per_keyword_api_calls',
        keywords: xhsKeywordPool,
        keywordCount: xhsKeywordPool.length,
        configuredTasks: requestedXhsTasks,
        effectiveTasks: xhsKeywordPool.length,
        splitNote: !shouldRunXhs
          ? 'platform=twitter 时不执行 XHS 调用'
          : effectiveSplit
          ? 'split=1 时固定全量 17 个关键词，xhs_tasks 参数被忽略'
          : 'split=0 时按 xhs_tasks 生效'
      }
    };
    effectivePayload = {
      platforms: intendedPlatforms,
      days: effectiveRecentDays,
      twitter_days: effectiveTwitterDays,
      minInteraction: effectiveMinInteraction,
      trustedMinInteraction: effectiveTrustedMinInteraction,
      qualityBypassInteraction: HIGH_ENGAGEMENT_QUALITY_BYPASS,
      limit: effectiveLimit,
      tasks: effectiveMaxTasks,
      xhs_tasks: xhsKeywordPool.length,
      xhs_timeout: effectiveXhsTimeoutMs,
      xhs_retries: effectiveXhsRetries,
      xhs_delay: effectiveXhsDelayMs,
      parallel,
      split: effectiveSplit,
      splitNote: effectiveSplit ? 'split=1 已固定全量 17 个 XHS 关键词' : '',
      twitter_require_terms: TWITTER_REQUIRE_TERMS,
      qualityPositiveCount: effectivePositiveKeywords.length,
      qualityBlacklistCount: effectiveBlacklistKeywords.length,
      trustedHandles: trustedHandles.length
      ,
      auto_update_enabled: autoUpdateEnabled
    };

    const allResults = [];
    platformStats = [];
    platformErrors = [];
    platformTotals = {
      twitter: { fetched: 0, output: 0, completed: false, completedCalls: 0 },
      xiaohongshu: { fetched: 0, output: 0, completed: false, completedCalls: 0 }
    };
    platformFunnel = {
      twitter: { fetched: 0, afterMinInteraction: 0, afterRecent: 0, afterAI: 0, afterQuality: 0 },
      xiaohongshu: { fetched: 0, afterMinInteraction: 0, afterRecent: 0, afterAI: 0, afterQuality: 0 }
    };
    const twitterSamples = [];
    funnel = {
      fetched: 0,
      afterMinInteraction: 0,
      afterRecent: 0,
      afterAI: 0,
      afterQuality: 0,
      candidates: 0
    };
    const engagementDebug = [];
    runtimeGuardTriggered = false;
    const snapshotId = new Date().toISOString();
    const snapshotTag = `snapshot:${snapshotId}`;
    const updatedTasks = [];

    const pgyEnabled = Boolean(triggerSource === 'vercel_cron' && req.method === 'GET' &&
      cronSecret && req.headers.authorization === 'Bearer ' + cronSecret &&
      tikhubToken && shouldRunXhs && process.env.XHS_PGY_FALLBACK !== 'off');
    effectivePayload.pgy_fallback = pgyEnabled;
    const leaderboard = createLeaderboardFallback({
      scheduled: pgyEnabled, token: tikhubToken, days: effectiveRecentDays,
      limit: effectiveLimit, timeoutMs: effectiveXhsTimeoutMs, trace: apiCallTrace,
    });

    let twitterQueried = false;
    let trustedQueryRan = false;

    for (const task of tasksToRun) {
      if (isNearTimeout()) {
        runtimeGuardTriggered = true;
        console.warn('[cron-monitor] runtime guard triggered before processing all tasks');
        break;
      }
      const platforms = (task.platforms && task.platforms.length > 0) ? task.platforms : DEFAULT_PLATFORMS;
      const runOne = async (p) => {
        const platformName = p === 'Twitter' || p === 'twitter' ? 'twitter' : 'xiaohongshu';
        try {
          if (platformName === 'twitter') {
            if (twitterQueried) {
              return [];
            }
            if (!xBearerToken) {
              platformErrors.push({ platform: 'twitter', error: 'X API Bearer Token not configured' });
              return [];
            }
            let keywordResults = [];
            let twitterCompletedCalls = 0;
            if (effectiveSplit) {
              const runKeywordSearch = async (keyword) => {
                const query = buildTwitterQuery([keyword], twitterQueryOpts);
                const startedAt = Date.now();
                try {
                  const oneKeywordResults = await searchTwitterByQuery(query, effectiveLimit, xBearerToken, 'relevancy');
                  apiCallTrace.push({
                    platform: 'twitter',
                    provider: 'x_recent_search',
                    queryMode: 'per_keyword',
                    keyword,
                    query,
                    limit: effectiveLimit,
                    attempt: 1,
                    resultCount: oneKeywordResults.length,
                    hasResults: oneKeywordResults.length > 0,
                    durationMs: Date.now() - startedAt
                  });
                  twitterCompletedCalls += 1;
                  return oneKeywordResults;
                } catch (err) {
                  apiCallTrace.push({
                    platform: 'twitter',
                    provider: 'x_recent_search',
                    queryMode: 'per_keyword',
                    keyword,
                    query,
                    limit: effectiveLimit,
                    attempt: 1,
                    resultCount: 0,
                    hasResults: false,
                    durationMs: Date.now() - startedAt,
                    error: err.message || 'Unknown error'
                  });
                  platformErrors.push({
                    platform: 'twitter',
                    error: `split-keyword "${keyword}": ${err.message || 'Unknown error'}`
                  });
                  return [];
                }
              };

              if (parallel) {
                const splitResponses = await Promise.all(twitterSplitKeywordPool.map(runKeywordSearch));
                keywordResults = splitResponses.flat();
              } else {
                for (const keyword of twitterSplitKeywordPool) {
                  const oneKeywordResults = await runKeywordSearch(keyword);
                  keywordResults.push(...oneKeywordResults);
                }
              }
            } else {
              const query = buildTwitterQuery(twitterKeywordPool, twitterQueryOpts);
              const startedAt = Date.now();
              keywordResults = await searchTwitterByQuery(query, effectiveLimit, xBearerToken, 'relevancy');
              twitterCompletedCalls += 1;
              apiCallTrace.push({
                platform: 'twitter',
                provider: 'x_recent_search',
                queryMode: 'single_or_query',
                keywords: twitterKeywordPool,
                query,
                limit: effectiveLimit,
                attempt: 1,
                resultCount: keywordResults.length,
                hasResults: keywordResults.length > 0,
                durationMs: Date.now() - startedAt
              });
            }
            let trustedResults = [];
            if (!trustedQueryRan && trustedHandles.length > 0) {
              trustedQueryRan = true;
              const trustedQuery = `(${trustedHandles.map(handle => `from:${handle}`).join(' OR ')}) -is:retweet -is:reply`;
              try {
                const trustedLimit = Math.min(Math.max(effectiveLimit * Math.min(trustedHandles.length, 3), 10), 100);
                const startedAt = Date.now();
                trustedResults = await searchTwitterByQuery(trustedQuery, trustedLimit, xBearerToken, 'recency');
                twitterCompletedCalls += 1;
                apiCallTrace.push({
                  platform: 'twitter',
                  provider: 'x_recent_search',
                  queryMode: 'trusted_accounts_feed',
                  query: trustedQuery,
                  limit: trustedLimit,
                  attempt: 1,
                  resultCount: trustedResults.length,
                  hasResults: trustedResults.length > 0,
                  durationMs: Date.now() - startedAt
                });
              } catch (trustedErr) {
                apiCallTrace.push({
                  platform: 'twitter',
                  provider: 'x_recent_search',
                  queryMode: 'trusted_accounts_feed',
                  query: trustedQuery,
                  limit: effectiveLimit,
                  attempt: 1,
                  resultCount: 0,
                  hasResults: false,
                  error: trustedErr.message || 'Unknown error'
                });
                platformErrors.push({
                  platform: 'twitter',
                  error: `trusted-feed: ${trustedErr.message || 'Unknown error'}`
                });
              }
            }
            const results = [...keywordResults, ...trustedResults];
            for (const item of results) {
              const author = String(item?.author || '').toLowerCase();
              if (trustedHandleSet.has(author)) {
                item._fromTrustedAccount = true;
              }
            }
            twitterQueried = true;
            platformStats.push({
              platform: 'twitter',
              count: results.length,
              keywordCount: keywordResults.length,
              trustedCount: trustedResults.length,
              split: effectiveSplit,
              keywordTasks: effectiveSplit ? twitterSplitKeywordPool.length : twitterKeywordPool.length,
              keywordMode: effectiveSplit ? 'per_keyword_api_calls' : 'single_or_query'
            });
            if (twitterCompletedCalls > 0) {
              platformTotals.twitter.completed = true;
              platformTotals.twitter.completedCalls += twitterCompletedCalls;
            }
            platformTotals.twitter.fetched += results.length;
            return results;
          }
          if (!justOneToken && !tikhubToken) {
            platformErrors.push({ platform: 'xiaohongshu', error: 'Xiaohongshu provider token not configured' });
            return [];
          }
          let results = [];
          let usedProvider = 'unknown';
          let lastError = null;
          for (let attempt = 0; attempt <= effectiveXhsRetries; attempt += 1) {
            const startedAt = Date.now();
            try {
              const response = await searchXiaohongshu(task.keyword, 1, attempt === 0 ? 'popularity_descending' : 'general', '_0', undefined, {
                justOneToken,
                tikhubToken,
                limit: effectiveLimit,
                timeoutMs: effectiveXhsTimeoutMs,
                returnMeta: true
              });
              results = Array.isArray(response) ? response : (response?.results || []);
              usedProvider = response?.provider || 'unknown';
              apiCallTrace.push({
                platform: 'xiaohongshu',
                provider: usedProvider,
                queryMode: 'per_keyword',
                keyword: task.keyword,
                limit: effectiveLimit,
                timeoutMs: effectiveXhsTimeoutMs,
                retriesConfigured: effectiveXhsRetries,
                delayMs: effectiveXhsDelayMs,
                attempt: attempt + 1,
                resultCount: results.length,
                hasResults: results.length > 0,
                durationMs: Date.now() - startedAt
              });
              lastError = null;
              break;
            } catch (err) {
              lastError = err;
              apiCallTrace.push({
                platform: 'xiaohongshu',
                provider: usedProvider,
                queryMode: 'per_keyword',
                keyword: task.keyword,
                limit: effectiveLimit,
                timeoutMs: effectiveXhsTimeoutMs,
                retriesConfigured: effectiveXhsRetries,
                delayMs: effectiveXhsDelayMs,
                attempt: attempt + 1,
                resultCount: 0,
                hasResults: false,
                durationMs: Date.now() - startedAt,
                error: err.message || 'Unknown error'
              });
              if (attempt < effectiveXhsRetries) {
                await sleep(effectiveXhsDelayMs);
              }
            }
          }
          if (lastError) {
            // Paid fallback is deliberately outside the retry loop. Empty search is a success.
            if (isNearTimeout()) {
              runtimeGuardTriggered = true;
              throw lastError;
            }
            results = await leaderboard(task.keyword, lastError);
            usedProvider = 'tikhub_pgy';
          }
          platformTotals.xiaohongshu.completed = true;
          platformTotals.xiaohongshu.completedCalls += 1;
          // Rate-limit between XHS calls to reduce timeouts
          await sleep(effectiveXhsDelayMs);
          platformStats.push({
            platform: 'xiaohongshu',
            count: results.length,
            keyword: task.keyword,
            keywordMode: 'per_keyword_api_calls',
            provider: usedProvider
          });
          platformTotals.xiaohongshu.fetched += results.length;
          return results;
        } catch (err) {
          platformErrors.push({ platform: platformName, error: err.message || 'Unknown error' });
          return [];
        }
      };

      let responses = [];
      if (parallel) {
        responses = await Promise.all(platforms.map(runOne));
      } else {
        for (const p of platforms) {
          responses.push(await runOne(p));
        }
      }

      let results = responses.flat();
      funnel.fetched += results.length;
      for (const item of results) {
        if (item.platform === 'Twitter') platformFunnel.twitter.fetched += 1;
        if (item.platform === 'Xiaohongshu') platformFunnel.xiaohongshu.fetched += 1;
        if (item.platform === 'Twitter' && twitterSamples.length < 5 && item.sourceUrl) {
          twitterSamples.push({
            url: item.sourceUrl,
            text: item.desc?.slice(0, 120) || '',
            metrics: item.metricsRaw || item.metrics || {}
          });
        }
      }

      const minValue = effectiveMinInteraction;
      if (minValue > 0) {
        results = results.filter((r) => {
          const interaction = computeInteraction(r);
          const isTrusted = Boolean(r._fromTrustedAccount);
          const appliedMin = isTrusted ? effectiveTrustedMinInteraction : minValue;
          const passed = interaction >= appliedMin;
          if (engagementDebug.length < 40) {
            engagementDebug.push({
              platform: r.platform,
              author: r.author || '',
              trustedBypass: false,
              isTrusted,
              interaction,
              minValue: appliedMin,
              passed,
              url: r.sourceUrl || ''
            });
          }
          return passed;
        });
      }
      funnel.afterMinInteraction += results.length;
      for (const item of results) {
        if (item.platform === 'Twitter') platformFunnel.twitter.afterMinInteraction += 1;
        if (item.platform === 'Xiaohongshu') platformFunnel.xiaohongshu.afterMinInteraction += 1;
      }

      results = results.filter((r) => {
        const windowDays = r.platform === 'Twitter' ? effectiveTwitterDays : effectiveRecentDays;
        return isRecentEnough(r.publishTime, windowDays);
      });
      funnel.afterRecent += results.length;
      for (const item of results) {
        if (item.platform === 'Twitter') platformFunnel.twitter.afterRecent += 1;
        if (item.platform === 'Xiaohongshu') platformFunnel.xiaohongshu.afterRecent += 1;
      }
      results = results.filter((r) => isAIRelevant(`${r.title || ''}\n${r.desc || ''}`));
      funnel.afterAI += results.length;
      for (const item of results) {
        if (item.platform === 'Twitter') platformFunnel.twitter.afterAI += 1;
        if (item.platform === 'Xiaohongshu') platformFunnel.xiaohongshu.afterAI += 1;
      }

      results = results.filter((r) => {
        const interaction = computeInteraction(r);
        if (interaction >= HIGH_ENGAGEMENT_QUALITY_BYPASS) {
          return true;
        }
        return passesQualityFilter(r, effectivePositiveKeywords, effectiveBlacklistKeywords);
      });
      funnel.afterQuality += results.length;
      for (const item of results) {
        if (item.platform === 'Twitter') platformFunnel.twitter.afterQuality += 1;
        if (item.platform === 'Xiaohongshu') platformFunnel.xiaohongshu.afterQuality += 1;
      }

      allResults.push(...results);
      for (const item of results) {
        if (item.platform === 'Twitter') platformTotals.twitter.output += 1;
        if (item.platform === 'Xiaohongshu') platformTotals.xiaohongshu.output += 1;
      }

      // No tracking_tasks updates in keyword-pool mode
    }

    const factEvidence = await collectPrimarySourceEvidence({
      now: snapshotId,
      env: process.env,
      fetchImpl: globalThis.fetch,
    });
    intendedPlatforms = [...effectivePlatforms, ...factEvidence.intendedPlatforms];
    platformTotals = {
      ...platformTotals,
      ...factEvidence.platformTotals,
    };
    platformErrors.push(...factEvidence.platformErrors);
    allResults.push(...factEvidence.signals);
    effectivePayload = {
      ...effectivePayload,
      factSources: factEvidence.config,
    };
    for (const platform of factEvidence.intendedPlatforms) {
      const totals = factEvidence.platformTotals[platform];
      platformStats.push({
        platform,
        count: totals?.output || 0,
        configuredCalls: totals?.configuredCalls || 0,
        completedCalls: totals?.completedCalls || 0,
      });
    }

    const uniqueByUrl = new Map();
    for (const r of allResults) {
      if (!r?.sourceUrl) continue;
      const key = r.platform === 'Xiaohongshu' ? normalizeSourceUrl(r.sourceUrl) : r.sourceUrl;
      if (!uniqueByUrl.has(key) || r.provider !== 'tikhub_pgy') uniqueByUrl.set(key, r);
    }
    const candidates = Array.from(uniqueByUrl.values());
    funnel.candidates = candidates.length;
    fallbackCoverCount = 0;
    for (const item of candidates) {
      if (item?.platform !== 'Twitter') continue;
      item.coverImage = normalizeLegacyFallbackCover(item.coverImage || '');
      if (!item.coverImage || isTwitterPlaceholderImage(item.coverImage)) {
        const seed = item.sourceUrl || item.noteId || `${item.author || ''}-${item.publishTime || ''}`;
        try {
          const generated = await generateCoverImage(`${item.title || ''}\n${item.desc || ''}`);
          if (generated) {
            item.coverImage = generated;
            item.coverImageSource = 'generated_bailian';
          }
        } catch (coverErr) {
          console.warn('[cron-monitor] Bailian cover generation failed:', coverErr?.message || coverErr);
        }
        if (!item.coverImage || isTwitterPlaceholderImage(item.coverImage)) {
          const semanticCover = pickSemanticCover({
            text: `${item.title || ''}\n${item.desc || ''}`,
            seed
          });
          item.coverImage = semanticCover.coverImage;
          item.coverImageSource = semanticCover.coverImageSource;
        }
      }
      if (isFallbackCoverPath(item.coverImage)) {
        fallbackCoverCount += 1;
      }
    }

    if (candidates.length === 0) {
      console.log('[cron-monitor] no candidates after filters', {
        effectiveMinInteraction,
        effectiveTrustedMinInteraction,
        positiveKeywords: effectivePositiveKeywords.length,
        blacklistKeywords: effectiveBlacklistKeywords.length,
        trustedHandles: trustedHandles.length,
        fallbackCoverCount,
        funnel
      });
      console.log('[cron-monitor] engagement debug sample', engagementDebug.slice(0, 10));
      const apiCallsSummary = summarizeApiCalls(apiCallTrace);
      const responsePayload = {
        inserted: 0,
        updatedTasks: updatedTasks.length,
        effective: effectivePayload,
        keywordExecution,
        apiCallsSummary,
        funnel,
        platformFunnel,
        platformStats,
        fallbackCoverCount,
        runtimeMs: Date.now() - runStartedAt,
        runtimeGuardTriggered,
        engagementDebug: engagementDebug.slice(0, 20),
        topicRadar: { ...topicRadar, reason: 'no_candidates' },
        platformErrors
      };
      const runHealth = classifyMonitorRun({
        intendedPlatforms,
        platformTotals,
        candidateCount: candidates.length,
        platformErrors,
        runtimeGuardTriggered
      });
      responsePayload.runHealth = runHealth;
      resultSummary = {
        inserted: 0,
        updatedExisting: 0,
        updatedTasks: updatedTasks.length,
        candidates: 0,
        tasksRun: tasksToRun.length,
        topicRadar: { ...topicRadar, reason: 'no_candidates' },
        runHealth
      };
      await persistCronRunLog(supabase, {
        owner_id: ownerId,
        trigger_source: triggerSource,
        request_method: req.method,
        request_url: requestUrl.toString(),
        query_params: requestQuery,
        effective_params: effectivePayload,
        keyword_execution: keywordExecution,
        api_call_trace: apiCallTrace,
        api_calls_summary: apiCallsSummary,
        funnel,
        platform_funnel: platformFunnel,
        platform_stats: platformStats,
        platform_totals: platformTotals,
        platform_errors: platformErrors,
        result_summary: { ...resultSummary, fallbackCoverCount, runHealth },
        runtime_ms: Date.now() - runStartedAt,
        runtime_guard_triggered: runtimeGuardTriggered,
        success: true,
        error_message: null
      });
      return res.status(200).json(responsePayload);
    }

    const candidateUrls = candidates.map(c => c.sourceUrl).filter(Boolean);
    const candidateNorms = new Map(
      candidates
        .map(c => [normalizeSourceUrl(c.sourceUrl), c])
        .filter(([k]) => k)
    );

    const { data: existingRows, error: existingError } = await supabase
      .from('knowledge_cards')
      .select('id, source_url')
      .eq('owner_id', ownerId)
      .eq('is_trending', true);

    if (existingError) {
      throw new Error(existingError.message || 'Failed to check duplicates');
    }

    const existingNorms = new Set((existingRows || []).map(r => normalizeSourceUrl(r.source_url)));
    const toInsert = candidates
      .filter(c => !existingNorms.has(normalizeSourceUrl(c.sourceUrl)))
      .map(c => buildTrendingRow(c, snapshotTag, ownerId));
    let updatedExisting = 0;
    let inserted = 0;
    const factPersistenceFailures = new Set();

    if (toInsert.length > 0) {
      const persistence = await persistEvidenceRows({ supabase, rows: toInsert });
      inserted = persistence.inserted;
      for (const error of persistence.platformErrors) {
        factPersistenceFailures.add(error.platform);
        platformErrors.push(error);
      }
    }

    if (candidateUrls.length > 0) {
      // Roll forward snapshot tag on existing rows that match current candidates
      const { data: existingCards, error: existingCardsError } = await supabase
        .from('knowledge_cards')
        .select('id, tags, source_url')
        .eq('owner_id', ownerId)
        .eq('is_trending', true);

      if (existingCardsError) {
        throw new Error(existingCardsError.message || 'Failed to load existing trending cards');
      }

      for (const row of existingCards || []) {
        const candidate = candidateNorms.get(normalizeSourceUrl(row.source_url));
        if (!candidate) continue;
        const updatedRow = buildTrendingRow(candidate, snapshotTag, ownerId);
        const tags = Array.isArray(row.tags) ? row.tags : [];
        const updatedRowTags = Array.isArray(updatedRow.tags) ? updatedRow.tags : [];
        const mergedTags = Array.from(new Set([
          ...stripSnapshotTags(updatedRowTags),
          ...stripSnapshotTags(tags),
          snapshotTag
        ]));
        const factPlatform = factPlatformKey(updatedRow.platform);
        const updateResult = await settleEvidencePersistence(updatedRow.platform, () => (
          supabase
            .from('knowledge_cards')
            .update({
              owner_id: ownerId,
              is_public: true,
              title: updatedRow.title,
              source_url: updatedRow.source_url,
              platform: updatedRow.platform,
              author: updatedRow.author,
              date: updatedRow.date,
              cover_image: updatedRow.cover_image,
              metrics: updatedRow.metrics,
              content_type: updatedRow.content_type,
              // PGY usually has only a title. Do not erase existing full text or analysis.
              ...(candidate.provider === 'tikhub_pgy' ? {} : {
                raw_content: updatedRow.raw_content,
                ai_analysis: updatedRow.ai_analysis,
                user_notes: updatedRow.user_notes,
                collections: updatedRow.collections,
              }),
              tags: mergedTags,
              is_trending: true
            })
            .eq('owner_id', ownerId)
            .eq('id', row.id)
        ));
        if (updateResult.error) {
          if (!factPersistenceFailures.has(factPlatform)) {
            factPersistenceFailures.add(factPlatform);
            platformErrors.push({
              platform: factPlatform,
              source: factPlatform,
              error: 'persistence_failed',
            });
          }
          continue;
        }
        if (updateResult.value?.error) {
          if (factPlatform) {
            if (!factPersistenceFailures.has(factPlatform)) {
              factPersistenceFailures.add(factPlatform);
              platformErrors.push({
                platform: factPlatform,
                source: factPlatform,
                error: 'persistence_failed',
              });
            }
            continue;
          }
          throw new Error(updateResult.value.error.message || 'Failed to update existing trending cards');
        }
        updatedExisting += 1;
      }
    }

    // Cards have already been committed at this point. Topic persistence is a
    // downstream projection: its failure is observable but never rolls back or
    // hides a successful collection run.
    let topicProjectionComplete = false;
    try {
      topicRadar = await rebuildTopicRadar({
        supabase,
        ownerId,
        now: new Date().toISOString(),
        currentSnapshotTag: snapshotTag,
        pipelineDeadlineMs: Math.max(
          0,
          MAX_RUNTIME_MS - RUNTIME_SAFETY_MARGIN_MS - (Date.now() - runStartedAt)
        )
      });
      topicProjectionComplete = topicRadar.status !== 'skipped' && topicRadar.reason !== 'read_truncated';
      if (topicRadar.status === 'partial_failure') {
        platformErrors = [...platformErrors, {
          platform: 'topic_radar',
          error: `Topic radar completed with ${topicRadar.errors.length} recoverable error(s)`
        }];
      }
    } catch (topicRadarError) {
      const stage = String(topicRadarError?.stage || 'pipeline');
      topicRadar = {
        ...topicRadar,
        status: 'failed',
        reason: 'topic_pipeline_failed',
        errors: [{ stage, errorKind: 'database_failure' }]
      };
      platformErrors = [...platformErrors, {
        platform: 'topic_radar',
        error: `Topic radar failed during ${stage}`
      }];
    }

    if (topicProjectionComplete) {
      try {
        // Evidence links now exist, so cleanup can safely remove only cards
        // proven unreferenced by the owner-scoped topic projection.
        snapshotCleanup = await cleanupOldTrendingSnapshots({
          supabase,
          ownerId,
          keepCount: 5
        });
      } catch {
        snapshotCleanup = {
          ...snapshotCleanup,
          skipped: true,
          reason: 'snapshot_cleanup_failed',
          errors: [{ stage: 'snapshot_cleanup', errorKind: 'database_failure' }]
        };
      }
      if (snapshotCleanup.errors.length > 0 || snapshotCleanup.truncated) {
        platformErrors = [...platformErrors, {
          platform: 'topic_radar',
          error: 'Snapshot cleanup was incomplete; referenced evidence was preserved'
        }];
      }
    } else {
      snapshotCleanup = {
        ...snapshotCleanup,
        skipped: true,
        reason: topicRadar.reason === 'read_truncated'
          ? 'topic_projection_read_truncated'
          : topicRadar.status === 'skipped'
            ? 'topic_projection_skipped'
            : 'topic_pipeline_failed'
      };
      platformErrors = [...platformErrors, {
        platform: 'topic_radar',
        error: 'Snapshot cleanup skipped because topic projection was incomplete'
      }];
    }

    // Skip tracking_tasks updates in keyword-pool mode

    console.log('[cron-monitor] engagement debug sample', engagementDebug.slice(0, 10));
    const apiCallsSummary = summarizeApiCalls(apiCallTrace);
    const responsePayload = {
      inserted,
      updatedExisting,
      updatedTasks: updatedTasks.length,
      candidates: candidates.length,
      tasksRun: tasksToRun.length,
      effective: effectivePayload,
      keywordExecution,
      apiCallsSummary,
      funnel,
      platformStats,
      platformTotals,
      platformFunnel,
      twitterSamples,
      fallbackCoverCount,
      runtimeMs: Date.now() - runStartedAt,
      runtimeGuardTriggered,
      engagementDebug: engagementDebug.slice(0, 20),
      snapshotCleanup,
      topicRadar,
      platformErrors
    };
    const runHealth = classifyMonitorRun({
      intendedPlatforms,
      platformTotals,
      candidateCount: candidates.length,
      platformErrors,
      runtimeGuardTriggered
    });
    responsePayload.runHealth = runHealth;
    resultSummary = {
      inserted,
      updatedExisting,
      updatedTasks: updatedTasks.length,
      candidates: candidates.length,
      tasksRun: tasksToRun.length,
      snapshotCleanup,
      topicRadar,
      runHealth
    };
    await persistCronRunLog(supabase, {
      owner_id: ownerId,
      trigger_source: triggerSource,
      request_method: req.method,
      request_url: requestUrl.toString(),
      query_params: requestQuery,
      effective_params: effectivePayload,
      keyword_execution: keywordExecution,
      api_call_trace: apiCallTrace,
      api_calls_summary: apiCallsSummary,
      funnel,
      platform_funnel: platformFunnel,
      platform_stats: platformStats,
      platform_totals: platformTotals,
      platform_errors: platformErrors,
      result_summary: { ...resultSummary, fallbackCoverCount, runHealth },
      runtime_ms: Date.now() - runStartedAt,
      runtime_guard_triggered: runtimeGuardTriggered,
      success: true,
      error_message: null
    });
    return res.status(200).json(responsePayload);
  } catch (err) {
    console.error('Cron monitor error:', err);
    platformErrors = [...platformErrors, { platform: 'system', error: err.message || 'Cron monitor failed' }];
    const runHealth = classifyMonitorRun({
      intendedPlatforms,
      platformTotals,
      candidateCount: Number(resultSummary?.candidates || 0),
      platformErrors,
      runtimeGuardTriggered,
      failed: true
    });
    resultSummary = { ...resultSummary, topicRadar, runHealth };
    await persistCronRunLog(supabase, {
      owner_id: ownerId,
      trigger_source: triggerSource,
      request_method: req.method,
      request_url: requestUrl.toString(),
      query_params: requestQuery,
      effective_params: effectivePayload,
      keyword_execution: keywordExecution,
      api_call_trace: apiCallTrace,
      api_calls_summary: summarizeApiCalls(apiCallTrace),
      funnel,
      platform_funnel: platformFunnel,
      platform_stats: platformStats,
      platform_totals: platformTotals,
      platform_errors: platformErrors,
      result_summary: { ...resultSummary, fallbackCoverCount, runHealth },
      runtime_ms: Date.now() - runStartedAt,
      runtime_guard_triggered: runtimeGuardTriggered,
      success: false,
      error_message: err.message || 'Cron monitor failed'
    });
    return res.status(500).json({ error: err.message || 'Cron monitor failed', topicRadar, runHealth });
  }
}
