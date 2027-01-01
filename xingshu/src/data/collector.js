// 职责：双源开奖采集、仲裁与连续性检查。
// collector.js — 数据采集与双源仲裁
// 双源：pc28.help（免 key）+ yu28.org（需 key）。
// 统一 draw 形状与 engine.js parseDraw 一致：{nbr, nums, sum, combo, time, source}
// nbr 为字符串（与 db.json 的 key 一致）。
import { parseDraw } from "../algorithms/engine.js";

const HELP_BASE = "https://pc28.help/api";
const YU28_BASE = "https://yu28.org/api";
const TIMEOUT_MS = 8000;
const MAX_PER_REQUEST = 100; // kj.json nbr 上限约 100

function resolveFetch(fetchImpl) {
  if (typeof fetchImpl === "function") return fetchImpl;
  if (fetchImpl && typeof fetchImpl.fetchImpl === "function") return fetchImpl.fetchImpl;
  return globalThis.fetch;
}

function clampN(n) {
  const v = Math.floor(Number(n));
  if (!Number.isFinite(v) || v < 1) return 1;
  return Math.min(v, MAX_PER_REQUEST);
}

async function fetchJson(url, fetchImpl, label) {
  const res = await fetchImpl(url, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
  const j = await res.json();
  if (j && (j.message === "error" || (j.error && (j.error.code || j.error.message)))) {
    throw new Error(`${label} ${(j.error && (j.error.code || j.error.message)) || "error"}`);
  }
  return j;
}

// 解析单条，失败返回 null（由调用方计数跳过）
export function parseHelpRow(row) {
  try {
    const m = String(row?.number ?? "").match(/^(\d+)\+(\d+)\+(\d+)(?:=(\d+))?$/);
    if (!m) return null;
    const date = String(row.date ?? "").trim();
    const time = String(row.time ?? "").trim();
    const fullTime = date && time && !time.includes(date) ? `${date} ${time}` : (time || date);
    return parseDraw({
      nbr: row.nbr,
      nums: [Number(m[1]), Number(m[2]), Number(m[3])],
      sum: row.num != null && row.num !== "" ? Number(row.num) : (m[4] != null ? Number(m[4]) : undefined),
      combo: row.combination || undefined,
      time: fullTime,
      source: "pc28.help",
    });
  } catch { return null; }
}

export function parseYuRow(row) {
  try {
    const m = String(row?.number ?? "").match(/^(\d+)\+(\d+)\+(\d+)(?:=(\d+))?$/);
    if (!m) return null;
    return parseDraw({
      nbr: row.nbr,
      nums: [Number(m[1]), Number(m[2]), Number(m[3])],
      sum: m[4] != null ? Number(m[4]) : undefined,
      time: row.time,
      source: "yu28.org",
    });
  } catch { return null; }
}

function toDraws(rows, parseRow) {
  const draws = [];
  let skipped = 0;
  for (const row of rows || []) {
    const d = parseRow(row);
    if (d) draws.push(d); else skipped++;
  }
  draws.sort((a, b) => Number(a.nbr) - Number(b.nbr));
  // 数组本体是统一输出；计数挂在数组属性上（JSON 序列化时自动丢弃）
  draws.skipped = skipped;
  draws.total = (rows || []).length;
  return draws;
}

// 返回 [{nbr,nums,sum,combo,time,source}]（升序），.skipped 为解析失败条数，.total 为原始条数
export async function fetchDrawsHelp(n, fetchImpl) {
  const f = resolveFetch(fetchImpl);
  const j = await fetchJson(`${HELP_BASE}/kj.json?nbr=${clampN(n)}`, f, "pc28.help kj");
  return toDraws(j.data || [], parseHelpRow);
}

export async function fetchDrawsYu28(n, key, fetchImpl) {
  if (!key) throw new Error("yu28 key missing");
  const f = resolveFetch(fetchImpl);
  const j = await fetchJson(
    `${YU28_BASE}/kj.json?nbr=${clampN(n)}&key=${encodeURIComponent(key)}`, f, "yu28 kj");
  return toDraws(j.data || [], parseYuRow);
}

function indexByNbr(draws) {
  const map = new Map();
  let duplicates = 0;
  for (const d of draws || []) {
    if (!d || d.nbr == null) continue;
    const nbr = String(d.nbr);
    if (map.has(nbr)) duplicates++;
    map.set(nbr, d); // 同源重复期号以后到为准
  }
  return { map, duplicates };
}

const sameNums = (a, b) =>
  Array.isArray(a.nums) && Array.isArray(b.nums) &&
  a.nums.length === b.nums.length && a.nums.every((x, i) => Number(x) === Number(b.nums[i]));

// 双源仲裁：一致→confirmed；只有一源→single；号码不一致→conflicts（保留两边，不进 confirmed）
// confirmed/single 元素为 draw + {status, sources}；conflicts 元素为 {nbr, help, yu28}
export function arbitrate(helpDraws, yu28Draws) {
  const help = indexByNbr(helpDraws);
  const yu = indexByNbr(yu28Draws);
  const nbrs = [...new Set([...help.map.keys(), ...yu.map.keys()])]
    .sort((a, b) => Number(a) - Number(b));
  const confirmed = [], single = [], conflicts = [];
  for (const nbr of nbrs) {
    const h = help.map.get(nbr), y = yu.map.get(nbr);
    if (h && y) {
      if (sameNums(h, y) && Number(h.sum) === Number(y.sum)) {
        confirmed.push({ ...h, status: "confirmed", sources: ["pc28.help", "yu28.org"] });
      } else {
        conflicts.push({ nbr, help: h, yu28: y });
      }
    } else {
      const d = h || y;
      single.push({ ...d, status: "single", sources: [d.source] });
    }
  }
  return {
    confirmed, single, conflicts,
    stats: {
      helpCount: help.map.size,
      yu28Count: yu.map.size,
      confirmed: confirmed.length,
      single: single.length,
      conflicts: conflicts.length,
      total: nbrs.length,
      duplicates: help.duplicates + yu.duplicates,
    },
  };
}

// 期号连续性检查。draws 可为 draw 对象数组或期号数组。
// 返回 {ok, count, min, max, missing:[nbr...], gaps:[{from,to,count}], duplicates:[nbr...]}
export function continuityCheck(draws) {
  const list = (draws || []).map((d) => String(d?.nbr ?? d)).filter((s) => /^\d+$/.test(s));
  const seen = new Set(), duplicates = [];
  for (const nbr of list) {
    if (seen.has(nbr)) duplicates.push(nbr); else seen.add(nbr);
  }
  if (!seen.size) return { ok: true, count: 0, min: null, max: null, missing: [], gaps: [], duplicates };
  const sorted = [...seen].map(Number).sort((a, b) => a - b);
  const min = sorted[0], max = sorted[sorted.length - 1];
  const missing = [], gaps = [];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] > sorted[i - 1] + 1) {
      const from = sorted[i - 1] + 1, to = sorted[i] - 1;
      gaps.push({ from: String(from), to: String(to), count: to - from + 1 });
      for (let n = from; n <= to; n++) missing.push(String(n));
    }
  }
  return {
    ok: missing.length === 0 && duplicates.length === 0,
    count: seen.size, min: String(min), max: String(max), missing, gaps, duplicates,
  };
}

