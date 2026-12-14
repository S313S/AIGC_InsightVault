import test from 'node:test';
import assert from 'node:assert/strict';
import { createLeaderboardFallback, parseLeaderboard } from '../server/xhsLeaderboard.js';
import cron from '../api/cron-monitor.js';

test('leaderboard retains real note links and timestamps, rejects unrelated rows and deduplicates', () => {
  const noteInfo = {noteLink:'https://www.xiaohongshu.com/explore/0123456789abcdef01234567?xsec_token=test',
    title:'AI', likeNum:'1.2万+', cmtNum:'7', notePublishTime:1735689600};
  const results = parseLeaderboard({code:200,data:{success:true,data:{noteList:[{noteInfo},{noteInfo},{}]}}});
  assert.equal(results.length,1);
  assert.equal(results[0].metrics.likes,12000);
  assert.equal(results[0].xsecToken,'test');
  assert.equal(results[0].publishTime,'2025-01-01T00:00:00.000Z');
  assert.deepEqual(parseLeaderboard({code:200,data:{success:true,data:null}}),[]);
  assert.throws(()=>parseLeaderboard({code:200,data:{success:false}}));
});


const failed = new Error('primary failed');
const options = { scheduled:true, token:'test-only', days:3, limit:1, timeoutMs:1000,
  now:()=>Date.parse('2026-12-14T00:00:00+08:00') };
const sample = (n,title,date) => {
  const id = String(n).padStart(24,'0');
  return {userInfo:{nickName:'Example'},noteInfo:{title,noteId:id,notePublishTime:date,likeNum:2000,
    noteImages:[{imageUrl:'https://example.org/image'}],
    noteLink:'https://www.xiaohongshu.com/explore/'+id+'?xsec_token=test&xsec_source=pgy'}};
};
const dataFor = noteList => ({code:200,data:{code:0,success:true,data:{noteList}}});

test('PGY uses the tested request, applies Shanghai time and relevance before limit, and shares calls',async()=>{
  const trace=[];
  const lookup=createLeaderboardFallback({...options,trace,fetchImpl:async(url,init)=>{
    assert.equal(url,'https://api.tikhub.io/api/v1/xiaohongshu/pgy/get_content_square');
    assert.deepEqual(JSON.parse(init.body),{biz_type:1,page_num:1,page_size:34,search_word:'AI绘画',date_range:7,order_by:'premium_like_num'});
    return Response.json(dataFor([
      sample(1,'AI绘画','2026-12-10 23:59:59'),sample(2,'AI钓鱼','2026-12-13 09:00:00'),
      sample(3,'AI绘画',''),sample(4,'AI绘画','2026-12-15 10:00:00'),
      sample(5,'AI绘画教程','2026-12-11 00:00:00')]));
  }});
  const [a,b]=await Promise.all([lookup('AI绘画',failed),lookup(' ai绘画 ',failed)]);
  assert.equal(trace.length,1);
  assert.equal(trace[0].rawCount,5);
  assert.equal(trace[0].recentCount,2);
  assert.equal(a,b);
  assert.equal(a[0].title,'AI绘画教程');
  assert.equal(a[0].author,'Example');
  assert.equal(a[0].coverImage,'https://example.org/image');
  assert.match(a[0].sourceUrl,/xsec_source=pgy/);
});
test('timeouts, 403 and billable empty responses are never retried for the same keyword',async()=>{
  for(const outcome of ['timeout','403','empty']){
    let calls=0;
    const lookup=createLeaderboardFallback({...options,trace:[],fetchImpl:async()=>{
      calls++;
      if(outcome==='timeout') throw new DOMException('timed out','TimeoutError');
      return outcome==='403'?new Response('',{status:403}):Response.json(dataFor([]));
    }});
    for(let i=0;i<2;i++){
      if(outcome==='empty')assert.deepEqual(await lookup('ai',failed),[]);
      else await assert.rejects(lookup('ai',failed));
    }
    assert.equal(calls,1);
  }
});

test('scheduled handler only uses PGY after both original providers fail, never on manual calls',async t=>{
  const env={SUPABASE_URL:'https://db.example.org',SUPABASE_SERVICE_ROLE_KEY:'test-role',
    VITE_SUPABASE_ANON_KEY:'test-public',CRON_SECRET:'test-secret',TIKHUB_API_TOKEN:'test-only',
    JUSTONEAPI_TOKEN:'test-only',TOPIC_OFFICIAL_MAX_FEEDS:'0',TOPIC_GITHUB_MAX_REPOS:'0',XHS_PGY_FALLBACK:'on'};
  const before={...process.env};
  Object.assign(process.env,env);
  t.after(()=>{for(const k of Object.keys(env)) if(before[k]===undefined) delete process.env[k];else process.env[k]=before[k]});
  let seen=[],mode;
  t.mock.method(globalThis,'fetch',async(input)=>{
    const u=new URL(input.url||input);
    if(u.hostname==='db.example.org'){
      if(u.pathname.endsWith('/profiles'))return Response.json([{id:'test-owner',username:'test'}]);
      if(u.pathname.endsWith('/monitor_settings'))return Response.json([{key:'auto_update_enabled',value:'true'}]);
      return Response.json([]);
    }
    if(u.pathname.endsWith('/search_notes')){
      seen.push('primary');
      return mode==='empty'?Response.json({code:200,data:{items:[]}}):Response.json({}, {status:400});
    }
    if(u.hostname==='api.justoneapi.com'){
      seen.push('secondary');
      return Response.json({code:mode==='secondary'?0:1,data:{items:[]}});
    }
    if(u.pathname.endsWith('/get_content_square')){
      seen.push('pgy');
      return Response.json(dataFor([]));
    }
    throw new Error('unexpected mock request');
  });
  for(const variant of ['empty','secondary','manual','both']){
    mode=variant;
    seen=[];
    const res={ status(n){this.code=n;return this},json(value){this.value=value} };
    await cron({method:'GET',url:'/?platform=xhs&xhs_tasks=1&xhs_retries=1&xhs_delay=0',
      headers:{authorization:'Bearer test-secret','user-agent':mode==='manual'?'manual':'vercel-cron/1.0'}},res);
    await new Promise(resolve => setImmediate(resolve)); // drain the mocked background snapshot refresh
    assert.equal(res.code,200,res.value?.error);
    const expected=mode==='empty'?['primary']:mode==='secondary'?['primary','secondary']:['primary','secondary','primary','secondary'];
    if(mode==='both')expected.push('pgy');
    assert.deepEqual(seen,expected);
    assert.equal(res.value.apiCallsSummary.byProvider.tikhub_pgy?.calls||0,mode==='both'?1:0);
  }
});
