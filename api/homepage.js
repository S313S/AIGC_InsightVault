import { createClient } from '@supabase/supabase-js';
import { buildHomepageDigest } from '../server/homepageDigest.js';

async function latestScheduledRun(url, env) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return null;
  const db = createClient(url, key);
  const username = (env.CRON_OWNER_USERNAME || 'xiaoci').trim().replace(/^@+/, '').toLowerCase();
  const signal = AbortSignal.timeout(4500);
  const { data: owner } = await db.from('profiles').select('id').eq('username', username).abortSignal(signal).maybeSingle();
  if (!owner) return null;
  const { data } = await db.from('cron_run_logs')
    .select('created_at,success,health:result_summary->runHealth->>status,inserted:result_summary->>inserted,failed:result_summary->runHealth->failedPlatforms,completed:result_summary->runHealth->completedPlatforms')
    .eq('owner_id', owner.id).eq('trigger_source', 'vercel_cron')
    .order('created_at', { ascending: false }).limit(1).abortSignal(signal).maybeSingle();
  if (!data) return null;
  const platforms = values => Array.isArray(values)
    ? values.filter(value => ['twitter', 'xiaohongshu', 'official', 'github'].includes(value)) : [];
  return {
    time: data.created_at, status: data.health || (data.success ? 'recorded' : 'failed'),
    inserted: Number(data.inserted) || 0, completed: platforms(data.completed), failed: platforms(data.failed),
  };
}

export default async function homepage(req, res, env = process.env) {
  if (req.method !== 'GET') return res.status(405).end();
  try {
    const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
    const db = createClient(url, env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY);
    const audit = latestScheduledRun(url, env).catch(() => null);
    const rows = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await db.from('knowledge_cards')
        .select('id,title,source_url,platform,tags,metrics,created_at')
        .eq('is_public', true).eq('is_trending', true)
        .order('id').range(offset, offset + pageSize - 1);
      if (error) throw error;
      rows.push(...data);
      if (data.length < pageSize) break;
    }
    const digest = buildHomepageDigest(rows);
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.setHeader('Vercel-CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
    return res.status(200).json({ ...digest, scheduled: await audit });
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ error: '暂时无法读取首页快照' });
  }
}