// 回填计划：只算计划不抓取。缺失期号按 qh.json?nbr=X 逐期查，
// 每批最多 maxBatch 期（上限 100，与 kj 单次上限对齐，便于限并发分批跑）。
// 范围：已有最小期号 ~ latestNbr；existing 为空时只计划 latestNbr 一期，
// 可用 options.fromNbr 指定起始期号做全量回填。
// 返回 {batches:[[nbr...]...], total, batchSize, from, to}
export function backfillPlan(existingNbrs, latestNbr, maxBatch = MAX_PER_REQUEST, options = {}) {
  const latest = Number(latestNbr);
  if (!Number.isFinite(latest)) throw new Error("bad latestNbr");
  const batchSize = Math.max(1, Math.min(Math.floor(Number(maxBatch)) || MAX_PER_REQUEST, MAX_PER_REQUEST));
  const existing = new Set((existingNbrs || []).map((x) => String(x?.nbr ?? x)));
  let from;
  if (options.fromNbr != null) from = Number(options.fromNbr);
  else if (existing.size) from = Math.min(...[...existing].map(Number).filter(Number.isFinite));
  else from = latest;
  const missing = [];
  for (let n = from; n <= latest; n++) {
    if (!existing.has(String(n))) missing.push(String(n));
  }
  const batches = [];
  for (let i = 0; i < missing.length; i += batchSize) batches.push(missing.slice(i, i + batchSize));
  return { batches, total: missing.length, batchSize, from: String(from), to: String(latest) };
}
