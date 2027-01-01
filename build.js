// build.js — 抓取 yu28 官方接口，计算全部 API JSON，产出纯静态 pages/
import fs from "node:fs";
import path from "node:path";
import { parseDraw, buildPlan, diagnose, overview, history } from "./engine.js";
import { writeNova } from "./nova_build.js";
import { fetchForecast } from "./forecast.js";

const KEY = process.env.YU28_API_KEY;
const BASE = "https://yu28.org/api";
const HELP = "https://pc28.help/api";
const PAGES = path.join(process.cwd(), process.env.PAGES_DIR || "site");
const DATA_DIR = path.join(PAGES, "api");
fs.mkdirSync(DATA_DIR, { recursive: true });

async function yu28(p) {
  const url = `${BASE}/${p}${p.includes("?") ? "&" : "?"}key=${KEY}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`yu28 ${p} HTTP ${res.status}`);
  const j = await res.json();
  if (j.error) throw new Error(`yu28 ${p} ${j.error.code || ""}`);
  return j;
}

async function pc28help(p) {
  const res = await fetch(`${HELP}/${p}`, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`pc28.help ${p} HTTP ${res.status}`);
  const j = await res.json();
  if (j.message === "error" || (j.error && j.error.code)) throw new Error(`pc28.help ${p} ${j.error?.code || "error"}`);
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

  // ---- pc28.help 免费开放接口全量接入（免密钥、CORS） ----
  const HELP_PATHS = [
    ["kj", "kj.json?nbr=100"], ["preview", "preview.json"],
    ["yl", "yl.json"], ["abc_omission", "abc_omission.json"], ["yk", "yk.json"],
    ["sha", "sha.json?nbr=30"], ["sz", "sz.json?nbr=30"],
    ["ds", "ds.json?nbr=30"], ["dx", "dx.json?nbr=30"],
    ["xh", "xh.json"], ["jt", "jt.json"], ["abb", "abb.json"], ["pl", "pl.json"],
    ["keno", "keno.json?nbr=5"], ["bt28", "bt28.json?nbr=1"], ["ff28", "ff28.json?nbr=1"],
    ["dt", "dt.json?pageSize=20"], ["dt_kill", "dt.json?pageSize=10&category=kill_group&sort=rate100_desc"],
    ["history_status", "history/status"], ["history_meta", "history/meta"],
  ];
  const help = { at: meta.at, source: "pc28.help", errors: {} };
  await Promise.all(HELP_PATHS.map(async ([k, p]) => {
    try { help[k] = await pc28help(p); }
    catch (e) { help.errors[k] = e.message; }
  }));
  write("pc28help", help);
  // NQL 星枢自研算法（在线学习）+ SG-3 杀组专用
  try {
    const shaCur=(help.sha&&help.sha.data&&help.sha.data[0])||null;
    const shaHist=(help.sha&&help.sha.data||[]).filter(x=>x.hit!==null).slice(0,30);
    const shaRate=shaHist.length?shaHist.filter(x=>x.hit).length/shaHist.length:0.75;
    globalThis.__officialKill=shaCur?shaCur.predict:null;
    globalThis.__officialRate=shaRate;
    writeNova(DATA_DIR, db, Number(keys[keys.length-1])+1, globalThis.__officialKill, globalThis.__officialRate);
  }
  catch (e) { console.warn("nova:", e.message); }
  // 星枢双轨预生成快报（打开页面即显示，实时直连再覆盖）
  try { write("forecast", await fetchForecast(10)); console.log("forecast ready"); }
  catch (e) { console.warn("forecast:", e.message); }
  // 内联首屏引导数据：打开页面零请求即渲染，随后静默自动刷新
  try {
    const tpl = fs.readFileSync(path.join(PAGES, "index.html"), "utf8");
    const boot = {
      draws: JSON.parse(fs.readFileSync(path.join(DATA_DIR, "draws.json"), "utf8")),
      health: JSON.parse(fs.readFileSync(path.join(DATA_DIR, "health.json"), "utf8")),
      yu28: JSON.parse(fs.readFileSync(path.join(DATA_DIR, "yu28.json"), "utf8")),
      pc28help: JSON.parse(fs.readFileSync(path.join(DATA_DIR, "pc28help.json"), "utf8")),
      forecast: JSON.parse(fs.readFileSync(path.join(DATA_DIR, "forecast.json"), "utf8")),
    };
    const tag = '<script id="boot-data" type="application/json">' + JSON.stringify(boot).replace(/</g, "\\u003c") + '</script>';
    const cleaned = tpl.replace(/<script id="boot-data" type="application\/json">[\s\S]*?<\/script>\n?/, "");
    const target = cleaned.includes('<script id="boot-data"') ? '<script id="boot-data"' : '<script>';
    fs.writeFileSync(path.join(PAGES, "index.html"), cleaned.replace(target, tag + '\n' + target));
    console.log("bootstrap inlined", tag.length, "bytes");
  } catch (e) { console.warn("bootstrap:", e.message); }
  console.log(`pc28.help: ${HELP_PATHS.length - Object.keys(help.errors).length}/${HELP_PATHS.length} ok`);
  console.log(`OK added=${added} dup=${dup} count=${keys.length} last=${meta.last} (prev=${prevMax})`);
}
main().catch((e) => { console.error(e); process.exit(1); });
