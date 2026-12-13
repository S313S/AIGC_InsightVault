import { selectHomepageTrendingCards, getLatestCollectionAt } from '../shared/collectionFreshness.js';
import { resolveSafeHttpUrl } from '../shared/sourceUrls.js';

const DAY = 86400000;
export function buildHomepageDigest(rows, now = Date.now()) {
  const latest = selectHomepageTrendingCards(rows);
  const start = Math.floor((now + 8 * 3600000) / DAY) * DAY - 8 * 3600000 - 2 * DAY;
  const item = row => ({
    id: row.id, title: row.title, url: resolveSafeHttpUrl(row.source_url),
    platform: row.platform, addedAt: row.created_at,
  });
  const recent = rows.filter(row => Date.parse(row.created_at) >= start && Date.parse(row.created_at) <= now)
    .sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.id.localeCompare(b.id));
  const ranked = [...latest].sort((a,b) => (b.metrics?.likes || 0) - (a.metrics?.likes || 0)).map(item);
  return {
    asOf: new Date(now).toISOString(), collectedAt: getLatestCollectionAt(latest),
    cards: latest.map(row => ({
      id: row.id, title: row.title, source_url: resolveSafeHttpUrl(row.source_url),
      platform: row.platform, tags: row.tags, metrics: row.metrics,
      author: row.author, date: row.date, content_type: row.content_type,
      cover_image: resolveSafeHttpUrl(row.cover_image), is_public: true,
      ai_analysis: { summary: String(row.summary || '').slice(0, 320),
        toolTags: Array.isArray(row.tools) ? row.tools : [],
        coreKnowledge: [], usageScenarios: [], extractedPrompts: [] },
    })),
    latestIds: latest.map(row => row.id),
    highlights: ranked.slice(0, 5),
    remaining: ranked.slice(5),
    recent: recent.map(item),
  };
}
