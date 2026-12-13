import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderLanding } from '../server/landing.js';
import { prepareHomepage, readHomepageSnapshot } from '../server/homepageSnapshot.js';

export default async function landing(req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) return res.status(405).end();
  let template;
  try {
    template = readFileSync(join(process.cwd(), 'dist/index.html'), 'utf8');
  } catch {
    return res.redirect(307, '/app.html');
  }
  let snapshot = await readHomepageSnapshot();
  if (!snapshot || Date.now() - Date.parse(snapshot.asOf) > 60000) {
    try { snapshot = await prepareHomepage(); } catch { /* Browser retries via the public API. */ }
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
  const midnight = 86400 - ((Math.floor(Date.now() / 1000) + 28800) % 86400);
  if (snapshot?.latestIds?.length) {
    res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=' + Math.min(60, midnight) +
      ', stale-while-revalidate=' + Math.min(180, Math.max(0, midnight - 60)));
  }
  res.setHeader('X-Feed-HTML', snapshot?.latestIds?.length ? 'embedded' : 'fallback');
  return res.status(200).end(req.method === 'HEAD' ? '' : renderLanding(template, snapshot));
}
