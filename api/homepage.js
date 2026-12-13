import { waitUntil } from '@vercel/functions';
import { prepareHomepage, readHomepageSnapshot } from '../server/homepageSnapshot.js';

export default async function homepage(req, res, env = process.env) {
  if (req.method !== 'GET') return res.status(405).end();
  try {
    const force = new URL(req.url || '/', 'https://localhost').searchParams.has('t');
    const cached = force ? null : await readHomepageSnapshot();
    if (cached && Date.now() - Date.parse(cached.asOf) > 60000) {
      waitUntil(prepareHomepage(env).catch(() => console.warn('Homepage background refresh failed')));
    }
    const snapshot = cached || await prepareHomepage(env);
    res.setHeader('X-Homepage-Source', cached ? 'snapshot' : 'rebuilt');
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    const midnight = 86400 - ((Math.floor(Date.now() / 1000) + 28800) % 86400);
    res.setHeader('Vercel-CDN-Cache-Control', force || !snapshot.latestIds.length
      ? 'no-store' : 'public, s-maxage=' + Math.min(60, midnight));
    return res.status(200).json(snapshot);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ error: '暂时无法读取首页快照' });
  }
}
