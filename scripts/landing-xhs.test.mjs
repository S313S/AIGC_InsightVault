import test from 'node:test';
import assert from 'node:assert/strict';
import { renderLanding } from '../server/landing.js';
import { extractTikhubSearchNotes, buildTikhubSearchUrl } from '../server/tikhubSearch.js';

test('embedded public titles cannot terminate the script element', () => {
  const data = {latestIds:['1'], title:'</script><img src=x>$&'};
  const html = renderLanding('<!--public-feed-->',data);
  assert.ok(!html.includes('<img'));
  assert.deepEqual(JSON.parse(html.slice(html.indexOf('>')+1,-9)),data);
});
test('default first page only sends keyword and page, explicit filters retained', () => {
  const url = sort => new URL(buildTikhubSearchUrl('', 'AI', 1, sort, '不限','不限'));
  assert.equal(url('general').search, '?keyword=AI&page=1');
  assert.equal(url('popularity_descending').searchParams.get('sort_type'),'popularity_descending');
});
test('XHS card and wrapped app formats preserve the real note ID, tokens and counts', () => {
  const [card] = extractTikhubSearchNotes({data:JSON.stringify({data:{items:[{id:'id',xsec_token:'token',note_card:{display_title:'test',interact_info:{liked_count:3}}}]}})});
  assert.deepEqual([card.id,card.title,card.xsec_token,card.liked_count],['id','test','token',3]);
  assert.equal(extractTikhubSearchNotes({data:{items:[{note:{id:'n',desc:'text'}}]}})[0].id,'n');
  assert.throws(()=>extractTikhubSearchNotes({data:{success:false,items:[]}}));
  assert.deepEqual(extractTikhubSearchNotes({data:{items:[]}}),[]);
});
