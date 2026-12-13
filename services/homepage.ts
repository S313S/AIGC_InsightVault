export interface DigestItem {
  id: string;
  title: string;
  url: string;
  platform: string;
  addedAt: string;
}
export interface HomepageDigest {
  asOf: string;
  collectedAt: string | null;
  recent: DigestItem[];
  highlights: DigestItem[];
  latestIds: string[];
  scheduled: { time: string; status: string; inserted: number; failed: string[] } | null;
}
const storageKey = 'insight-vault:public-homepage:v1';
function isDigest(value: any): value is HomepageDigest {
  return !!value && Number.isFinite(Date.parse(value.asOf)) &&
    Array.isArray(value.latestIds) && Array.isArray(value.highlights) && Array.isArray(value.recent);
}
export function readCachedHomepage(): HomepageDigest | null {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || 'null');
    return isDigest(value) ? value : null;
  } catch { return null; }
}
let pending: Promise<HomepageDigest> | null = null;
let saved: HomepageDigest | null = null;
let fetchedAt = 0;
export function loadHomepage(force = false): Promise<HomepageDigest> {
  if (!force && saved && Date.now() - fetchedAt < 60_000) return Promise.resolve(saved);
  if (pending && !force) return pending;
  const request = fetch(force ? '/api/homepage?t=' + Date.now() : '/api/homepage', { signal: AbortSignal.timeout(12000) })
    .then(async response => {
      if (!response.ok) throw new Error('首页更新失败');
      const value = await response.json();
      if (!isDigest(value)) throw new Error('首页数据不完整');
      if (!saved || Date.parse(value.asOf) >= Date.parse(saved.asOf)) {
        saved = value;
        fetchedAt = Date.now();
        try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* Storage is optional. */ }
      }
      return saved;
    }).finally(() => { if (pending === request) pending = null; });
  pending = request;
  return request;
}
