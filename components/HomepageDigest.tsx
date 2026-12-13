import React, { useEffect, useState } from 'react';
import { loadHomepage, readCachedHomepage, type DigestItem } from '../services/homepage';
import { resolveOpenableSourceUrl } from '../shared/sourceUrls.js';

const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const statuses: Record<string, string> = {
  healthy: '已完成', healthy_low_volume: '已完成，结果较少', partial_failure: '部分来源失败',
  failed: '失败', truncated: '未全部完成', skipped: '已跳过', recorded: '有运行记录',
};
function Items({ items, showAddedAt = false }: { items: DigestItem[]; showAddedAt?: boolean }) {
  return <ul className="mt-2 divide-y divide-white/10">{items.map(item => {
    const url = resolveOpenableSourceUrl(item.url);
    return <li key={item.id} className="py-2 text-sm">
      {showAddedAt && <time dateTime={item.addedAt} className="mr-2 text-xs text-gray-400">{date.format(Date.parse(item.addedAt))}</time>}
      <span className="mr-2 text-xs text-indigo-300">{item.platform}</span>
      {url ? <a className="text-gray-100 hover:underline" href={url} target="_blank" rel="noopener noreferrer">{item.title}</a> : item.title}
    </li>;
  })}</ul>;
}
export function HomepageDigest({ revision }: { revision: number }) {
  const [data, setData] = useState(readCachedHomepage);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const refresh = (force = false) => {
      loadHomepage(force).then(next => {
        if (active) { setData(next); setFailed(false); }
      }).catch(() => { if (active) setFailed(true); });
    };
    refresh(Boolean(revision || retry));
    const visible = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; document.removeEventListener('visibilitychange', visible); };
  }, [revision, retry]);
  return <section aria-label="采集速览" className="rounded-2xl border border-indigo-500/30 bg-[#101a30] p-5">
    <h2 className="text-xl font-bold text-gray-100">采集速览</h2>
    {failed && <p className="mt-2 text-sm text-amber-300">{data ? '暂时无法更新，正在显示上次保存的速览。' : '速览加载失败。'} <button className="underline" onClick={() => setRetry(n => n + 1)}>重试</button></p>}
    {!data && !failed && <p className="mt-2 text-sm text-gray-400">正在读取最近一次采集结果…</p>}
    {data && <>
      <p className="mt-2 text-xs text-gray-400">快照截至 {date.format(Date.parse(data.asOf))}（北京时间）</p>
      <p className="mt-2 text-sm text-indigo-200">{data.scheduled ? `最近定时检查 · ${date.format(Date.parse(data.scheduled.time))} · ${statuses[data.scheduled.status] || '已记录'} · 入库 ${data.scheduled.inserted} 条` : '最近定时检查记录暂不可用'}</p>
      {Boolean(data.scheduled?.failed?.length) && <p className="mt-1 text-xs text-amber-300">未完成的来源 · {data.scheduled.failed.join('、')}</p>}
      <div className="mt-5 grid gap-5 md:grid-cols-2">
        <div><h3 className="font-semibold text-gray-100">最近采集精选</h3>
          <p className="mt-1 text-xs text-gray-400">{data.collectedAt ? date.format(Date.parse(data.collectedAt)) : '采集时间未知'} · 各来源最近一批</p>
          {data.highlights.length ? <Items items={data.highlights}/> : <p className="mt-2 text-sm">暂无公开热点</p>}
          {!!data.remaining?.length && <details><summary className="cursor-pointer text-sm text-indigo-300">查看同批其余 {data.remaining.length} 条原文</summary><Items items={data.remaining}/></details>}</div>
        <div><h3 className="font-semibold text-gray-100">近三天新增 · {data.recent.length} 条</h3>
          <p className="mt-1 text-xs text-gray-400">按首次入库时间排列，展示仍在热点库中的公开内容</p>
          <Items items={data.recent.slice(0, 5)} showAddedAt/>
          {data.recent.length > 5 && <details><summary className="cursor-pointer text-sm text-indigo-300">查看其余 {data.recent.length - 5} 条</summary><Items items={data.recent.slice(5)} showAddedAt/></details>}
          {!data.recent.length && <p className="text-sm text-gray-400">这三天暂无新增</p>}</div>
      </div>
    </>}
  </section>;
}
