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
  remaining?: DigestItem[];
  latestIds: string[];
  cards?: Array<{ id: string }>;
  scheduled: { time: string; status: string; inserted: number; failed: string[] } | null;
}
const storageKey = 'insight-vault:public-homepage:v1';
function validItems(items: unknown): items is DigestItem[] {
  return Array.isArray(items) && items.every(item => item && typeof item.id === 'string' &&
    typeof item.title === 'string' && typeof item.platform === 'string' &&
    Number.isFinite(Date.parse(item.addedAt)));
}
function isDigest(value: any): value is HomepageDigest {
  return !!value && Number.isFinite(Date.parse(value.asOf)) &&
    Array.isArray(value.latestIds) && validItems(value.highlights) && validItems(value.recent) &&
    (value.remaining === undefined || (validItems(value.remaining) &&
      value.remaining.length + value.highlights.length === value.latestIds.length));
}
export function readCachedHomepage(): HomepageDigest | null {
  let embedded: HomepageDigest | null = null;
  try {
    const value = JSON.parse(document.getElementById('public-feed')?.textContent || 'null');
    if (isDigest(value)) embedded = value;
  } catch { /* No embedded data on the static fallback. */ }
  try {
    const value = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (isDigest(value) && (!embedded || Date.parse(value.asOf) > Date.parse(embedded.asOf))) return value;
  } catch { /* Storage is optional. */ }
  return embedded;
}
declare global {
  interface Window { initialFeed?: Promise<unknown> }
}
let pending: Promise<HomepageDigest> | null = null;
let saved = readCachedHomepage();
let fetchedAt = 0;
export function loadHomepage(force = false): Promise<HomepageDigest> {
  if (!force && saved && Date.now() - fetchedAt < 60_000) return Promise.resolve(saved);
  if (pending && !force) return pending;
  const initial = typeof window === 'undefined' ? undefined : window.initialFeed;
  if (initial) delete window.initialFeed;
  const source = (!force && initial) || fetch(force ? '/api/homepage?t=' + Date.now() : '/api/homepage', {
    signal: AbortSignal.timeout(12000),
  }).then(response => response.ok ? response.json() : null);
  const request = source.then(value => {
      if (!isDigest(value)) throw new Error('首页数据不完整');
      if (saved && (Date.parse(value.asOf) < Date.parse(saved.asOf) ||
        (saved.latestIds.length && !value.latestIds.length && !value.recent.length))) {
        throw new Error('首页快照过旧或意外为空');
      }
      saved = value;
      fetchedAt = Date.now();
      try { localStorage.setItem(storageKey, JSON.stringify(value)); } catch { /* Storage is optional. */ }
      return saved;
    }).finally(() => { if (pending === request) pending = null; });
  pending = request;
  return request;
}
