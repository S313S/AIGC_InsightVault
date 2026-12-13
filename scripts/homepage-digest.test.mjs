import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHomepageDigest } from '../server/homepageDigest.js';
import handler from '../api/cron-monitor.js';

test('digest keeps platform snapshots and counts retained rows by first insertion in Shanghai', () => {
  const row = (id, platform, created_at, snapshot) => ({
    id, platform, created_at, title: id, source_url: 'https://example.org/' + id,
    tags: ['snapshot:' + snapshot], metrics: { likes: 1 },
  });
  const now = '2026-12-13T12:00:00Z';
  const rows = [
    row('repeat', 'Twitter', '2026-11-01T00:00:00Z', now),
    row('boundary', 'Twitter', '2026-12-10T16:00:00Z', '2026-12-11T01:00:00Z'),
    row('old', 'Xiaohongshu', '2026-12-10T15:59:59Z', '2026-12-10T16:00:00Z'),
  ];
  const result = buildHomepageDigest(rows, Date.parse(now));
  assert.deepEqual(result.latestIds.sort(), ['old', 'repeat']);
  assert.deepEqual(result.recent.map(r => r.id), ['boundary']);
});

test('Vercel bearer passes the cron authentication gate', async () => {
  const old = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-only-secret';
  const role = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const res = { status(n) { this.code = n; return this; }, json() {} };
    await handler({method:'GET', url:'/', headers:{authorization:'Bearer test-only-secret'}}, res);
    assert.equal(res.code, 500); // stops at missing database config, after authentication
    await handler({method:'GET', url:'/', headers:{authorization:'Bearer wrong'}}, res);
    assert.equal(res.code, 401);
  } finally {
    if (old === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = old;
    if (role !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = role;
  }
});

test('all selected titles are readable before the second card request', () => {
  const rows = Array.from({ length: 51 }, (_, i) => ({
    id: String(i), title: 'Title ' + i, platform: 'Twitter', tags: ['snapshot:2026-12-13T01:00:00Z'],
    created_at: '2026-12-01T00:00:00Z', metrics: {likes:i}, raw_content: 'excluded',
  }));
  const digest = buildHomepageDigest(rows, Date.parse('2026-12-13T03:00:00Z'));
  assert.equal(digest.highlights.length, 5);
  assert.equal(digest.remaining.length, 46);
  assert.equal(new Set([...digest.highlights, ...digest.remaining].map(x => x.id)).size, 51);
  assert.ok(!JSON.stringify(digest).includes('excluded'));
});

test('snapshot carries ordered card summaries without private fields', () => {
  const row = {id:'one', platform:'Twitter', tags:[], title:'example', summary:'s'.repeat(400),
    source_url:'javascript:alert(1)', cover_image:'data:private', user_notes:'secret', owner_id:'secret',
    collections:['secret'], raw_content:'secret', ai_analysis:{private:'secret'}};
  const digest = buildHomepageDigest([row]);
  assert.deepEqual(digest.cards.map(card => card.id), digest.latestIds);
  assert.equal(digest.cards[0].ai_analysis.summary.length, 320);
  assert.equal(digest.cards[0].source_url, '');
  assert.equal(digest.cards[0].cover_image, '');
  assert.ok(!JSON.stringify(digest).includes('secret'));
});
