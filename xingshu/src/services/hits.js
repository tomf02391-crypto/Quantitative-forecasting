// 真实命中：逐期实际结果——每期开什么、每个算法杀什么、中没中、连中/连错
import { allAlgorithms } from "../algorithms/registry.js";
import { getDraws } from "../data/store.js";
import { ledger } from "./broadcast.js";

let cache = null, refreshing = null;
export async function recentHits(limit = 50) {
  const now = Date.now();
  if (cache && cache.limit === limit) {
    if (now - cache.at >= 90000 && !refreshing)
      refreshing = computeHits(limit).then(d => { cache = { at: Date.now(), limit, data: d }; }).catch(()=>{}).finally(()=>refreshing=null);
    return cache.data; // stale-while-revalidate，永不阻塞页面
  }
  const data = await computeHits(limit);
  cache = { at: Date.now(), limit, data };
  return data;
}
async function computeHits(limit = 50) {
  const draws = await getDraws(600);
  const algos = allAlgorithms();
  const start = Math.max(100, draws.length - limit);
  const periods = [];
  const perAlgo = Object.fromEntries(algos.map(a => [a.id, { id: a.id, name: a.name, hits: 0, total: 0, streak: 0, bestStreak: 0, seq: [] }]));
  for (let i = start; i < draws.length; i++) {
    const hist = draws.slice(Math.max(0, i - 500), i);
    const actual = draws[i];
    const row = { nbr: actual.nbr, nums: actual.nums, sum: actual.sum, combo: actual.combo, time: actual.time, kills: {} };
    for (const a of algos) {
      try {
        const p = a.predict(hist);
        const hit = p.kill !== actual.combo;
        row.kills[a.id] = { kill: p.kill, hit };
        const s = perAlgo[a.id];
        s.total++; if (hit) { s.hits++; s.streak = s.streak > 0 ? s.streak + 1 : 1; }
        else s.streak = s.streak < 0 ? s.streak - 1 : -1;
        s.bestStreak = Math.max(s.bestStreak, s.streak);
        s.seq.push(hit ? 1 : 0);
      } catch {}
    }
    periods.push(row);
    await new Promise(r => setImmediate(r)); // 让出事件循环，不堵播报
  }
  // 官方/双轨逐期真实命中（账本实测）
  let official = [];
  try {
    const entries = (await ledger.list()).slice(-limit);
    official = entries.map(e => ({
      nbr: e.nbr, at: e.at, settled: !!e.settled,
      actual: e.result ? { nums: e.result.nums, sum: e.result.sum, combo: e.result.combo } : null,
      official: e.official, hits: e.result?.officialHits || null,
      astradual: e.result?.astradual || null, quantcorePnl: e.result?.pnl ?? null,
    }));
  } catch {}
  return { periods: periods.reverse(), algorithms: Object.values(perAlgo), official: official.reverse() };
}
