// build.js — 抓取 yu28 官方接口，计算全部 API JSON，产出纯静态 pages/
import fs from "node:fs";
import path from "node:path";
import { parseDraw, buildPlan, diagnose, overview, history } from "./engine.js";

const KEY = process.env.YU28_API_KEY;
if (!KEY) { console.error("YU28_API_KEY 未设置"); process.exit(1); }
const BASE = "https://yu28.org/api";
const PAGES = path.join(process.cwd(), process.env.PAGES_DIR || "site");
const DATA_DIR = path.join(PAGES, "api");
fs.mkdirSync(DATA_DIR, { recursive: true });

async function yu28(p) {
  const url = `${BASE}/${p}${p.includes("?") ? "&" : "?"}key=${KEY}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" } });
  if (!res.ok) throw new Error(`yu28 ${p} HTTP ${res.status}`);
  const j = await res.json();
  if (j.error) throw new Error(`yu28 ${p} ${j.error.code || ""}`);
  return j;
}

function parseYuKj(row) {
  const m = String(row.number ?? "").match(/^(\d+)\+(\d+)\+(\d+)=(\d+)$/);
  if (!m) return null;
  return parseDraw({ nbr: row.nbr, nums: [Number(m[1]), Number(m[2]), Number(m[3])],
                     sum: Number(m[4]), time: row.time, source: "yu28.org" });
}

async function loadDb() {
  const p = path.join(PAGES, "db.json");
  if (!fs.existsSync(p)) return {};
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return {}; }
}

async function main() {
  const db = await loadDb();
  const prevMax = Object.keys(db).reduce((m, k) => Math.max(m, Number(k)), 0);
  // 抓多页 kj（每页 100，最多 30 页 = 3000 期）；遇到已存在期号即停
  let added = 0, dup = 0, rejected = 0;
  // 首次建库：先按 qh 起点回填 3000 期（并发 8），再由 kj 增量追新
  if (!Object.keys(db).length) {
    const cur = await yu28("kj.json?nbr=1");
    const top = Number(cur.data[0].nbr);
    const start = top - 2999;
    const todo = Array.from({ length: 3000 }, (_, i) => start + i);
    let ok = 0;
    for (let i = 0; i < todo.length; i += 8) {
      const batch = await Promise.all(todo.slice(i, i + 8).map(async (n) => {
        try { const j = await yu28("qh.json?nbr=" + n); return j.data && j.data[0] ? parseYuKj(j.data[0]) : null; }
        catch { return null; }
      }));
      for (const r of batch) if (r) { db[r.nbr] = r; ok++; }
    }
    added += ok;
    console.log("initial backfill:", ok, "periods");
  }
  for (let page = 0; page < 30; page++) {
    const j = await yu28("kj.json?nbr=100");
    const data = j.data || [];
    if (!data.length) break;
    let foundOld = false;
    for (const row of data) {
      const nbr = String(row.nbr);
      if (db[nbr]) { dup++; foundOld = true; continue; }
      try { db[nbr] = parseYuKj(row); added++; }
      catch { rejected++; }
    }
    if (foundOld) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  fs.writeFileSync(path.join(PAGES, "db.json"), JSON.stringify(db));
  const keys = Object.keys(db).sort((a, b) => Number(a) - Number(b));
  const meta = { at: new Date().toISOString(), ok: true, added, duplicate: dup, rejected,
                 count: keys.length, last: keys[keys.length - 1] || null, source: "yu28.org" };

  const write = (name, obj) => fs.writeFileSync(path.join(DATA_DIR, name + ".json"), JSON.stringify(obj));
  write("health", { ok: true, version: "2.0.0", count: keys.length, last: meta.last, sync: meta });
  write("draws", { count: 300, draws: history(db, 300).reverse() });
  write("overview", overview(db));
  write("diag", diagnose(db));
  for (const game of ["pc28", "pc28_high"]) write("plan_" + game, buildPlan(db, game));
  // 保留旧契约 /api/plan 默认高倍盘
  write("plan", buildPlan(db, "pc28_high"));
  // EV 表
  const { GAMES, evalMarket } = await import("./engine.js");
  for (const game of ["pc28", "pc28_high"]) {
    write("ev_" + game, { game, markets: Object.keys(GAMES[game].odds).map((m) => evalMarket(GAMES[game], m)) });
  }
  // yu28 官方杀组/双组/单双/大小 + 杀组大厅
  try {
    const [sha, sz, ds, dx, dt] = await Promise.all([
      yu28("sha.json?nbr=100"), yu28("sz.json?nbr=100"),
      yu28("ds.json?nbr=100"), yu28("dx.json?nbr=100"),
      yu28("dt.json?category=kill_group&sort=rate100_desc&pageSize=10"),
    ]);
    write("yu28", { at: meta.at, sha: sha.data || [], sz: sz.data || [],
                    ds: ds.data || [], dx: dx.data || [], dt: dt.items || [] });
  } catch (e) { console.warn("yu28 预测抓取失败:", e.message); }
  console.log(`OK added=${added} dup=${dup} count=${keys.length} last=${meta.last} (prev=${prevMax})`);
}
main().catch((e) => { console.error(e); process.exit(1); });
