import { createClient } from '@supabase/supabase-js';
import { buildHomepageDigest } from './homepageDigest.js';
import { getCache } from '@vercel/functions';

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

const key = 'public-homepage-v2';
const shanghaiDay = time => Math.floor((time + 8 * 3600000) / 86400000);

export async function readHomepageSnapshot(now = Date.now()) {
  try {
    const value = await getCache().get(key);
    const time = Date.parse(value?.asOf);
    if (time <= now && now - time < 300000 && shanghaiDay(time) === shanghaiDay(now)) return value;
  } catch { /* Cache outage: read public rows directly. */ }
  return null;
}

export async function prepareHomepage(env = process.env) {
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  // Always read with anonymous RLS, including during an authenticated cron run.
  const db = createClient(url, env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY);
  const audit = latestScheduledRun(url, env).catch(() => null);
  const rows = [];
  const signal = AbortSignal.timeout(8500);
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await db.from('knowledge_cards')
      .select('id,title,source_url,platform,tags,metrics,created_at,author,date,cover_image,content_type,summary:ai_analysis->>summary,tools:ai_analysis->toolTags')
      .eq('is_public', true).eq('is_trending', true)
      .order('id').range(offset, offset + pageSize - 1).abortSignal(signal);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) break;
  }
  const digest = buildHomepageDigest(rows);
  const snapshot = { ...digest, scheduled: await audit };
  if (rows.length) {
    try { await getCache().set(key, snapshot, { ttl: 300 }); }
    catch { console.warn('Homepage cache unavailable'); }
  }
  return snapshot;
}
