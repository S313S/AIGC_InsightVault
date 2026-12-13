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
  return {
    asOf: new Date(now).toISOString(), collectedAt: getLatestCollectionAt(latest),
    latestIds: latest.map(row => row.id),
    highlights: [...latest].sort((a,b) => (b.metrics?.likes || 0) - (a.metrics?.likes || 0)).slice(0, 5).map(item),
    recent: recent.map(item),
  };
}
